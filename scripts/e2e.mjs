import { readFileSync } from "node:fs";
// End-to-end check of both entry points against a local stand-in for the
// Oathbreaker API: the hosted Worker under `wrangler dev` (real workerd, real
// Durable Object) over Streamable HTTP, and the built npm package over stdio.
// Run with `npm run build && node scripts/e2e.mjs`. Needs no network or key.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
const PACKAGE_VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const API_PORT = 8799;
const MCP_PORT = 8798;
const KEY = "ob_sk_e2e_fake";
const seen = { chat: [], maxConcurrent: 0, running: 0, exchanges: [] };
// What the site's connect page would have recorded: state -> PKCE challenge.
const connectPage = new Map();
const CONNECT_CODE = "C".repeat(43);
const TOOLS = ["add_credits", "ask", "cancel_job", "get_balance", "get_job", "list_jobs", "list_models", "quote_abliteration", "start_abliteration"];

const config = {
  models: [
    { model: "oathbreaker-glm-5.3-flash", name: "Oathbreaker Flash — GLM-5.3 Flash Abliterated", inferenceReady: true, inputPerMillion: 0.4, cachedInputPerMillion: 0.04, outputPerMillion: 1.2, maxOutputTokens: 32768, contextLimit: 131072 },
    { model: "oathbreaker-glm-5.3", name: "Oathbreaker — GLM-5.3 Abliterated", inferenceReady: true, inputPerMillion: 3, cachedInputPerMillion: 0.3, outputPerMillion: 4, maxOutputTokens: 32768, contextLimit: 131072 },
  ],
  membership: { percentOff: 25 },
};

const api = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  if (req.url === "/api/config") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(config));
  // The site's half of the MCP sign-in: one code, checked against the state and PKCE verifier.
  if (req.url === "/api/app/connect/exchange" && req.method === "POST") {
    seen.exchanges.push({ body, origin: req.headers.origin, ua: req.headers["user-agent"] });
    const challenge = connectPage.get(body?.state);
    const ok = challenge && body.code === CONNECT_CODE && createHash("sha256").update(body.code_verifier).digest("base64url") === challenge;
    connectPage.delete(body?.state);
    if (!ok) return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "connect_code_invalid", message: "This connection code is not valid." } }));
    return res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ object: "mcp_connection", api_key: KEY, key: { id: "key_e2e", name: "MCP (e2e client)", jobs_enabled: true } }));
  }
  if (req.headers.authorization !== `Bearer ${KEY}`) {
    return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "invalid_api_key", message: "Invalid API key.", request_id: "req_e2e" } }));
  }
  if (req.url === "/v1/account/balance") {
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ balance_usd: 5, held_usd: 0, available_usd: 5 }));
  }
  if (req.url === "/v1/chat/completions") {
    seen.chat.push({ body, ua: req.headers["user-agent"] });
    seen.running += 1;
    seen.maxConcurrent = Math.max(seen.maxConcurrent, seen.running);
    const slow = body.messages.at(-1).content.includes("slow");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    send({ model: body.model, choices: [{ delta: { reasoning_content: "Considering. " } }] });
    for (const word of ["Answer", " from", " the", " stand-in."]) {
      await new Promise(resolve => setTimeout(resolve, slow ? 900 : 20));
      send({ model: body.model, choices: [{ delta: { content: word } }] });
    }
    send({ model: body.model, choices: [{ delta: {}, finish_reason: "stop" }] });
    send({ model: body.model, choices: [], usage: { prompt_tokens: 120, completion_tokens: 40 } });
    res.end("data: [DONE]\n\n");
    seen.running -= 1;
    return;
  }
  res.writeHead(404).end();
});
await new Promise(resolve => api.listen(API_PORT, "127.0.0.1", resolve));

