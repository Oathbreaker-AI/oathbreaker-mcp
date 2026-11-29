import assert from "node:assert/strict";
import { test } from "node:test";
import type { FetchLike } from "../src/api.ts";
import { connect, textOf, type Recorded } from "./helpers.ts";

const QUOTE_ID = "jq_" + "Q".repeat(24);
const JOB_ID = "job_" + "J".repeat(24);

const QUOTE = {
  id: QUOTE_ID, object: "job_quote", type: "abliteration", model: "Qwen/Qwen3-4B-Instruct-2507", revision: "a".repeat(40), preset: "refusals",
  preset_label: "Remove refusals", tier: "small", price_usd: 19, estimated_minutes: 45, trials: 100, parameters: 4_022_468_096, model_gb: 8,
  license: "apache-2.0", architecture: "Qwen3ForCausalLM", output: "Merged model weights.", expires_at: "2026-11-29T12:15:00.000Z", can_start: true, blockers: [],
  charges: "Starting this job holds $19 of prepaid credit. It is charged only if the job succeeds; a failed job is not charged.",
};
const base = { id: JOB_ID, object: "job", type: "abliteration", model: "Qwen/Qwen3-4B-Instruct-2507", preset: "refusals", preset_label: "Remove refusals", price_usd: 19 };
const QUEUED = { ...base, status: "queued", held_usd: 19, charged_usd: null, progress: null, check_again_in_seconds: 60, result: null, failure: null, created_at: "2026-11-29T12:00:00.000Z" };
const RUNNING = { ...QUEUED, status: "running", progress: { trial: 37, of: 100, remaining_seconds: 1500 }, check_again_in_seconds: 120 };
const DONE = {
  ...base, status: "succeeded", held_usd: 0, charged_usd: 19, progress: null, check_again_in_seconds: null, failure: null,
  result: {
    scores: [{ name: "Refusals", before: 97, after: 3, before_display: "97/100", after_display: "3/100" }], limits_met: true, trials_run: 100,
    files: [{ name: "model.safetensors", bytes: 8_045_000_000, url: "https://oathbreaker.ai/v1/jobs/x/files/model.safetensors?expires=1&signature=s", url_expires_at: "2026-11-30T12:00:00.000Z" }],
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
  assert.deepEqual(Object.keys((start.inputSchema as any).properties), ["quote_id"]);
  assert.equal(tools.find(tool => tool.name === "quote_abliteration")!.annotations?.readOnlyHint, true);
  assert.equal(tools.find(tool => tool.name === "cancel_job")!.annotations?.destructiveHint, true);
});

test("job tools need a key and call nothing without one", async () => {
  const fake = jobsFetch({});
  const { client } = await connect({ fake });
  const result = await client.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507" } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Add your Oathbreaker API key/);
  assert.equal(fake.calls.length, 0);
});

test("quote shows the price and how to start, and sends only the documented fields", async () => {
  const fake = jobsFetch({ "POST /v1/jobs/quote": QUOTE });
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const result = await client.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507", preset: "refusals" } });
  const out = textOf(result);
  assert.ok(!result.isError, out);
  assert.match(out, /Price: \$19, fixed\./);
  assert.match(out, /charged only if the job succeeds/);
  assert.match(out, new RegExp(`call start_abliteration with quote_id "${QUOTE_ID}"`));
  assert.match(out, /Confirm the price with the user/);
  assert.deepEqual(fake.calls[0].body, { model: "Qwen/Qwen3-4B-Instruct-2507", preset: "refusals" });
  assert.equal(fake.calls[0].headers.authorization, "Bearer ob_sk_test");
});

test("a quote that can't start lists what blocks it", async () => {
  const blocked = { ...QUOTE, can_start: false, blockers: [{ code: "jobs_not_enabled_for_key", message: "Jobs are off for this API key." }] };
  const { client } = await connect({ apiKey: "ob_sk_test", fake: jobsFetch({ "POST /v1/jobs/quote": blocked }) });
  const out = textOf(await client.callTool({ name: "quote_abliteration", arguments: { model: "Qwen/Qwen3-4B-Instruct-2507" } }));
  assert.match(out, /can't start yet:\n- Jobs are off for this API key\./);
  assert.doesNotMatch(out, /call start_abliteration/);
});

test("start sends only the quote ID and returns at once with what to do next", async () => {
  const fake = jobsFetch({ "POST /v1/jobs": QUEUED });
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const out = textOf(await client.callTool({ name: "start_abliteration", arguments: { quote_id: QUOTE_ID } }));
  assert.match(out, /queued\. Waiting for a GPU\. \$19 is held, and charged only if the job succeeds\./);
  assert.match(out, /get_job in about 1 minute/);
  assert.deepEqual(fake.calls[0].body, { quote_id: QUOTE_ID });
  assert.equal(fake.calls[0].url, "https://oathbreaker.test/v1/jobs");
});

test("start refuses anything but a quote ID", async () => {
  const fake = jobsFetch({});
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const result = await client.callTool({ name: "start_abliteration", arguments: { quote_id: "Qwen/Qwen3-4B-Instruct-2507" } });
  assert.equal(result.isError, true);
  assert.equal(fake.calls.length, 0);
});

test("get_job reports progress, then scores and download links, then failures", async () => {
  for (const [job, pattern] of [
    [RUNNING, /running\. Trial 37 of 100, about 25 minutes left\./],
    [DONE, /succeeded\. Charged \$19\.\n.*\n- Refusals: 97\/100 before, 3\/100 after\n.*\n- model\.safetensors \(8\.0 GB\): https:\/\/oathbreaker\.ai\/v1\/jobs\/x\/files\/model\.safetensors/],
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
});

test("API refusals come back as readable tool errors", async () => {
  const fake = jobsFetch({ "POST /v1/jobs/quote": { error: { code: "model_not_supported", message: "Gated models need their own license approval." } } }, 422);
  const { client } = await connect({ apiKey: "ob_sk_test", fake });
  const result = await client.callTool({ name: "quote_abliteration", arguments: { model: "meta-llama/Llama-3.1-8B" } });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Oathbreaker refused the request.*Gated models/);
});
