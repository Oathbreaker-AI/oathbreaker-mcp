import assert from "node:assert/strict";
import { test } from "node:test";
import type { FetchLike } from "../src/api.ts";
import { connect, textOf, type Recorded } from "./helpers.ts";

const QUOTE_ID = "jq_" + "Q".repeat(24);
const JOB_ID = "job_" + "J".repeat(24);

const QUOTE = {
  id: QUOTE_ID, object: "job_quote", type: "abliteration", model: "Qwen/Qwen3-4B-Instruct-2507", revision: "a".repeat(40), preset: "refusals",
  preset_label: "Remove refusals", tier: "small", price_usd: 19, estimated_minutes: 45, trials: 100, parameters: 4_022_468_096, model_gb: 8,
  license: "apache-2.0", architecture: "Qwen3ForCausalLM", output: "The full modified model (safetensors), a ready-to-run 4-bit GGUF file when it converts, a model card and a report.",
  success_rule: "Charged only if the target behavior falls by at least 50% with answers kept close to the original; otherwise nothing is charged and no files are kept.",
  expires_at: "2026-11-29T12:15:00.000Z", can_start: true, blockers: [], start_with: { quote_id: QUOTE_ID, max_price_usd: 19 },
  charges: "Starting this job holds $19 of prepaid credit. It is charged only if the job succeeds; a failed job is not charged. Cancelling while queued is free; once running it costs $3 plus $1.25 for each hour the job has run, never more than the price.",
  options: {
    presets: [
      { id: "refusals", label: "Remove refusals", description: "Answers requests it used to refuse.", selected: true },
      { id: "noslop", label: "Less slop", description: "Plainer writing, fewer clichés.", selected: false },
    ],
    sizes: [{ tier: "small", max_parameters: 4_500_000_000, price_usd: 19, estimated_minutes: 45 }, { tier: "large", max_parameters: 15_000_000_000, price_usd: 49, estimated_minutes: 150 }],
  },
};
const base = { id: JOB_ID, object: "job", type: "abliteration", model: "Qwen/Qwen3-4B-Instruct-2507", preset: "refusals", preset_label: "Remove refusals", price_usd: 19 };
const QUEUED = { ...base, status: "queued", held_usd: 19, charged_usd: null, progress: null, check_again_in_seconds: 60, result: null, failure: null, created_at: "2026-11-29T12:00:00.000Z" };
const RUNNING = { ...QUEUED, status: "running", progress: { phase: "optimizing", percent: null, trial: 37, of: 100, remaining_seconds: 1500 }, check_again_in_seconds: 120, cancel_fee_usd: 3.84 };
const DONE = {
  ...base, status: "succeeded", held_usd: 0, charged_usd: 19, progress: null, check_again_in_seconds: null, failure: null,
  result: {
    scores: [{ name: "Refusals", before: 97, after: 3, before_display: "97/100", after_display: "3/100" }], limits_met: true, trials_run: 100,
    gguf: true,
    files: [
      { name: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", bytes: 2_500_000_000, kind: "gguf", sha256: "b".repeat(64), url: "https://oathbreaker.ai/v1/jobs/x/files/Qwen3-4B-Instruct-2507-Q4_K_M.gguf?expires=1&signature=s", url_expires_at: "2026-11-30T12:00:00.000Z" },
      { name: "model.safetensors", bytes: 8_045_000_000, kind: "weights", sha256: "a".repeat(64), url: "https://oathbreaker.ai/v1/jobs/x/files/model.safetensors?expires=1&signature=s", url_expires_at: "2026-11-30T12:00:00.000Z" },
    ],
    download_script: "mkdir -p 'Qwen3-4B-Instruct-2507-oathburn' && cd 'Qwen3-4B-Instruct-2507-oathburn'\ncurl -fL --retry 5 -C - -o 'model.safetensors' 'https://oathbreaker.ai/...'\n",
    setup: {
      url: "https://oathbreaker.ai/v1/jobs/x/setup?expires=1&signature=s", url_expires_at: "2026-11-30T12:00:00.000Z",
      ollama_command: "curl -fsSL 'https://oathbreaker.ai/v1/jobs/x/setup?expires=1&signature=s' | bash",
      hermes_command: "curl -fsSL 'https://oathbreaker.ai/v1/jobs/x/setup?expires=1&signature=s' | bash -s -- --hermes",
      opencode_command: "curl -fsSL 'https://oathbreaker.ai/v1/jobs/x/setup?expires=1&signature=s' | bash -s -- --opencode",
      ollama_model: "qwen3-4b-instruct-2507-abliterated", agent_model: "qwen3-4b-instruct-2507-abliterated-64k", agent_provider: "oathbreaker-local", chat_format: "qwen3-instruct-2507",
    },
    files_expire_at: "2026-12-13T12:00:00.000Z", files_deleted: false,
  },
};
const FAILED = { ...base, status: "failed", held_usd: 0, charged_usd: 0, progress: null, result: null, failure: { reason: "oathburn_failed", message: "Oathburn stopped with an error while processing this model. You were not charged." } };

function jobsFetch(responses: Record<string, unknown>, status = 200) {
  const calls: Recorded[] = [];
  const fetcher: FetchLike = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ url, method: init?.method ?? "GET", headers, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const key = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
    if (!(key in responses)) return new Response("{}", { status: 404 });
    return Response.json(responses[key], { status });
  };
  return { fetcher, calls };
}

