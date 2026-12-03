import assert from "node:assert/strict";
import { test } from "node:test";
import { OathbreakerApi, type FetchLike } from "../src/api.ts";
import { LocalLimiter } from "../src/limiter.ts";
import type { ToolCall } from "../src/tool-calls.ts";
import { connect, fakeFetch, textOf } from "./helpers.ts";

const KEY = "ob_sk_" + "a".repeat(43);

async function counted(options: Parameters<typeof connect>[0], name: string, args: Record<string, unknown> = {}) {
  const reports: ToolCall[] = [];
  const { client } = await connect({ ...options, onToolCall: call => reports.push(call) });
  const result = await client.callTool({ name, arguments: args });
  return { reports, result };
}

test("each tool call is reported once with its outcome and duration, and the answer is unchanged", async () => {
  const { reports, result } = await counted({ apiKey: KEY }, "ask", { prompt: "Say hi" });
  assert.ok(!result.isError);
  assert.match(textOf(result), /Hello there\./);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].tool, "ask");
  assert.equal(reports[0].result, "ok");
  assert.equal(reports[0].code, undefined);
  assert.ok(Number.isFinite(reports[0].ms) && reports[0].ms >= 0);
  // Never the prompt, the answer or any argument.
  assert.doesNotMatch(JSON.stringify(reports), /Say hi|Hello/);

  for (const [name, args] of [["list_models", {}], ["get_balance", {}], ["add_credits", { amount_usd: 20 }]] as const) {
    const { reports } = await counted({ apiKey: KEY }, name, args);
    assert.deepEqual(reports.map(call => [call.tool, call.result]), [[name, "ok"]], name);
  }
});

test("failures are reported by kind, with the API's own error code", async () => {
  const cases: [Parameters<typeof connect>[0], string, Record<string, unknown>, string, string | undefined][] = [
    [{ mode: "hosted" }, "ask", { prompt: "x" }, "missing_key", undefined],
    [{ mode: "local" }, "get_balance", {}, "missing_key", undefined],
    [{ apiKey: KEY, fake: fakeFetch({ chatStatus: 402, chatError: { code: "insufficient_credit", message: "Add credit." } }) }, "ask", { prompt: "x" }, "insufficient_credit", "insufficient_credit"],
    [{ apiKey: KEY, fake: fakeFetch({ chatStatus: 401, chatError: { code: "invalid_api_key", message: "Revoked." } }) }, "ask", { prompt: "x" }, "unauthorized", "invalid_api_key"],
    [{ apiKey: KEY, fake: fakeFetch({ chatStatus: 429, chatError: { code: "request_limit", message: "Slow down." }, retryAfter: "5" }) }, "ask", { prompt: "x" }, "rate_limited", "request_limit"],
    [{ apiKey: KEY, fake: fakeFetch({ chatStatus: 400, chatError: { code: "context_limit", message: "Too long." } }) }, "ask", { prompt: "x" }, "refused", "context_limit"],
    [{ apiKey: KEY, fake: fakeFetch({ chatStatus: 503, chatError: { code: "backup_capacity", message: "Busy." } }) }, "ask", { prompt: "x" }, "server_error", "backup_capacity"],
    [{ apiKey: KEY }, "ask", { prompt: "x", model: "no-such-model" }, "unknown_model", undefined],
    [{ apiKey: KEY }, "ask", { prompt: "x", model: "oathbreaker-kimi-k3.1-pro" }, "model_unavailable", undefined],
    [{ apiKey: KEY, limiter: new LocalLimiter(0) }, "ask", { prompt: "x" }, "busy", undefined],
    [{ fake: fakeFetch({ configStatus: 500 }) }, "list_models", {}, "server_error", undefined],
  ];
  for (const [options, name, args, outcome, code] of cases) {
    const { reports, result } = await counted(options, name, args);
    assert.ok(result.isError, `${outcome}: the client still gets an error`);
    assert.deepEqual(reports.map(call => [call.tool, call.result, call.code]), [[name, outcome, code]], outcome);
  }
});

test("an API that can't be reached is reported as unreachable", async () => {
  const offline = fakeFetch();
  const fetcher: FetchLike = async (input, init) => (new URL(String(input)).pathname === "/v1/account/balance" ? Promise.reject(new TypeError("fetch failed")) : offline.fetcher(input, init));
  const { reports } = await counted({ apiKey: KEY, fake: { fetcher, calls: offline.calls } }, "get_balance");
  assert.deepEqual(reports.map(call => call.result), ["unreachable"]);
});

test("a broken report never changes the answer", async () => {
  const { client } = await connect({ apiKey: KEY, onToolCall: () => { throw new Error("counting is down"); } });
  const result = await client.callTool({ name: "get_balance", arguments: {} });
  assert.ok(!result.isError);
  assert.match(textOf(result), /Available: \$12\.25/);
});

test("without a hook nothing is counted, and the npm package has none", async () => {
  const { client, calls } = await connect({ apiKey: KEY });
  await client.callTool({ name: "get_balance", arguments: {} });
  assert.ok(calls.every(call => !call.url.includes("/api/mcp/tool-calls")));
});

test("the site is told the tool, outcome, code and duration with the caller's key, and nothing else", async () => {
  const sent: { url: string; init?: RequestInit }[] = [];
  const fetcher: FetchLike = async (input, init) => { sent.push({ url: String(input), init }); return new Response(null, { status: 204 }); };
  const api = new OathbreakerApi({ baseUrl: "https://oathbreaker.test/", apiKey: KEY, userAgent: "oathbreaker-mcp/test (hosted)", fetch: fetcher });
  await api.reportToolCall({ tool: "ask", result: "insufficient_credit", code: "insufficient_credit", ms: 812.6 });
  await api.reportToolCall({ tool: "list_models", result: "ok", ms: 3 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, "https://oathbreaker.test/api/mcp/tool-calls");
  assert.equal(sent[0].init?.method, "POST");
  const headers = sent[0].init?.headers as Record<string, string>;
  assert.equal(headers.authorization, `Bearer ${KEY}`);
  assert.equal(headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(String(sent[0].init?.body)), { tool: "ask", result: "insufficient_credit", code: "insufficient_credit", ms: 813 });
  assert.deepEqual(JSON.parse(String(sent[1].init?.body)), { tool: "list_models", result: "ok", ms: 3 });

  // Without a key there is no account to count for, so nothing is sent.
  const keyless = new OathbreakerApi({ baseUrl: "https://oathbreaker.test", userAgent: "t", fetch: fetcher });
  await keyless.reportToolCall({ tool: "list_models", result: "ok", ms: 1 });
  assert.equal(sent.length, 2);
});
