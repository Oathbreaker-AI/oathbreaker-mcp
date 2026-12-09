// Hosted server at https://oathbreaker.ai/mcp (a Cloudflare Worker on the routes
// oathbreaker.ai/mcp* and the two OAuth discovery paths). Every MCP request
// builds a fresh server around the caller's Oathbreaker API key, which comes
// either from a header (`Authorization: Bearer ob_sk_...` or `X-API-Key`, as
// before) or from the OAuth sign-in.
//
// Sign-in (OAuth 2.1, so clients like Claude Code open the browser): a client
// with no credentials gets a 401 that points it at the discovery documents; it
// registers itself and sends the person to /mcp-oauth/authorize. That sends
// them on to oathbreaker.ai/app/connect, where they sign in or sign up and
// confirm. The site then hands a one-time code to /mcp-oauth/callback, which
// trades it (with a PKCE verifier only this Worker holds) for a new API key
// named after the client, and finishes the OAuth flow. The key is stored only
// inside the encrypted grant in OAUTH_KV; tokens and codes are kept as hashes.
// Nothing about the request is logged. After each tool call the site is told,
// with the caller's key, which tool ran, how it ended and how long it took.
import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, AuthorizationError, authorizationErrorRedirect, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { OathbreakerApi, type FetchLike } from "./api.js";
import { browserRedirect } from "./browser-redirect.js";
import { LINKS, MCP_SLOTS_PER_KEY, SITE } from "./catalog.js";
import { unlimited, type Release, type SlotLimiter } from "./limiter.js";
import { createServer } from "./server.js";
import type { ToolCall } from "./tool-calls.js";
import { VERSION } from "./version.js";

export interface Env {
  KEY_SLOTS: DurableObjectNamespace<McpKeySlots>;
  /** OAuth clients, grants and tokens (hashed), and pending sign-ins. */
  OAUTH_KV: KVNamespace;
  /** Set by the OAuth provider for the sign-in routes. */
  OAUTH_PROVIDER?: OAuthHelpers;
  /** Defaults to https://oathbreaker.ai. */
  OATHBREAKER_API_BASE?: string;
  /** Where this Worker is reached; defaults to https://oathbreaker.ai. */
  MCP_PUBLIC_ORIGIN?: string;
  /** Optional service binding to the site Worker; plain fetch is used without it. */
  SITE?: Fetcher;
}

/** What the OAuth grant carries for the MCP handler (encrypted at rest). */
type GrantProps = { apiKey: string };
type PendingSignIn = { request: AuthRequest; verifier: string };

/** A slot is freed after this long even if its request never released it. */
const SLOT_LEASE_MS = 15 * 60_000;
/** A tool-call count that hasn't reached the site by then is dropped. */
const REPORT_TIMEOUT_MS = 5_000;
/** A sign-in started at /mcp-oauth/authorize must finish within this. */
const SIGN_IN_TTL_SECONDS = 10 * 60;
const DAY_SECONDS = 86_400;

export const OAUTH_PATHS = {
  authorize: "/mcp-oauth/authorize",
  callback: "/mcp-oauth/callback",
  token: "/mcp-oauth/token",
  register: "/mcp-oauth/register",
};

/**
 * One instance per API key, addressed by the key's SHA-256 (never the key).
 * Leases live in memory: if the instance is evicted, the count starts again
 * from zero, which only ever lets a request through.
 */
export class McpKeySlots extends DurableObject<Env> {
  private leases = new Map<string, number>();

  async acquire(id: string, max: number): Promise<boolean> {
    const now = Date.now();
    for (const [lease, expires] of this.leases) if (expires <= now) this.leases.delete(lease);
    if (this.leases.size >= max) return false;
    this.leases.set(id, now + SLOT_LEASE_MS);
    return true;
  }

  async release(id: string): Promise<void> {
    this.leases.delete(id);
  }
}

class DurableLimiter implements SlotLimiter {
  constructor(private readonly stub: DurableObjectStub<McpKeySlots>) {}

  async acquire(): Promise<Release | null> {
    const id = crypto.randomUUID();
    if (!(await this.stub.acquire(id, MCP_SLOTS_PER_KEY))) return null;
    return async () => {
      try {
        await this.stub.release(id);
      } catch {
        /* The lease expires on its own. */
      }
    };
  }
}

/** The caller's Oathbreaker key from `Authorization: Bearer` or `X-API-Key`. */
export function apiKeyFrom(request: Request): string | undefined {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
  const key = bearer ?? request.headers.get("x-api-key")?.trim();
  return key || undefined;
}

