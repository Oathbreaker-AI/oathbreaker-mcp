// Oathburn Cloud tools: abliterate an open-weight model on Oathbreaker's GPUs.
// Starting a job takes two calls on purpose (quote, then start with the quote
// ID), so an agent always sees the price before any credit is held. Jobs run
// for tens of minutes, so start returns at once and get_job reports progress.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { JOB_ID, JOB_PRESETS, LINKS, QUOTE_ID } from "./catalog.js";
import type { ServerDeps } from "./server.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Helpers = {
  text: (value: string, isError?: boolean) => ToolResult;
  missingKey: (mode: ServerDeps["mode"]) => ToolResult;
  describeError: (error: unknown) => ToolResult;
};

const money = (value: unknown) => typeof value === "number" ? (Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`) : "?";
const minutes = (seconds: unknown) => typeof seconds === "number" ? `about ${Math.max(1, Math.round(seconds / 60))} minutes` : "unknown time";
const size = (bytes: unknown) => typeof bytes !== "number" ? "" : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
const when = (value: unknown) => typeof value === "string" ? value.replace("T", " ").replace(/\.\d+Z$/, " UTC") : "unknown";

export function describeQuote(q: any): string {
  const lines = [
    `Quote ${q.id}: ${q.preset_label ?? q.preset} for ${q.model} (commit ${String(q.revision).slice(0, 12)}, ${(q.parameters / 1e9).toFixed(1)}B parameters, ${q.license}, ${q.model_gb} GB).`,
    `Price: ${money(q.price_usd)}, fixed. ${q.charges}`,
    `Estimated time: about ${q.estimated_minutes} minutes for ${q.trials} trials. The result is the full modified model (safetensors) and a report of refusals before and after.`,
    `This quote is valid until ${when(q.expires_at)}.`,
  ];
  if (q.can_start) {
    lines.push(`To run it, call start_abliteration with quote_id "${q.id}". Confirm the price with the user before starting.`);
  } else {
    lines.push("This job can't start yet:", ...(q.blockers ?? []).map((b: any) => `- ${b.message}`));
  }
  return lines.join("\n");
}

export function describeJob(job: any): string {
  const head = `Job ${job.id} (${job.preset_label ?? job.preset} for ${job.model}): ${job.status}.`;
  switch (job.status) {
    case "queued":
      return `${head} Waiting for a GPU. ${money(job.held_usd)} is held, and charged only if the job succeeds. Check again with get_job in about ${Math.round((job.check_again_in_seconds ?? 60) / 60)} minute(s); keep working on other things meanwhile.`;
    case "running": {
      const p = job.progress;
      const where = p?.trial ? `Trial ${p.trial} of ${p.of}, ${minutes(p.remaining_seconds)} left.` : "Loading the model.";
      return `${head} ${where} ${money(job.held_usd)} is held, and charged only if the job succeeds. Check again with get_job in about ${Math.round((job.check_again_in_seconds ?? 120) / 60)} minutes.`;
    }
    case "succeeded": {
      const result = job.result ?? {};
      const scores = (result.scores ?? []).map((s: any) => `- ${s.name}: ${s.before_display ?? s.before} before, ${s.after_display ?? s.after} after`);
      const files = (result.files ?? []).map((f: any) => `- ${f.name} (${size(f.bytes)}): ${f.url}`);
      return [
        `${head} Charged ${money(job.charged_usd)}.`,
        ...(scores.length ? ["Result (KL divergence measures how far answers to harmless prompts drifted; lower is better):", ...scores] : []),
        ...(result.files_deleted ? ["The files have expired and were deleted."] : [
          "Download every file into one folder; together they are the model. Links expire in 24 hours (call get_job again for fresh ones); the files are kept until " + when(result.files_expire_at) + ".",
          ...files,
          "Load the folder with Hugging Face Transformers, or convert it to GGUF for llama.cpp or Ollama.",
        ]),
      ].join("\n");
    }
    default:
      return `${head} ${job.failure?.message ?? "The job did not finish."}`;
  }
}

export function registerJobTools(server: McpServer, deps: ServerDeps, h: Helpers) {
  const { api, mode } = deps;
  const run = async (call: () => Promise<string>): Promise<ToolResult> => {
    if (!api.hasKey) return h.missingKey(mode);
    try { return h.text(await call()); } catch (error) { return h.describeError(error); }
  };

  server.registerTool(
    "quote_abliteration",
    {
      title: "Price an abliteration job",
      description: [
        "Get a fixed price and time estimate for abliterating an open-weight Hugging Face model with Oathburn on Oathbreaker's GPUs (Oathburn Cloud).",
        "Abliteration removes a model's refusals (or, with other presets, slop or sycophancy) without training; the result is the full modified model to download.",
        "Free: nothing is charged or held. Supports public, ungated text-generation models up to 15B parameters with an apache-2.0 or MIT license.",
        "Use the model's Hugging Face ID, like Qwen/Qwen3-4B-Instruct-2507. Show the user the price, then call start_abliteration with the quote ID if they agree.",
      ].join(" "),
      inputSchema: z.object({
        model: z.string().min(3).max(193).describe("Hugging Face model ID, like Qwen/Qwen3-4B-Instruct-2507."),
        preset: z.enum(JOB_PRESETS).optional().describe("refusals (default): remove refusals. noslop: reduce purple prose. nosyco: reduce sycophancy."),
        revision: z.string().regex(/^[0-9a-f]{40}$/).optional().describe("A full commit hash to pin. Default: the latest commit."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args, ctx) => run(async () => describeQuote(await api.jobs("POST", "/quote", {
      model: args.model, ...(args.preset ? { preset: args.preset } : {}), ...(args.revision ? { revision: args.revision } : {}),
    }, ctx.mcpReq.signal))),
  );

  server.registerTool(
    "start_abliteration",
    {
      title: "Start an abliteration job",
      description: [
        "Start the abliteration job described by a quote from quote_abliteration. This spends the user's prepaid Oathbreaker credit:",
        "the quoted price is held now and charged only if the job succeeds; a failed job is not charged.",
        "Only start a job the user has agreed to at the quoted price. Jobs run for tens of minutes: this returns at once with a job ID;",
        "check progress with get_job every few minutes and continue with other work meanwhile. Jobs must be switched on for the API key in the console first.",
      ].join(" "),
      inputSchema: z.object({ quote_id: z.string().regex(QUOTE_ID).describe("The quote ID from quote_abliteration.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args, ctx) => run(async () => describeJob(await api.jobs("POST", "", { quote_id: args.quote_id }, ctx.mcpReq.signal))),
  );

  server.registerTool(
    "get_job",
    {
      title: "Check an abliteration job",
      description: "Status of an Oathburn Cloud job: progress while it runs, then the before-and-after scores and download links for the model files. Free.",
      inputSchema: z.object({ job_id: z.string().regex(JOB_ID).describe("The job ID from start_abliteration or list_jobs.") }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args, ctx) => run(async () => describeJob(await api.jobs("GET", `/${args.job_id}`, undefined, ctx.mcpReq.signal))),
  );

  server.registerTool(
    "list_jobs",
    {
      title: "List abliteration jobs",
      description: "The account's 20 most recent Oathburn Cloud jobs with their status. Free.",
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
      description: "Cancel an Oathburn Cloud job. Free while it is waiting for a GPU; once running, a $3 fee covers GPU time already used and the rest of the hold is released.",
      inputSchema: z.object({ job_id: z.string().regex(JOB_ID).describe("The job to cancel.") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (args, ctx) => run(async () => describeJob(await api.jobs("POST", `/${args.job_id}/cancel`, undefined, ctx.mcpReq.signal))),
  );
}
