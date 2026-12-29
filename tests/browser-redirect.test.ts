import assert from "node:assert/strict";
import { test } from "node:test";
import { browserRedirect } from "../src/browser-redirect.ts";
import { LINKS } from "../src/catalog.ts";

const MCP_URL = "https://oathbreaker.ai/mcp";

test("a browser opening /mcp is sent to the setup page with a permanent redirect", () => {
  const response = browserRedirect(new Request(MCP_URL, { headers: { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" } }), LINKS.setup);
  assert.ok(response);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), "https://oathbreaker.ai/agents/mcp");
});

test("MCP clients are never redirected", () => {
  // Streamable HTTP: requests are POSTs; the optional event stream is a GET for text/event-stream.
  const post = new Request(MCP_URL, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" }, body: "{}" });
  const stream = new Request(MCP_URL, { headers: { accept: "text/event-stream" } });
  const bare = new Request(MCP_URL);
  for (const request of [post, stream, bare]) assert.equal(browserRedirect(request, LINKS.setup), undefined, `${request.method} ${request.headers.get("accept")}`);
});

const BINGBOT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/130.0.0.0 Safari/537.36";

test("a search crawler that doesn't ask for text/html is sent to the setup page too", () => {
  for (const [method, agent] of [["GET", BINGBOT], ["HEAD", BINGBOT], ["GET", "Mozilla/5.0 (compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)"]] as const) {
    const response = browserRedirect(new Request(MCP_URL, { method, headers: { accept: "*/*", "user-agent": agent } }), LINKS.setup);
    assert.equal(response?.status, 308, `${method} ${agent}`);
    assert.equal(response?.headers.get("location"), "https://oathbreaker.ai/agents/mcp");
  }
});

test("a key, an event stream, a POST or an assistant's own name keeps the MCP answer", () => {
  const kept = [
    new Request(MCP_URL, { headers: { accept: "*/*", "user-agent": BINGBOT, authorization: "Bearer synthetic" } }),
    new Request(MCP_URL, { headers: { accept: "*/*", "user-agent": BINGBOT, "x-api-key": "synthetic" } }),
    new Request(MCP_URL, { headers: { accept: "application/json, text/event-stream", "user-agent": BINGBOT } }),
    new Request(MCP_URL, { method: "POST", headers: { "user-agent": BINGBOT }, body: "{}" }),
    ...["Claude-User/1.0", "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)", "Perplexity-User/1.0", "openai-mcp/1.0.0", "node", "curl/8.7.1"]
      .map(agent => new Request(MCP_URL, { headers: { accept: "*/*", "user-agent": agent } })),
  ];
  for (const request of kept) assert.equal(browserRedirect(request, LINKS.setup), undefined, `${request.method} ${request.headers.get("user-agent")}`);
});
