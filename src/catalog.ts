// Fixed facts about the tools. Prices, limits and the model list are read live
// from https://oathbreaker.ai/api/config, so a price change on the site needs
// no new release here. Only the one-line notes below are kept in this file;
// a model without a note still works and is listed.

export const SITE = "https://oathbreaker.ai";
export const DEFAULT_MODEL = "oathbreaker-glm-5.3-flash";
export const DEFAULT_MAX_TOKENS = 4096;
/**
 * Models that reason at length before every answer. With the usual default an
 * answer could stop in the middle of the reasoning, so a call that names no
 * max_tokens gets this much room on them.
 */
export const MODEL_MAX_TOKENS: Record<string, number> = { "oathbreaker-hy4.1-flash": 16_384, "oathbreaker-muse-glimmer-1.5": 8_192 };
export const defaultMaxTokens = (model: string) => MODEL_MAX_TOKENS[model] ?? DEFAULT_MAX_TOKENS;
export const DEFAULT_EFFORT = "low" as const;
/** Generations one API key may run at once through MCP. */
export const MCP_SLOTS_PER_KEY = 2;

export const LINKS = {
  keys: `${SITE}/dashboard`,
  credits: `${SITE}/credits`,
  setup: `${SITE}/agents/mcp`,
  terms: `${SITE}/terms`,
  docs: `${SITE}/docs`,
  pricing: `${SITE}/pricing`,
  jobs: `${SITE}/dashboard?view=jobs`,
  signup: `${SITE}/sign-up`,
};

/**
 * The console's one-time purchase, with an amount preselected when given.
 * "from=mcp" lets the site count a purchase as begun through MCP (only for
 * people who allow analytics there); it carries nothing about the person.
 */
export function buyCreditUrl(amountUsd?: number) {
  const params = new URLSearchParams(amountUsd ? { buy: String(Math.ceil(amountUsd)) } : {});
  params.set("from", "mcp");
  return `${SITE}/dashboard?${params}#get-credit`;
}

export const JOB_PRESETS = ["refusals", "noslop", "nosyco"] as const;
export const JOB_ID = /^job_[A-Za-z0-9]{24}$/;
export const QUOTE_ID = /^jq_[A-Za-z0-9]{24}$/;

export const MODEL_NOTES: Record<string, string> = {
  "oathbreaker-glm-5.4": "Z.ai's newest GLM, built for long coding and agent tasks; same price as GLM-5.3.",
  "oathbreaker-glm-5.3": "Strong general model for everyday coding, analysis and long answers.",
  "oathbreaker-glm-5.3-flash": "Fast and low-cost; the default for quick questions.",
  "oathbreaker-deepseek-v4.1-flash": "Low-cost alternative with a different style; good for a second opinion.",
  "oathbreaker-deepseek-v4.1-flash-fast": "DeepSeek V4.1 Flash on faster serving, at a slightly higher price.",
  "oathbreaker-deepseek-v4.1-flash-1214": "DeepSeek's December 2026 V4.1 Flash 1214 checkpoint, pinned for coding agents and parallel tool calling.",
  "oathbreaker-kimi-k3.1-pro": "Most capable model for hard reasoning and agentic work; highest price.",
  "oathbreaker-qwen4-35b-a3b": "Lowest price; a light agent model for background, bulk and cheap tasks.",
  "oathbreaker-hy4.1-flash": "Tencent's December 2026 Hy4.1 Flash, for everyday knowledge work and frontend code at the lowest price; reasons before every answer. Text only.",
  "oathbreaker-muse-glimmer-1.5": "Meta's December 2026 Muse Glimmer 1.5, built for agents and coding, at the lowest price; reasons before every answer. Reads images.",
};

export const EFFORTS = ["low", "high", "max"] as const;
