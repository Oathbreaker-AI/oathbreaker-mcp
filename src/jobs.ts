// Oathbreaker Cloud tools: modify an open-weight model on Oathbreaker's GPUs
// with Oathburn. Starting a job takes two calls on purpose (quote, then start
// with the quote ID and the price the user approved), so an agent always sees
// the price before any credit is held, and a job can never cost more than
// what was approved. Jobs run for tens of minutes, so start returns at once
// and get_job reports progress.
import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import * as z from "zod";
import { CLOUD_CARD_HTML } from "./ui/cloud-card-html.js";
import { JOB_ID, JOB_PRESETS, LINKS, QUOTE_ID, buyCreditUrl } from "./catalog.js";
import type { ServerDeps } from "./server.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

// The on-brand card hosts that support MCP Apps (Claude among them) show for
// these tools. The text result stays complete for every other client; the card
// reads structuredContent ({ kind, data }) and follows a job with get_job.
export const CLOUD_CARD_URI = "ui://oathbreaker/cloud-card.html";
const CARD_META = { ui: { resourceUri: CLOUD_CARD_URI }, "ui/resourceUri": CLOUD_CARD_URI };
const card = (kind: "quote" | "job", data: unknown, text: string) => ({ text, structured: { kind, data } as Record<string, unknown> });
type Helpers = {
  text: (value: string, isError?: boolean) => ToolResult;
  missingKey: (mode: ServerDeps["mode"]) => ToolResult;
  describeError: (error: unknown) => ToolResult;
};

