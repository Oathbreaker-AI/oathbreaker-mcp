// A person who opens https://oathbreaker.ai/mcp in a browser is sent to the setup
// page. The redirect is permanent (308) so search engines credit /agents/mcp
// instead of indexing /mcp as a page of its own. MCP clients never ask for
// text/html (they POST, or GET with Accept: text/event-stream), so they are not
// redirected and reach the server as before.
//
// Some search crawlers (bingbot among them) send Accept: */* and got the sign-in
// answer (401), so directory links to /mcp counted as broken. They are recognised by
// the name in their User-Agent. The list leaves out Claude-User, ChatGPT-User and
// Perplexity-User on purpose: assistants can use those names for MCP connections too.
const SEARCH_CRAWLERS = /\b(?:Googlebot|bingbot|DuckDuckBot|YandexBot|Applebot|GPTBot|OAI-SearchBot|ClaudeBot|Claude-SearchBot|PerplexityBot)\//i;

function isSearchCrawler(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  // A request that carries a key or asks for an event stream is an MCP client, whatever it calls itself.
  if (request.headers.has("authorization") || request.headers.has("x-api-key")) return false;
  if ((request.headers.get("accept") ?? "").includes("text/event-stream")) return false;
  return SEARCH_CRAWLERS.test(request.headers.get("user-agent") ?? "");
}

export function browserRedirect(request: Request, setupUrl: string): Response | undefined {
  const browser = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
  if (!browser && !isSearchCrawler(request)) return undefined;
  return Response.redirect(setupUrl, 308);
}