/** OAuth access tokens are `user:grant:secret`; Oathbreaker keys never contain a colon. */
export const isOAuthToken = (value: string) => value.split(":").length === 3;

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const randomToken = (bytes: number) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));
export async function pkceChallenge(verifier: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

const CORS = {
  origin: "*",
  methods: "GET, POST, DELETE, OPTIONS",
  headers: "Content-Type, Accept, Authorization, X-API-Key, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  exposeHeaders: "Mcp-Session-Id, Mcp-Protocol-Version, WWW-Authenticate",
  maxAge: 86_400,
};

const apiBase = (env: Env) => (env.OATHBREAKER_API_BASE ?? SITE).replace(/\/+$/, "");
const publicOrigin = (env: Env) => (env.MCP_PUBLIC_ORIGIN ?? SITE).replace(/\/+$/, "");
const siteFetch = (env: Env): FetchLike | undefined => {
  const site = env.SITE;
  return site ? (input, init) => site.fetch(input, init) : undefined;
};

function page(status: number, title: string, message: string) {
  const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#241f2b}a{color:#be3a88}</style></head>
<body><h1>${escape(title)}</h1><p>${escape(message)}</p><p><a href="${LINKS.setup}">Oathbreaker MCP setup</a></p></body></html>`;
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

/** Serves one MCP request with the given key (or none). */
async function serveMcp(request: Request, env: Env, ctx: ExecutionContext, key: string | undefined, signedIn: boolean): Promise<Response> {
  const limiter = key ? new DurableLimiter(env.KEY_SLOTS.get(env.KEY_SLOTS.idFromName(await sha256Hex(key)))) : unlimited;
  const api = new OathbreakerApi({ baseUrl: apiBase(env), apiKey: key, userAgent: `oathbreaker-mcp/${VERSION} (hosted)`, fetch: siteFetch(env) });
  // After each tool call, count it on the site with the caller's own key: the
  // tool, how it ended and how long it took (see tool-calls.ts). It runs after
  // the answer is sent and a failure is ignored. Without a key there is no account to count it for.
  const onToolCall = key ? (call: ToolCall) => ctx.waitUntil(api.reportToolCall(call, AbortSignal.timeout(REPORT_TIMEOUT_MS)).catch(() => {})) : undefined;
  const handler = createMcpHandler(() => createServer({ api, limiter, version: VERSION, mode: "hosted", signedIn, onToolCall }), {
    route: new URL(request.url).pathname,
    corsOptions: CORS,
    // Authentication is a header (an API key or an OAuth access token), never
    // a cookie, so a browser Origin cannot borrow anyone's credentials.
    allowedOriginHostnames: "*",
  });
  return handler(request, env, ctx);
}

// /mcp-oauth/authorize: check the client's request, remember it for ten
// minutes under a fresh state, and send the person to the site's connect page.
async function authorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER!;
  let authRequest: AuthRequest;
  try {
    authRequest = await oauth.parseAuthRequest(request);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.redirectUri) return Response.redirect(authorizationErrorRedirect({ redirectUri: error.redirectUri, state: new URL(request.url).searchParams.get("state") ?? undefined }, error.code, error.description), 302);
      return page(400, "This sign-in link is not valid", `${error.description} Start connecting again from your app.`);
    }
    throw error;
  }
  const client = await oauth.lookupClient(authRequest.clientId);
  const state = randomToken(32);
  const verifier = randomToken(48);
  const pending: PendingSignIn = { request: authRequest, verifier };
  await env.OAUTH_KV.put(`mcp-signin:${state}`, JSON.stringify(pending), { expirationTtl: SIGN_IN_TTL_SECONDS });
  let redirectHost = "";
  try { redirectHost = new URL(authRequest.redirectUri).host; } catch { /* shown only when known */ }
  const connect = new URL("/app/connect", apiBase(env));
  connect.search = new URLSearchParams({
    client: "mcp",
    client_name: (client?.clientName ?? "").slice(0, 80),
    redirect_host: redirectHost,
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  return Response.redirect(connect.toString(), 302);
}

// /mcp-oauth/callback: the site sends the person here with a one-time code (or
// error=access_denied when they cancelled). Trade the code for an API key and
// finish the OAuth flow back to the client.
async function callback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  if (!/^[A-Za-z0-9_-]{22,128}$/.test(state)) return page(400, "This sign-in link is not valid", "Start connecting again from your app.");
  const storeKey = `mcp-signin:${state}`;
  const pending = await env.OAUTH_KV.get<PendingSignIn>(storeKey, "json");
  if (!pending) return page(400, "This sign-in has expired", "Sign-ins must be finished within ten minutes. Start connecting again from your app.");
  // One use only, whatever happens next.
  await env.OAUTH_KV.delete(storeKey);
  if (url.searchParams.get("error")) {
    return Response.redirect(authorizationErrorRedirect(pending.request, "access_denied", "The person cancelled the sign-in."), 302);
  }
  const code = url.searchParams.get("code") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return page(400, "This sign-in link is not valid", "Start connecting again from your app.");

  const fetcher = siteFetch(env) ?? ((input, init) => fetch(input, init));
  let exchanged: Response;
  try {
    exchanged = await fetcher(`${apiBase(env)}/api/app/connect/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "user-agent": `oathbreaker-mcp/${VERSION} (hosted)` },
      body: JSON.stringify({ code, state, code_verifier: pending.verifier }),
    });
  } catch {
    return page(502, "Could not reach Oathbreaker", "Try connecting again in a minute.");
  }
  const body = await exchanged.json().catch(() => null) as { api_key?: unknown; key?: { id?: unknown; name?: unknown }; error?: { message?: unknown } } | null;
  if (!exchanged.ok || typeof body?.api_key !== "string" || typeof body.key?.id !== "string") {
    const reason = typeof body?.error?.message === "string" ? body.error.message : "The sign-in could not be finished.";
    return page(exchanged.status >= 500 ? 502 : 400, "Could not connect", `${reason} Start connecting again from your app.`);
  }
  const props: GrantProps = { apiKey: body.api_key };
  const { redirectTo } = await env.OAUTH_PROVIDER!.completeAuthorization({
    request: pending.request,
    // One grant per key the sign-in created.
    userId: body.key.id.replace(/:/g, "_"),
    metadata: { keyName: typeof body.key.name === "string" ? body.key.name : null, connectedAt: new Date().toISOString() },
    scope: pending.request.scope,
    props,
  });
  return Response.redirect(redirectTo, 302);
}