test("the job tools are listed, with the price and spending made explicit", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  const names = tools.map(tool => tool.name);
  for (const name of ["quote_abliteration", "start_abliteration", "get_job", "list_jobs", "cancel_job"]) assert.ok(names.includes(name), name);
  const start = tools.find(tool => tool.name === "start_abliteration")!;
  assert.match(start.description!, /spends the user's prepaid Oathbreaker credit/);
  assert.match(start.description!, /Only start a job the user has agreed to/);
  assert.deepEqual(Object.keys((start.inputSchema as any).properties), ["quote_id", "max_price_usd"]);
  assert.deepEqual((start.inputSchema as any).required, ["quote_id", "max_price_usd"]);
  assert.match(start.description!, /pass that price as max_price_usd/);
  assert.match(tools.find(tool => tool.name === "quote_abliteration")!.description!, /Oathbreaker Cloud/);
  assert.doesNotMatch(tools.map(tool => tool.description).join(" "), /Oathburn Cloud/);
  assert.equal(tools.find(tool => tool.name === "quote_abliteration")!.annotations?.readOnlyHint, true);
  const cancel = tools.find(tool => tool.name === "cancel_job")!;
  assert.equal(cancel.annotations?.destructiveHint, true);
  // The fee grows with the time run, so the agent is told to check it and say it first.
  assert.match(cancel.description!, /\$3 plus the GPU time the job has used, never more than the job's price/);
  assert.match(cancel.description!, /Tell the user that fee before cancelling a running job/);
});

test("job tools need a key and call nothing without one", async () => {
  const fake = jobsFetch({});
  const { client } = await connect({ fake });
  const result = await client.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507" } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Add your Oathbreaker API key/);
  assert.equal(fake.calls.length, 0);
  const { client: hosted } = await connect({ fake, mode: "hosted" });
  assert.match(textOf(await hosted.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507" } })), /reconnect https:\/\/oathbreaker\.ai\/mcp in this app and sign in/);
});

test("quote shows the price and how to start, and sends only the documented fields", async () => {
  const fake = jobsFetch({ "POST /v1/jobs/quote": QUOTE });
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const result = await client.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507", preset: "refusals" } });
  const out = textOf(result);
  assert.ok(!result.isError, out);
  assert.match(out, /Price: \$19, fixed\./);
  assert.match(out, /charged only if the job succeeds/);
  assert.match(out, new RegExp(`show the user the \\$19 price, and once they agree, call start_abliteration with quote_id "${QUOTE_ID}" and max_price_usd 19`));
  // The card gets the quote itself; the text above stays complete for clients without one.
  assert.deepEqual(result.structuredContent, { kind: "quote", data: QUOTE });
  assert.match(out, /Success rule: Charged only if the target behavior falls by at least 50%/);
  assert.match(out, /You get: The full modified model \(safetensors\), a ready-to-run 4-bit GGUF/);
  assert.match(out, /Other presets \(quote again with preset\): noslop \(Plainer writing, fewer clichés\.\)\./);
  assert.match(out, /Prices by model size: up to 4\.5B parameters \$19, up to 15B parameters \$49\./);
  assert.deepEqual(fake.calls[0].body, { model: "Qwen/Qwen3-4B-Instruct-2507", preset: "refusals" });
  assert.equal(fake.calls[0].headers.authorization, "Bearer ob_sk_test");
});

test("a quote that can't start lists what blocks it", async () => {
  const blocked = { ...QUOTE, can_start: false, blockers: [{ code: "jobs_not_enabled_for_key", message: "Jobs are off for this API key." }] };
  const { client } = await connect({ apiKey: "ob_sk_test", fake: jobsFetch({ "POST /v1/jobs/quote": blocked }) });
  const out = textOf(await client.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507" } }));
  assert.match(out, /can't start yet:\n- Jobs are off for this API key\./);
  assert.doesNotMatch(out, /call start_abliteration/);
  assert.doesNotMatch(out, /add credit/i);
  // Not enough credit: the quote's own link, and what to do with it.
  const broke = { ...QUOTE, can_start: false, blockers: [{ code: "insufficient_credit", amount_needed_usd: 14, url: "https://oathbreaker.ai/dashboard?buy=20#get-credit",
    message: "This job needs $19 of available credit; $5 is available. Add at least $14 here: https://oathbreaker.ai/dashboard?buy=20#get-credit (automatic top-up can keep it from running out)." }] };
  const { client: poor } = await connect({ apiKey: "ob_sk_test", fake: jobsFetch({ "POST /v1/jobs/quote": broke }) });
  const poorOut = textOf(await poor.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507" } }));
  assert.match(poorOut, /Add at least \$14 here: https:\/\/oathbreaker\.ai\/dashboard\?buy=20#get-credit/);
  assert.match(poorOut, /Give the user the link above to add credit .* then quote again\./);
});

test("start sends the quote ID and the approved price, and returns at once with what to do next", async () => {
  const fake = jobsFetch({ "POST /v1/jobs": QUEUED });
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const out = textOf(await client.callTool({ name: "start_abliteration", arguments: { quote_id: QUOTE_ID, max_price_usd: 19 } }));
  assert.match(out, /queued\. Waiting for a GPU, which costs nothing; cancelling now is free\. \$19 is held, and charged only if the job succeeds\./);
  assert.match(out, /get_job in about 1 minute/);
  assert.deepEqual(fake.calls[0].body, { quote_id: QUOTE_ID, max_price_usd: 19 });
  assert.equal(fake.calls[0].url, "https://oathbreaker.test/v1/jobs");
});

test("start refuses anything but a quote ID", async () => {
  const fake = jobsFetch({});
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  for (const args of [{ quote_id: "Qwen/Qwen3-4B-Instruct-2507", max_price_usd: 19 }, { quote_id: QUOTE_ID }, { quote_id: QUOTE_ID, max_price_usd: -1 }]) {
    const result = await client.callTool({ name: "start_abliteration", arguments: args });
    assert.equal(result.isError, true, JSON.stringify(args));
  }
  assert.equal(fake.calls.length, 0);
});

test("get_job reports progress, then scores and download links, then failures", async () => {
  for (const [job, pattern] of [
    [RUNNING, /running\. Trial 37 of 100, about 25 minutes left\. \$19 is held, and charged only if the job succeeds\. Cancelling now would cost \$3\.84\. Check again with get_job in about 2 minutes\./],
    // Outside the trials the worker says what it is doing.
    [{ ...RUNNING, progress: { phase: "preparing", percent: null, trial: null, of: null, remaining_seconds: null }, cancel_fee_usd: 3 }, /running\. Loading the model\. .* Cancelling now would cost \$3\./],
    [{ ...RUNNING, progress: { ...RUNNING.progress, phase: "saving" } }, /running\. The trials are done; saving the modified model\./],
    [{ ...RUNNING, progress: { ...RUNNING.progress, phase: "uploading", percent: 40 } }, /running\. Uploading the result \(40%\)\./],
    [{ ...RUNNING, progress: { ...RUNNING.progress, phase: "converting", percent: null } }, /running\. The model is uploaded; finishing the GGUF file\./],
    // An API that does not send the phase or the fee still reads right.
    [{ ...RUNNING, progress: { trial: 37, of: 100, remaining_seconds: 1500 }, cancel_fee_usd: undefined }, /running\. Trial 37 of 100, about 25 minutes left\. \$19 is held, and charged only if the job succeeds\. Check again/],
    [DONE, /succeeded\. Charged \$19\.\n.*\n- Refusals: 97\/100 before, 3\/100 after\nDownload links expire.*\nTo run it on the user's computer \(macOS or Linux, with Ollama installed\).*\n- Ollama: curl -fsSL '[^']+' \| bash\n- Ollama and Hermes Agent: curl -fsSL '[^']+' \| bash -s -- --hermes\n- Ollama and OpenCode \/ OpenWork: curl -fsSL '[^']+' \| bash -s -- --opencode \(.*\)\nAgents then use the model "qwen3-4b-instruct-2507-abliterated-64k" \(64K context\).*"oathbreaker-local" provider\.\nOr download the files:\n.*\.gguf file alone is enough.*\n- Qwen3-4B-Instruct-2507-Q4_K_M\.gguf \(2\.5 GB, ready to run in llama\.cpp, Ollama or LM Studio\): https:\/\/oathbreaker\.ai\/v1\/jobs\/x\/files\/Qwen3-4B-Instruct-2507-Q4_K_M\.gguf.*\n  sha256 b{64}\n- model\.safetensors \(8\.0 GB, full weights for Transformers or vLLM\): .*\n  sha256 a{64}\nTo download everything and check every file \(macOS or Linux\), the user can run:\n```sh\nmkdir -p/],
    [{ ...DONE, result: { ...DONE.result, setup: null } }, /succeeded\. Charged \$19\.\n.*\n- Refusals: 97\/100 before, 3\/100 after\nDownload links expire.*\n.*\.gguf file alone is enough/],
    [FAILED, /failed\. Oathburn stopped with an error .* You were not charged\./],
  ] as const) {
    const fake = jobsFetch({ [`GET /v1/jobs/${JOB_ID}`]: job });
    const { client } = await connect({ apiKey: "ob_sk_test", fake });
    const out = textOf(await client.callTool({ name: "get_job", arguments: { job_id: JOB_ID } }));
    assert.match(out, pattern);
  }
});

test("list_jobs and cancel_job", async () => {
  const fake = jobsFetch({ "GET /v1/jobs": { object: "list", data: [QUEUED, DONE] }, [`POST /v1/jobs/${JOB_ID}/cancel`]: { ...QUEUED, status: "cancelled", held_usd: 0, charged_usd: 0, failure: { reason: "cancelled_by_customer", message: "Cancelled. You were not charged." } } });
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const list = textOf(await client.callTool({ name: "list_jobs", arguments: {} }));
  assert.match(list, new RegExp(`- ${JOB_ID}: queued, Remove refusals for Qwen/Qwen3-4B-Instruct-2507, \\$19`));
  const cancelled = textOf(await client.callTool({ name: "cancel_job", arguments: { job_id: JOB_ID } }));
  assert.match(cancelled, /cancelled\. Cancelled\. You were not charged\./);
  // A job cancelled while running reports the fee that was charged.
  const late = jobsFetch({ [`POST /v1/jobs/${JOB_ID}/cancel`]: { ...QUEUED, status: "cancelled", held_usd: 0, charged_usd: 3.84, cancel_fee_usd: null, failure: { reason: "cancelled_by_customer", message: "Cancelled. A $3.84 fee covered GPU time already used." } } });
  const { client: second } = await connect({ apiKey: "ob_sk_test", fake: late });
  assert.match(textOf(await second.callTool({ name: "cancel_job", arguments: { job_id: JOB_ID } })), /cancelled\. Cancelled\. A \$3\.84 fee covered GPU time already used\./);
});

test("a start refused for credit passes on the API's own link", async () => {
  const fake = jobsFetch({ "POST /v1/jobs": { error: { code: "insufficient_credit", message: "This job needs $19 of available credit; $5 is available. Add at least $14 here: https://oathbreaker.ai/dashboard?buy=20#get-credit" } } }, 402);
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const result = await client.callTool({ name: "start_abliteration", arguments: { quote_id: QUOTE_ID, max_price_usd: 19 } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Add at least \$14 here: https:\/\/oathbreaker\.ai\/dashboard\?buy=20#get-credit.*add_credits tool/);
  assert.doesNotMatch(textOf(result), /max_tokens/);
});

test("add_credits links the console's checkout, with the amount and a sign-up path", async () => {
  const { client } = await connect({ apiKey: "ob_sk_test" });
  const out = textOf(await client.callTool({ name: "add_credits", arguments: { amount_usd: 14 } }));
  assert.match(out, /Add credit here: https:\/\/oathbreaker\.ai\/dashboard\?buy=14&from=mcp#get-credit/);
  assert.match(out, /Automatic top-up/);
  const { client: anon } = await connect({ mode: "hosted" });
  const anonOut = textOf(await anon.callTool({ name: "add_credits", arguments: {} }));
  assert.match(anonOut, /https:\/\/oathbreaker\.ai\/dashboard\?from=mcp#get-credit/);
  assert.match(anonOut, /No account yet\? The same link signs them up first\. Then reconnect Oathbreaker/);
  const { client: local } = await connect({ mode: "local" });
  assert.match(textOf(await local.callTool({ name: "add_credits", arguments: {} })), /OATHBREAKER_API_KEY/);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.find(tool => tool.name === "add_credits")!.annotations?.readOnlyHint, true);
});

test("API refusals come back as readable tool errors", async () => {
  const fake = jobsFetch({ "POST /v1/jobs/quote": { error: { code: "model_not_supported", message: "Gated models need their own license approval." } } }, 422);
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const result = await client.callTool({ name: "quote_abliteration", arguments: { model: "meta-llama/Llama-3.1-8B" } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Oathbreaker refused the request.*Gated models/);
});

test("quote and job tools point at the Oathbreaker Cloud card, which the server serves as an MCP App", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  for (const name of ["quote_abliteration", "start_abliteration", "get_job", "cancel_job"]) {
    assert.deepEqual((tools.find(tool => tool.name === name)!._meta as any)?.ui, { resourceUri: "ui://oathbreaker/cloud-card.html" }, name);
  }
  assert.equal((tools.find(tool => tool.name === "ask")!._meta as any)?.ui, undefined);
  const read = await client.readResource({ uri: "ui://oathbreaker/cloud-card.html" });
  const page = read.contents[0] as { mimeType?: string; text?: string };
  assert.equal(page.mimeType, "text/html;profile=mcp-app");
  assert.match(page.text!, /^<!doctype html>/);
  assert.match(page.text!, /OATHBREAKER CLOUD/);
});