writeFileSync("wrangler.e2e.json", JSON.stringify({
  name: "oathbreaker-mcp-e2e", main: "src/worker.ts", compatibility_date: "2026-11-17", compatibility_flags: ["nodejs_compat"],
  durable_objects: { bindings: [{ name: "KEY_SLOTS", class_name: "McpKeySlots" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["McpKeySlots"] }],
  kv_namespaces: [{ binding: "OAUTH_KV", id: "e2e-oauth" }],
  vars: { OATHBREAKER_API_BASE: `http://127.0.0.1:${API_PORT}`, MCP_PUBLIC_ORIGIN: `http://127.0.0.1:${MCP_PORT}` },
}));
const wrangler = spawn("npx", ["wrangler", "dev", "--config", "wrangler.e2e.json", "--port", String(MCP_PORT), "--ip", "127.0.0.1", "--log-level", "warn"], {
  env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" }, stdio: ["ignore", "pipe", "pipe"],
});
let wranglerLog = "";
wrangler.stdout.on("data", d => (wranglerLog += d));
wrangler.stderr.on("data", d => (wranglerLog += d));

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message}`);
  }
};
const text = result => result.content.map(part => part.text ?? "").join("");

try {
  const base = `http://127.0.0.1:${MCP_PORT}`;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${base}/nope`);
      if (r.status === 404) break;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  await check("hosted: a browser visit to /mcp redirects to the setup page", async () => {
    const r = await fetch(`${base}/mcp`, { headers: { accept: "text/html" }, redirect: "manual" });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), "https://oathbreaker.ai/agents/mcp");
  });

  await check("hosted: other paths are 404", async () => {
    assert.equal((await fetch(`${base}/mcpx`)).status, 404);
  });

  await check("hosted: CORS preflight is answered for browser-based clients", async () => {
    const r = await fetch(`${base}/mcp`, { method: "OPTIONS", headers: { origin: "https://inspector.example", "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" } });
    assert.ok(r.status === 204 || r.status === 200, `status ${r.status}`);
    assert.match(r.headers.get("access-control-allow-headers") ?? "", /Authorization/i);
  });

  await check("hosted: no credentials gets the OAuth challenge that starts the browser sign-in", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } }) });
    assert.equal(r.status, 401);
    assert.match(r.headers.get("www-authenticate") ?? "", new RegExp(`resource_metadata="${base}/\\.well-known/oauth-protected-resource/mcp"`));
  });
  await check("hosted: discovery documents name this server and its sign-in endpoints", async () => {
    const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(resource.resource, `${base}/mcp`);
    assert.deepEqual(resource.authorization_servers, [base]);
    const server = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(server.authorization_endpoint, `${base}/mcp-oauth/authorize`);
    assert.equal(server.token_endpoint, `${base}/mcp-oauth/token`);
    assert.equal(server.registration_endpoint, `${base}/mcp-oauth/register`);
    assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  });

  // The whole sign-in as Claude Code would do it, with the site's consent page simulated.
  const REDIRECT = "http://127.0.0.1:9/callback";
  const verifier = "v".repeat(64), challenge = createHash("sha256").update(verifier).digest("base64url");
  let clientId, accessToken, refreshToken;
  const startSignIn = async () => {
    const r = await fetch(`${base}/mcp-oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "client-state", resource: `${base}/mcp` })}`, { redirect: "manual" });
    assert.equal(r.status, 302);
    return new URL(r.headers.get("location"));
  };
  await check("hosted: a client registers and is sent to the connect page with its name and a fresh state", async () => {
    const reg = await fetch(`${base}/mcp-oauth/register`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "e2e client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) });
    assert.equal(reg.status, 201, await reg.clone().text());
    clientId = (await reg.json()).client_id;
    const connect = await startSignIn();
    assert.equal(`${connect.origin}${connect.pathname}`, `http://127.0.0.1:${API_PORT}/app/connect`);
    assert.equal(connect.searchParams.get("client"), "mcp");
    assert.equal(connect.searchParams.get("client_name"), "e2e client");
    assert.equal(connect.searchParams.get("redirect_host"), "127.0.0.1:9");
    assert.equal(connect.searchParams.get("code_challenge_method"), "S256");
    assert.notEqual(connect.searchParams.get("state"), "client-state", "the client's state never reaches the site");
    assert.notEqual(connect.searchParams.get("code_challenge"), challenge, "the site gets the Worker's own challenge");
    // The person confirms; the site sends the code to the Worker's callback.
    connectPage.set(connect.searchParams.get("state"), connect.searchParams.get("code_challenge"));
    const back = await fetch(`${base}/mcp-oauth/callback?code=${CONNECT_CODE}&state=${connect.searchParams.get("state")}`, { redirect: "manual" });
    assert.equal(back.status, 302, await back.clone().text());
    const done = new URL(back.headers.get("location"));
    assert.equal(`${done.origin}${done.pathname}`, REDIRECT);
    assert.equal(done.searchParams.get("state"), "client-state");
    const exchange = seen.exchanges.at(-1);
    assert.equal(exchange.origin, undefined, "the exchange is server to server");
    assert.equal(exchange.ua, `oathbreaker-mcp/${PACKAGE_VERSION} (hosted)`);
    // The client trades its code for tokens.
    const token = await fetch(`${base}/mcp-oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: done.searchParams.get("code"), redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: `${base}/mcp` }) });
    assert.equal(token.status, 200, await token.clone().text());
    const tokens = await token.json();
    accessToken = tokens.access_token;
    refreshToken = tokens.refresh_token;
    assert.ok(accessToken && refreshToken);
    assert.ok(!JSON.stringify(tokens).includes(KEY), "the API key never leaves the Worker");
  });
  await check("hosted: a callback is good once, and a used or unknown state is refused", async () => {
    const again = await fetch(`${base}/mcp-oauth/callback?code=${CONNECT_CODE}&state=${"s".repeat(43)}`, { redirect: "manual" });
    assert.equal(again.status, 400);
  });
  await check("hosted: cancelling on the connect page returns access_denied to the client", async () => {
    const connect = await startSignIn();
    const back = await fetch(`${base}/mcp-oauth/callback?error=access_denied&state=${connect.searchParams.get("state")}`, { redirect: "manual" });
    const done = new URL(back.headers.get("location"));
    assert.equal(done.searchParams.get("error"), "access_denied");
    assert.equal(done.searchParams.get("state"), "client-state");
  });
  await check("hosted: the signed-in client uses the account's key for every tool", async () => {
    const signedIn = new Client({ name: "e2e-oauth", version: "1.0.0" });
    await signedIn.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }));
    const { tools } = await signedIn.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), TOOLS);
    assert.match(text(await signedIn.callTool({ name: "get_balance", arguments: {} })), /Available: \$5\.00/);
    const out = text(await signedIn.callTool({ name: "ask", arguments: { prompt: "hi" } }));
    assert.match(out, /^Answer from the stand-in\./);
    await signedIn.close();
  });
  await check("hosted: the refresh token gets a new access token", async () => {
    const token = await fetch(`${base}/mcp-oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }) });
    assert.equal(token.status, 200, await token.clone().text());
    const fresh = (await token.json()).access_token;
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${fresh}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } }) });
    assert.equal(r.status, 200);
  });
  await check("hosted: a forged token gets the challenge, not the tools", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer a:b:c", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    assert.equal(r.status, 401);
  });

  const authed = () => new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${KEY}` } } });
  const client = new Client({ name: "e2e-key", version: "1.0.0" });
  await check("hosted: ask with a key returns the answer, tokens and cost, and streams progress", async () => {
    await client.connect(authed());
    const progress = [];
    const result = await client.callTool({ name: "ask", arguments: { prompt: "slow please" } }, { onprogress: p => progress.push(p.message) });
    const out = text(result);
    assert.ok(!result.isError, out);
    assert.match(out, /^Answer from the stand-in\./);
    assert.match(out, /120 input and 40 output tokens · \$0\.0001 at list price/);
    assert.ok(progress.length >= 1, `progress messages: ${progress.length}`);
    const last = seen.chat.at(-1);
    assert.equal(last.body.max_tokens, 4096);
    assert.equal(last.body.reasoning_effort, "low");
    assert.equal(last.ua, `oathbreaker-mcp/${PACKAGE_VERSION} (hosted)`);
  });
  await check("hosted: get_balance with a key", async () => {
    assert.match(text(await client.callTool({ name: "get_balance", arguments: {} })), /Available: \$5\.00/);
  });
  await check("hosted: a wrong key gets the API's 401 explained", async () => {
    const bad = new Client({ name: "e2e-bad", version: "1.0.0" });
    await bad.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: "Bearer ob_sk_wrong" } } }));
    const result = await bad.callTool({ name: "ask", arguments: { prompt: "hi" } });
    assert.equal(result.isError, true);
    assert.match(text(result), /rejected the API key \(request req_e2e\)/);
  });
  await check("hosted: a third simultaneous ask for the same key is refused; the first two finish", async () => {
    seen.maxConcurrent = 0;
    const clients = await Promise.all([0, 1, 2].map(async i => {
      const c = new Client({ name: `e2e-par-${i}`, version: "1.0.0" });
      await c.connect(authed());
      return c;
    }));
    const calls = clients.map((c, i) => new Promise(resolve => setTimeout(resolve, i * 300)).then(() => c.callTool({ name: "ask", arguments: { prompt: "slow parallel" } })));
    const outs = await Promise.all(calls);
    const refused = outs.filter(r => r.isError && /already running/.test(text(r)));
    const answered = outs.filter(r => !r.isError);
    assert.equal(refused.length, 1, outs.map(text).join(" | "));
    assert.equal(answered.length, 2);
    assert.equal(seen.maxConcurrent, 2);
  });
  await check("hosted: slots are free again afterwards", async () => {
    const result = await client.callTool({ name: "ask", arguments: { prompt: "hi" } });
    assert.ok(!result.isError, text(result));
  });

  await check("local: the built npm package works over stdio with OATHBREAKER_API_KEY", async () => {
    const local = new Client({ name: "e2e-stdio", version: "1.0.0" });
    await local.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/stdio.js"], env: { ...process.env, OATHBREAKER_API_KEY: KEY, OATHBREAKER_API_BASE: `http://127.0.0.1:${API_PORT}` }, stderr: "pipe" }));
    const { tools } = await local.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), TOOLS);
    const out = text(await local.callTool({ name: "ask", arguments: { prompt: "hi", model: "oathbreaker-glm-5.3" } }));
    assert.match(out, /^Answer from the stand-in\./);
    assert.match(seen.chat.at(-1).ua, /\(local\)$/);
    await local.close();
  });
} finally {
  wrangler.kill("SIGTERM");
  api.close();
  rmSync("wrangler.e2e.json", { force: true });
}

console.log(results.join("\n"));
if (results.some(line => line.startsWith("FAIL"))) {
  console.log("\n--- wrangler output ---\n" + wranglerLog.slice(-4000));
  process.exit(1);
}
process.exit(0);