const money = (value: unknown) => typeof value === "number" ? (Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`) : "?";
const minutes = (seconds: unknown) => typeof seconds === "number" ? `about ${Math.max(1, Math.round(seconds / 60))} minutes` : "unknown time";
const size = (bytes: unknown) => typeof bytes !== "number" ? "" : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
const when = (value: unknown) => typeof value === "string" ? value.replace("T", " ").replace(/\.\d+Z$/, " UTC") : "unknown";
const billions = (value: unknown) => typeof value === "number" ? `${Number.isInteger(value / 1e9) ? value / 1e9 : (value / 1e9).toFixed(1)}B` : "?";

const FILE_KINDS: Record<string, string> = {
  gguf: "ready to run in llama.cpp, Ollama or LM Studio",
  weights: "full weights for Transformers or vLLM",
  card: "model card",
  report: "scores before and after",
};

export function describeQuote(q: any): string {
  const lines = [
    `Quote ${q.id}: ${q.preset_label ?? q.preset} for ${q.model} (commit ${String(q.revision).slice(0, 12)}, ${billions(q.parameters)} parameters, ${q.license}, ${q.model_gb} GB).`,
    `Price: ${money(q.price_usd)}, fixed. ${q.charges}`,
  ];
  if (q.success_rule) lines.push(`Success rule: ${q.success_rule}`);
  lines.push(
    `Estimated time: about ${q.estimated_minutes} minutes for ${q.trials} trials.${q.output ? ` You get: ${q.output}` : ""}`,
    `This quote is valid until ${when(q.expires_at)}.`,
  );
  const presets = (q.options?.presets ?? []).filter((p: any) => !p.selected);
  if (presets.length) lines.push(`Other presets (quote again with preset): ${presets.map((p: any) => `${p.id} (${p.description ?? p.label})`).join("; ")}.`);
  const sizes = q.options?.sizes ?? [];
  if (sizes.length) lines.push(`Prices by model size: ${sizes.map((s: any) => `up to ${billions(s.max_parameters)} parameters ${money(s.price_usd)}`).join(", ")}.`);
  if (q.can_start) {
    const price = q.start_with?.max_price_usd ?? q.price_usd;
    lines.push(`To run it, show the user the ${money(price)} price${q.runs_on?.summary ? " and what computer runs the result" : ""}, and once they agree, call start_abliteration with quote_id "${q.id}" and max_price_usd ${price}.`);
  } else {
    lines.push("This job can't start yet:", ...(q.blockers ?? []).map((b: any) => `- ${b.message}`));
    if ((q.blockers ?? []).some((b: any) => b.code === "insufficient_credit" || b.code === "purchase_required")) {
      lines.push("Give the user the link above to add credit (it opens checkout with the amount filled in), then quote again. Automatic top-up in the console keeps credit from running out.");
    }
  }
  return lines.join("\n");
}

// What a running job is doing, from the phase its GPU worker last reported.
function where(progress: any): string {
  const percent = typeof progress?.percent === "number" ? ` (${progress.percent}%)` : "";
  switch (progress?.phase) {
    case "saving": return "The trials are done; saving the modified model.";
    case "converting": return "The model is uploaded; finishing the GGUF file.";
    case "uploading": return `Uploading the result${percent}.`;
    case "preparing": return "Loading the model.";
    default: return progress?.trial ? `Trial ${progress.trial} of ${progress.of}, ${minutes(progress.remaining_seconds)} left.` : "Loading the model.";
  }
}

export function describeJob(job: any): string {
  const head = `Job ${job.id} (${job.preset_label ?? job.preset} for ${job.model}): ${job.status}.`;
  switch (job.status) {
    case "queued":
      return `${head} Waiting for a GPU, which costs nothing; cancelling now is free. ${money(job.held_usd)} is held, and charged only if the job succeeds. Check again with get_job in about ${Math.round((job.check_again_in_seconds ?? 60) / 60)} minute(s); keep working on other things meanwhile.`;
    case "running": {
      // The fee grows with the time the job has run, so say what it is now.
      const cancel = typeof job.cancel_fee_usd === "number" ? ` Cancelling now would cost ${money(job.cancel_fee_usd)}.` : "";
      return `${head} ${where(job.progress)} ${money(job.held_usd)} is held, and charged only if the job succeeds.${cancel} Check again with get_job in about ${Math.round((job.check_again_in_seconds ?? 120) / 60)} minutes.`;
    }
    case "succeeded": {
      const result = job.result ?? {};
      const scores = (result.scores ?? []).map((s: any) => `- ${s.name}: ${s.before_display ?? s.before} before, ${s.after_display ?? s.after} after`);
      const files = (result.files ?? []).map((f: any) => {
        const kind = FILE_KINDS[f.kind] ? `, ${FILE_KINDS[f.kind]}` : "";
        return `- ${f.name} (${size(f.bytes)}${kind}): ${f.url}${f.sha256 ? `\n  sha256 ${f.sha256}` : ""}`;
      });
      const lines = [
        `${head} Charged ${money(job.charged_usd)}.`,
        ...(scores.length ? ["Result (KL divergence measures how far answers to harmless prompts drifted; lower is better):", ...scores] : []),
      ];
      if (result.files_deleted) {
        lines.push("The files have expired and were deleted.");
        return lines.join("\n");
      }
      lines.push(`Download links expire in 24 hours (call get_job again for fresh ones); the files are kept until ${when(result.files_expire_at)}.`);
      const setup = result.setup;
      if (setup?.ollama_command) {
        lines.push(
          "To run it on the user's computer (macOS or Linux, with Ollama installed), give them one of these to paste into a terminal. Each downloads what Ollama needs, checks every file, adds the model to Ollama with its chat format and tool calling set up, and tests it:",
          `- Ollama: ${setup.ollama_command}`,
          ...(setup.hermes_command ? [`- Ollama and Hermes Agent: ${setup.hermes_command}`] : []),
          ...(setup.opencode_command ? [`- Ollama and OpenCode / OpenWork: ${setup.opencode_command} (this adds it to OpenCode's global config; for OpenWork, put the workspace folder's path at the end)`] : []),
          ...(setup.agent_model ? [`Agents then use the model "${setup.agent_model}" (64K context), which the Hermes and OpenCode commands add to the "${setup.agent_provider ?? "oathbreaker-local"}" provider.`] : []),
          "Or download the files:",
        );
      }
      lines.push(
        result.gguf ? "The .gguf file alone is enough to run the model locally. The safetensors files, with the other files in the same folder, are the full model." : "Download every file into one folder; together they are the model.",
        ...files,
      );
      if (result.download_script) {
        lines.push("To download everything and check every file (macOS or Linux), the user can run:", "```sh", String(result.download_script).trim(), "```");
      }
      return lines.join("\n");
    }
    default:
      return `${head} ${job.failure?.message ?? "The job did not finish."}`;
  }
}

export function registerJobTools(server: McpServer, deps: ServerDeps, h: Helpers) {
  const { api, mode } = deps;
  const run = async (call: () => Promise<string | { text: string; structured: Record<string, unknown> }>): Promise<ToolResult> => {
    if (!api.hasKey) return h.missingKey(mode);
    try {
      const value = await call();
      return typeof value === "string" ? h.text(value) : { ...h.text(value.text), structuredContent: value.structured };
    } catch (error) { return h.describeError(error); }
  };

  registerAppResource(server, "Oathbreaker Cloud card", CLOUD_CARD_URI, {
    description: "Live card for Oathbreaker Cloud quotes and jobs: price, what computer runs the result, progress and the download commands.",
    _meta: { ui: { prefersBorder: false } },
  }, async () => ({ contents: [{ uri: CLOUD_CARD_URI, mimeType: RESOURCE_MIME_TYPE, text: CLOUD_CARD_HTML }] }));
  const jobCard = async (job: Promise<any>) => { const value = await job; return card("job", value, describeJob(value)); };

  server.registerTool(
    "quote_abliteration",
    {
      title: "Price an abliteration job",
      description: [
        "Get a fixed price and time estimate for abliterating an open-weight Hugging Face model on Oathbreaker Cloud (Oathbreaker's GPUs, running the Oathburn tool).",
        "Abliteration removes a model's refusals (or, with other presets, slop or sycophancy) without training; the result is the full modified model plus a ready-to-run GGUF file to download.",
        "Free: nothing is charged or held. Supports public, ungated text-generation models with an apache-2.0 or MIT license; the quote lists the sizes on offer.",
        "Use the model's Hugging Face ID, like Qwen/Qwen3-4B-Instruct-2507. Show the user the price, the success rule and what computer runs the result at home, then call start_abliteration if they agree.",
      ].join(" "),
      inputSchema: z.object({
        model: z.string().min(3).max(193).describe("Hugging Face model ID, like Qwen/Qwen3-4B-Instruct-2507."),
        preset: z.enum(JOB_PRESETS).optional().describe("refusals (default): remove refusals. noslop: reduce purple prose. nosyco: reduce sycophancy."),
        revision: z.string().regex(/^[0-9a-f]{40}$/).optional().describe("A full commit hash to pin. Default: the latest commit."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: CARD_META,
    },
    async (args, ctx) => run(async () => {
      const quote = await api.jobs("POST", "/quote", {
        model: args.model, ...(args.preset ? { preset: args.preset } : {}), ...(args.revision ? { revision: args.revision } : {}),
      }, ctx.mcpReq.signal);
      return card("quote", quote, describeQuote(quote));
    }),
  );

  server.registerTool(
    "start_abliteration",
    {
      title: "Start an abliteration job",
      description: [
        "Start the Oathbreaker Cloud job described by a quote from quote_abliteration. This spends the user's prepaid Oathbreaker credit:",
        "the quoted price is held now and charged only if the job succeeds; a failed job is not charged.",
        "Only start a job the user has agreed to at the quoted price, and pass that price as max_price_usd: a job that would cost more is refused.",
        "Jobs run for tens of minutes: this returns at once with a job ID; check progress with get_job every few minutes and continue with other work meanwhile.",
      ].join(" "),
      inputSchema: z.object({
        quote_id: z.string().regex(QUOTE_ID).describe("The quote ID from quote_abliteration."),
        max_price_usd: z.number().positive().max(10_000).describe("The price in US dollars the user approved, from the quote. The job is refused if it costs more."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      _meta: CARD_META,
    },
    async (args, ctx) => run(() => jobCard(api.jobs("POST", "", { quote_id: args.quote_id, max_price_usd: args.max_price_usd }, ctx.mcpReq.signal))),
  );

  server.registerTool(
    "get_job",
    {
      title: "Check an abliteration job",
      description: "Status of an Oathbreaker Cloud job: progress while it runs, then the before-and-after scores, download links with checksums, a one-line download command, and one-paste commands that set the model up in Ollama, Hermes Agent or OpenCode / OpenWork. Free.",
      inputSchema: z.object({ job_id: z.string().regex(JOB_ID).describe("The job ID from start_abliteration or list_jobs.") }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: CARD_META,
    },
    async (args, ctx) => run(() => jobCard(api.jobs("GET", `/${args.job_id}`, undefined, ctx.mcpReq.signal))),
  );

  server.registerTool(
    "list_jobs",
    {
      title: "List abliteration jobs",
      description: "The account's 20 most recent Oathbreaker Cloud jobs with their status. Free.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (_args, ctx) => run(async () => {
      const list = await api.jobs("GET", "", undefined, ctx.mcpReq.signal);
      const jobs = Array.isArray(list?.data) ? list.data : [];
      if (!jobs.length) return `No jobs yet. Price one with quote_abliteration. Console: ${LINKS.jobs}`;
      return jobs.map((job: any) => `- ${job.id}: ${job.status}, ${job.preset_label ?? job.preset} for ${job.model}, ${money(job.price_usd)}, started ${when(job.created_at)}`).join("\n");
    }),
  );

  server.registerTool(
    "cancel_job",
    {
      title: "Cancel an abliteration job",
      description: "Cancel an Oathbreaker Cloud job. Free while it is waiting for a GPU. Once running, it costs $3 plus the GPU time the job has used, never more than the job's price, and the rest of the hold is released; get_job says what cancelling would cost right now. Tell the user that fee before cancelling a running job.",
      inputSchema: z.object({ job_id: z.string().regex(JOB_ID).describe("The job to cancel.") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      _meta: CARD_META,
    },
    async (args, ctx) => run(() => jobCard(api.jobs("POST", `/${args.job_id}/cancel`, undefined, ctx.mcpReq.signal))),
  );

  server.registerTool(
    "add_credits",
    {
      title: "Add Oathbreaker credit",
      description: "A link for the user to add prepaid Oathbreaker credit by card, with the amount filled in. Use it when a quote or answer says there isn't enough credit. Free; nothing is charged until the user pays on the page.",
      inputSchema: z.object({
        amount_usd: z.number().int().min(5).max(500).optional().describe("Credit to add in US dollars, for example the amount a quote said was needed. Default: the page's suggestion."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async args => h.text([
      `Add credit here: ${buyCreditUrl(args.amount_usd)}`,
      "The user pays on Oathbreaker's own checkout page; credit is available right after. Automatic top-up (in the same console) can keep credit from running out during long jobs.",
      api.hasKey ? "Once it's added, try again." : `No account yet? The same link signs them up first. ${mode === "hosted" ? "Then reconnect Oathbreaker in this app to sign in." : `Then create an API key in the console and set it as OATHBREAKER_API_KEY. Setup: ${LINKS.setup}`}`,
    ].join("\n")),
  );
}
