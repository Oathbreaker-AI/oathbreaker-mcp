// A person who opens https://oathbreaker.ai/mcp in a browser is sent to the setup
// page. The redirect is permanent (308) so search engines credit /agents/mcp
// instead of indexing /mcp as a page of its own. MCP clients never ask for
// text/html (they POST, or GET with Accept: text/event-stream), so they are not
// redirected and reach the server as before.
export function browserRedirect(request: Request, setupUrl: string): Response | undefined {
  if (request.method !== "GET") return undefined;
  if (!(request.headers.get("accept") ?? "").includes("text/html")) return undefined;
  return Response.redirect(setupUrl, 308);
}
