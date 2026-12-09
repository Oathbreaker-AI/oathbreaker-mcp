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
