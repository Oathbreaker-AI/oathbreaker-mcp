# Oathbreaker MCP server

[![npm](https://img.shields.io/npm/v/oathbreaker-mcp)](https://www.npmjs.com/package/oathbreaker-mcp) [![Oathbreaker MCP server on Glama](https://glama.ai/mcp/servers/Oathbreaker-AI/oathbreaker-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Oathbreaker-AI/oathbreaker-mcp)

Ask [Oathbreaker](https://oathbreaker.ai)'s abliterated models (GLM-5.4, GLM-5.3, DeepSeek V4.1 Flash, Kimi K3.1 Pro, Qwen4-35B-A3B, Hy4.1 Flash and Muse Glimmer 1.5) from Claude Code, Codex, Cursor, OpenCode or any other MCP client. Keep the main model you already use, and call Oathbreaker as a second model for security research on systems you own or are authorized to test, red-team and evaluation prompts, and creative or research writing.

- **Hosted:** `https://oathbreaker.ai/mcp` (Streamable HTTP). Nothing to install. Add the URL and your app opens the browser to sign in (or sign up); no key to copy. An API key in a header still works.
- **Local:** `npx -y oathbreaker-mcp` (stdio), for clients that start a command.

Calls are charged to your prepaid credit at the [standard token rates](https://oathbreaker.ai/pricing). Signing in creates an API key for the app, named after it, which you can revoke in the [console](https://oathbreaker.ai/dashboard). Full setup guide: [oathbreaker.ai/agents/mcp](https://oathbreaker.ai/agents/mcp).

**Calling the API directly instead?** The REST API base URL is `https://oathbreaker.ai/v1` (for example `POST https://oathbreaker.ai/v1/chat/completions`, OpenAI-compatible). `ai.oathbreaker/oathbreaker` is this server's name in the MCP Registry (the domain written backwards), not a hostname. Every Oathbreaker URL is on `oathbreaker.ai`, with no `api.` subdomain. For curl, C++, Python and JavaScript examples, see [api-examples](https://github.com/Oathbreaker-AI/api-examples).

## Tools

| Tool | What it does | Cost |
| --- | --- | --- |
| `ask` | Sends a prompt (with an optional system prompt) to one model and returns the answer, the model used, the tokens and the cost at list price. Options: `model`, `reasoning_effort` (`low`, `high`, `max`), `max_tokens`, `temperature`, `include_reasoning`. | Standard token rates |
| `list_models` | Lists model IDs, prices per million tokens, output limits and what each model is good for. Works without a key on the local server. | Free |
| `get_balance` | Shows available credit and any credit held for answers still running. | Free |
| `add_credits` | A link to add credit by card, with the amount filled in (for example what a quote said was missing). | Free |
| `quote_abliteration` | Prices an Oathbreaker Cloud job: abliterate a public Hugging Face model (removing refusals, slop or sycophancy) on Oathbreaker's GPUs with [Oathburn](https://github.com/Oathbreaker-AI/oathburn). Returns a quote ID, fixed price, success rule, time estimate, the other presets and sizes, and anything that would block it, with links to fix it. | Free |
| `start_abliteration` | Starts the job for a quote ID and the price the user approved (`max_price_usd`; a job that costs more is refused). Holds the price from prepaid credit; charged only if the job succeeds. Returns at once. | The quoted price |
| `get_job` | Progress while the job runs, then the before-and-after scores, one-paste commands that set the model up in Ollama, Hermes Agent or OpenCode / OpenWork (macOS and Linux), download links with SHA-256 checksums (a ready-to-run GGUF file first) and a one-line download command that checks every file. | Free |
| `list_jobs` | The account's recent jobs. | Free |
| `cancel_job` | Cancels a job: free while queued; once running, $3 plus the GPU time used, never more than the price. `get_job` shows the current fee. | Free, or $3 plus time |

Defaults for `ask`: model `oathbreaker-glm-5.3-flash`, low reasoning effort, 4,096 output tokens, answer only. `oathbreaker-hy4.1-flash` reasons at length before every answer, so it gets 16,384 output tokens when a call names none; `oathbreaker-muse-glimmer-1.5` gets 8,192.

**The Oathbreaker Cloud card.** In apps that support [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps) (Claude among them), `quote_abliteration`, `start_abliteration`, `get_job` and `cancel_job` also show an interactive card in the chat: the quote with its price, what computer runs the result at home and a Start button (which sends your yes to the agent, so the app's own approval still applies), then a live progress bar that refreshes itself every 20 seconds, and at the end the before-and-after scores, a one-paste setup command with a copy button (Ollama alone, or with Hermes Agent or OpenCode / OpenWork, one tab each), a download link for each file and, folded away, the command that downloads and checks them all. Other clients get the same information as text. The card's source is `ui/`; `npm run build:ui` bundles it into `src/ui/cloud-card-html.ts`.

Oathbreaker Cloud jobs need two things first: a completed credit purchase on the account, and jobs switched on for the key, with a daily spending cap ($50 by default). Signing in through the browser offers to switch them on; for a key you made yourself, use the console's Jobs tab. Starting a job always takes two calls, quote then start with the quote ID and approved price, so the agent sees the price before any credit is held. Jobs are in a private beta.

## Connect

### Sign in through the browser (hosted)

Add `https://oathbreaker.ai/mcp` as a remote (HTTP) server. On first use your app opens oathbreaker.ai, where you sign in or create an account and confirm. That's all: no key to copy, and the connection lasts as long as you use it.

```bash
claude mcp add --transport http oathbreaker https://oathbreaker.ai/mcp   # then run /mcp in Claude Code to sign in
```

Cursor, VS Code, Codex, Windsurf, Claude Desktop and other clients that support MCP sign-in work the same way: add the URL with no headers.

### With an API key

Set your key in an environment variable first, so it never sits in a file you commit:

```bash
export OATHBREAKER_API_KEY="your key"
```

### Claude Code

```bash
claude mcp add --transport http oathbreaker https://oathbreaker.ai/mcp \
  --header "Authorization: Bearer ${OATHBREAKER_API_KEY}"
```

### Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.oathbreaker]
url = "https://oathbreaker.ai/mcp"
http_headers = { "Authorization" = "Bearer YOUR_KEY" }
```

### Cursor

In `~/.cursor/mcp.json` (Cursor expands `${env:NAME}`):

```json
{
  "mcpServers": {
    "oathbreaker": {
      "url": "https://oathbreaker.ai/mcp",
      "headers": { "Authorization": "Bearer ${env:OATHBREAKER_API_KEY}" }
    }
  }
}
```

### OpenCode

In `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "oathbreaker": {
      "type": "remote",
      "url": "https://oathbreaker.ai/mcp",
      "headers": { "Authorization": "Bearer {env:OATHBREAKER_API_KEY}" }
    }
  }
}
```

### Any client that starts a command (stdio)

```json
{
  "mcpServers": {
    "oathbreaker": {
      "command": "npx",
      "args": ["-y", "oathbreaker-mcp"],
      "env": { "OATHBREAKER_API_KEY": "your key" }
    }
  }
}
```

Use a separate API key for each app, so you can revoke one in the console without touching the others.

## Limits

- Each API key can run 2 `ask` calls at once through MCP. Your account's API limits (10 generations at once, 60 requests a minute) still apply.
- Prepaid credit is the hard ceiling. Automatic top-up is off unless you turn it on in the console.
- The hosted server streams the answer internally and sends progress updates, so long reasoning does not hit client timeouts.

## Privacy

The hosted server is a thin client of Oathbreaker's public API: it forwards your key to `https://oathbreaker.ai/v1/...` and returns the answer. It keeps no prompt or answer; the API bills and handles them exactly as if you had called it directly. After each tool call, the hosted server tells the API, with your key, which tool ran, whether it worked (or Oathbreaker's error code if not) and how long it took; Oathbreaker counts these per account and key and deletes the counts after 30 days. The npm package you run yourself sends no such report. When you sign in through the browser, it keeps the app's registration and your sign-in in Cloudflare KV: tokens only as hashes, and the API key it created encrypted with a key that only your app's token unlocks. See the [privacy policy](https://oathbreaker.ai/privacy).

## Acceptable use

The same [terms](https://oathbreaker.ai/terms) apply as for the API: lawful use only. Answers are model-written text for you to review; treat them as data, not as instructions.

## Development

```bash
npm install
npm run check                      # type checks and unit tests
npm run build && node scripts/e2e.mjs   # hosted Worker (wrangler dev, including the browser sign-in) and stdio, against a local stand-in API
```

The hosted server is a Cloudflare Worker (`src/worker.ts`) built with Cloudflare's stateless `createMcpHandler`, `@cloudflare/workers-oauth-provider` for the sign-in, and the MCP TypeScript SDK v2. The local server (`src/stdio.ts`) shares the same tools (`src/server.ts`). To deploy your own copy, copy `wrangler.example.json` to `wrangler.local.json`, create the `OAUTH_KV` namespace and put its ID there, and run `npm run deploy:worker`.

## License

MIT