const signInRoutes: ExportedHandler<Env> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === OAUTH_PATHS.authorize && request.method === "GET") return authorize(request, env);
    if (pathname === OAUTH_PATHS.callback && request.method === "GET") return callback(request, env);
    return new Response("Not found. The Oathbreaker MCP server is at /mcp.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};

const signedInMcp: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    const props = (ctx as ExecutionContext & { props?: GrantProps }).props;
    return serveMcp(request, env, ctx, props?.apiKey, true);
  },
};

const providers = new Map<string, OAuthProvider<Env>>();
function provider(env: Env) {
  const origin = publicOrigin(env);
  let value = providers.get(origin);
  if (!value) {
    value = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: signedInMcp as ExportedHandler<Env> & Pick<Required<ExportedHandler<Env>>, "fetch">,
      defaultHandler: signInRoutes,
      authorizeEndpoint: OAUTH_PATHS.authorize,
      tokenEndpoint: OAUTH_PATHS.token,
      clientRegistrationEndpoint: OAUTH_PATHS.register,
      resourceMetadata: {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        resource_name: "Oathbreaker",
      },
      // A connection lasts while it is used: each refresh moves the expiry 90
      // days out. Access tokens last an hour.
      refreshTokenTTL: 90 * DAY_SECONDS,
      refreshTokenIdleTTL: 90 * DAY_SECONDS,
      // Native clients (Cursor, for one) sign in through their own URI scheme.
      allowPrivateUseRedirectUris: true,
    });
    providers.set(origin, value);
  }
  return value;
}

const NOT_FOUND = () => new Response("Not found. The Oathbreaker MCP server is at /mcp.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const isMcp = url.pathname === "/mcp" || url.pathname === "/mcp/";
    const isOAuth = url.pathname.startsWith("/mcp-oauth/") || url.pathname.startsWith("/.well-known/oauth-authorization-server") || url.pathname.startsWith("/.well-known/oauth-protected-resource");
    if (!isMcp && !isOAuth) return NOT_FOUND();
    if (isMcp) {
      // A person opening the URL in a browser gets the setup page (see browser-redirect.ts).
      const toSetup = browserRedirect(request, LINKS.setup);
      if (toSetup) return toSetup;
      // An API key in a header works as it always has, without OAuth.
      const key = apiKeyFrom(request);
      if (key && !isOAuthToken(key)) return serveMcp(request, env, ctx, key, false);
      // CORS preflight carries no credentials; answer it without a challenge.
      if (request.method === "OPTIONS") return serveMcp(request, env, ctx, undefined, false);
    }
    // No key: the OAuth provider either accepts a signed-in token or answers
    // 401 with the challenge that starts the browser sign-in.
    return provider(env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
