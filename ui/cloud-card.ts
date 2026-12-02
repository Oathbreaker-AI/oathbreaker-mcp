// The Oathbreaker Cloud card: what Claude (and any MCP Apps host) shows inside
// the chat for quote_abliteration, start_abliteration, get_job and cancel_job.
// It renders the tool result's structuredContent ({ kind: "quote" | "job",
// data }) and, while a job is queued or running, asks the server for get_job
// every 20 seconds through the host. The Start button never spends anything
// itself: it sends the user's "yes" into the chat, so the agent calls
// start_abliteration with the host's own approval step.
// Built into src/ui/cloud-card-html.ts by scripts/build-ui.mjs.
import { App } from "@modelcontextprotocol/ext-apps";

type Quote = {
  id: string; model: string; preset_label?: string; preset?: string; parameters?: number; license?: string; model_gb?: number;
  price_usd: number; estimated_minutes?: number; success_rule?: string | null; can_start?: boolean;
  blockers?: { message: string; url?: string }[]; runs_on?: { summary?: string; mac_memory_gb?: number | null; gpu_memory_gb?: number | null; gguf_gb?: number };
  expires_at?: string; start_with?: { max_price_usd?: number };
};
type JobFile = { name: string; bytes?: number; url?: string; kind?: string };
type Job = {
  id: string; status: "queued" | "running" | "succeeded" | "failed" | "cancelled"; model: string; preset_label?: string;
  price_usd?: number; held_usd?: number; charged_usd?: number | null; cancel_fee_usd?: number | null;
  progress?: { phase?: string | null; percent?: number | null; trial?: number | null; of?: number | null; remaining_seconds?: number | null } | null;
  result?: { scores?: { name: string; before_display?: string | null; after_display?: string | null }[]; files?: JobFile[]; files_deleted?: boolean;
    files_expire_at?: string; download_script?: string | null; gguf?: boolean;
    setup?: { ollama_command?: string; hermes_command?: string; opencode_command?: string; agent_model?: string } | null } | null;
  failure?: { message?: string } | null;
};
type Card = { kind: "quote"; data: Quote } | { kind: "job"; data: Job };

const POLL_MS = 20_000;
const root = document.getElementById("root")!;
const app = new App({ name: "Oathbreaker Cloud", version: "1.2.0" }, {}, { autoResize: true });
let current: Card | null = null;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
// Which setup command the finished-job card shows: Ollama alone, or with an agent.
let setupTab: "ollama" | "hermes" | "opencode" = "ollama";

const MARK = `<svg class="mark" viewBox="0 0 29 32" aria-hidden="true"><path d="M14.5 1 28 8.7v10.8l-6.5-3.8v-3.3l-7-4-7 4v7.2l7 4 7-4 6.5 3.8L14.5 31 1 23.3V8.7L14.5 1Z"/><path d="m12 12 8 4.6-8 4.6V12Z"/></svg>`;
const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (value?: number | null) => typeof value === "number" ? `$${Number.isInteger(value) ? value : value.toFixed(2)}` : "—";
const size = (bytes?: number) => typeof bytes !== "number" ? "" : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
const billions = (value?: number) => typeof value === "number" ? `${Number((value / 1e9).toFixed(1))}B` : "";
const day = (iso?: string) => iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "";

function header(status: string, tone = "") {
  return `<header><div class="brand">${MARK}<span>OATHBREAKER CLOUD</span></div><span class="pill ${tone}"><i></i>${esc(status)}</span></header>`;
}
function title(model: string, detail: string) {
  return `<div class="title"><h1>${esc(model)}</h1><p>${esc(detail)}</p></div>`;
}

function renderQuote(q: Quote) {
  const detail = [q.preset_label ?? q.preset, billions(q.parameters) && `${billions(q.parameters)} parameters`, q.license].filter(Boolean).join(" · ");
  const machine = q.runs_on ? [q.runs_on.mac_memory_gb && `Mac · ${q.runs_on.mac_memory_gb} GB`, q.runs_on.gpu_memory_gb && `PC · ${q.runs_on.gpu_memory_gb} GB GPU`].filter(Boolean).join("<br>") : "";
  const price = q.start_with?.max_price_usd ?? q.price_usd;
  const blockers = (q.blockers ?? []).map(b => `<li>${esc(b.message.replace(/https?:\/\/\S+/g, "").trim())}${b.url ? ` <a href="#" data-link="${esc(b.url)}">Fix</a>` : ""}</li>`).join("");
  root.innerHTML = `${header(q.can_start === false ? "CAN'T START YET" : "QUOTE", q.can_start === false ? "warn" : "")}
    ${title(q.model, detail)}
    <div class="price"><strong>${money(q.price_usd)}</strong><span>fixed price · charged only if it works</span></div>
    <div class="stats">
      <div><small>TIME</small><b>~${esc(q.estimated_minutes ?? "?")} min</b></div>
      <div><small>RUNS AT HOME ON</small><b>${machine || "—"}</b></div>
      <div><small>YOU GET</small><b>${q.runs_on?.gguf_gb ? `${q.runs_on.gguf_gb} GB GGUF` : "GGUF"} + full weights</b></div>
    </div>
    ${q.success_rule ? `<p class="note">${esc(q.success_rule)}</p>` : ""}
    ${blockers ? `<ul class="blockers">${blockers}</ul>` : ""}
    <div class="actions">${q.can_start === false ? "" : `<button class="primary" data-start="${esc(price)}">Start · ${money(price)}</button>`}<span class="hint">${q.can_start === false ? "Fix the above, then quote again." : `Quote valid until ${q.expires_at ? new Date(q.expires_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "soon"}.`}</span></div>`;
}

// Where the job is, as a share of the whole run.
function progressOf(job: Job) {
  const p = job.progress ?? {};
  if (job.status === "succeeded") return { percent: 100, label: "DONE" };
  if (job.status === "queued") return { percent: 2, label: "WAITING FOR A GPU" };
  if (job.status !== "running") return { percent: 0, label: job.status.toUpperCase() };
  const sub = typeof p.percent === "number" ? p.percent / 100 : 0;
  switch (p.phase) {
    case "preparing": return { percent: 6, label: "LOADING THE MODEL" };
    case "saving": return { percent: 84, label: "SAVING THE MODEL" };
    case "converting": return { percent: 88 + sub * 4, label: "MAKING THE GGUF" };
    case "uploading": return { percent: 92 + sub * 7, label: `UPLOADING${typeof p.percent === "number" ? ` ${p.percent}%` : ""}` };
  }
  if (p.trial && p.of) return { percent: 8 + (p.trial / p.of) * 74, label: `TRIAL ${p.trial} / ${p.of}` };
  return { percent: 6, label: "LOADING THE MODEL" };
}

function commandBlock(label: string, command: string, hint = "") {
  return `<div class="cmd"><div class="cmd-head"><small>${esc(label)}</small><button class="copy" data-copy="${esc(command)}">Copy</button></div><pre>${esc(command)}</pre>${hint ? `<p class="cmd-hint">${esc(hint)}</p>` : ""}</div>`;
}

// One paste that downloads, checks and sets the model up: in Ollama, or in Ollama and an agent.
const SETUP_TABS = [
  { id: "ollama", label: "Ollama", key: "ollama_command", hint: "Downloads what Ollama needs, checks every file, adds the model with its chat format and tool calling, and tests it." },
  { id: "hermes", label: "Hermes", key: "hermes_command", hint: "The same, then adds a 64K-context version to Hermes Agent and tests it in a Hermes session. Your default model stays as it is." },
  { id: "opencode", label: "OpenCode / OpenWork", key: "opencode_command", hint: "The same, then adds a 64K-context version to OpenCode's config, which OpenWork reads too. Put a workspace folder's path at the end to add it to that OpenWork workspace only." },
] as const;
function setupBlock(setup: NonNullable<NonNullable<Job["result"]>["setup"]>) {
  const tabs = SETUP_TABS.filter(tab => setup[tab.key]);
  if (!tabs.length) return "";
  const active = tabs.find(tab => tab.id === setupTab) ?? tabs[0];
  const switcher = tabs.length > 1 ? `<div class="tabs" role="tablist">${tabs.map(tab => `<button role="tab" aria-selected="${tab.id === active.id}" class="${tab.id === active.id ? "on" : ""}" data-tab="${tab.id}">${esc(tab.label)}</button>`).join("")}</div>` : "";
  return `<div class="setup"><div class="setup-head"><small>RUN IT ON YOUR COMPUTER · TERMINAL, MACOS OR LINUX</small>${switcher}</div>
    ${commandBlock(`SET IT UP IN ${active.label.toUpperCase()}`, setup[active.key]!, active.hint)}</div>`;
}

function renderJob(job: Job) {
  const { percent, label } = progressOf(job);
  const tone = job.status === "succeeded" ? "ok" : job.status === "failed" || job.status === "cancelled" ? "warn" : "live";
  const left = job.progress?.remaining_seconds ? `~${Math.max(1, Math.round(job.progress.remaining_seconds / 60))} min left` : "";
  let body = "";
  if (job.status === "queued" || job.status === "running") {
    body = `<div class="bar"><span style="width:${percent.toFixed(1)}%"></span></div>
      <div class="row"><b>${esc(label)}</b><span>${esc(left)}</span></div>
      <p class="note">${money(job.held_usd ?? job.price_usd)} is held from your credit and charged only if the job succeeds.${typeof job.cancel_fee_usd === "number" ? ` Cancelling now would cost ${money(job.cancel_fee_usd)}.` : job.status === "queued" ? " Cancelling is free while it waits." : ""} This card updates by itself; you can leave the chat and ask later.</p>`;
  } else if (job.status === "succeeded") {
    const result = job.result ?? {};
    const scores = (result.scores ?? []).map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.before_display ?? "—")}</td><td class="after">${esc(s.after_display ?? "—")}</td></tr>`).join("");
    const gguf = (result.files ?? []).find(f => f.kind === "gguf" || f.name.endsWith(".gguf"));
    const local = `${job.model.split("/").pop()!.toLowerCase().replace(/[^a-z0-9.-]+/g, "-")}-abliterated`;
    // Each file opens in the browser, which downloads it.
    const files = (result.files ?? []).map(f => `<li>${f.url ? `<a href="#" data-link="${esc(f.url)}" title="Download ${esc(f.name)}">${esc(f.name)}</a>` : `<span>${esc(f.name)}</span>`}<small>${esc(size(f.bytes))}${f.kind === "gguf" ? " · ready to run" : ""}</small></li>`).join("");
    body = `<div class="bar done"><span style="width:100%"></span></div>
      <div class="row"><b>Charged ${money(job.charged_usd)}</b><span>${result.files_expire_at ? `files kept until ${esc(day(result.files_expire_at))}` : ""}</span></div>
      ${scores ? `<table><thead><tr><th></th><th>BEFORE</th><th>AFTER</th></tr></thead><tbody>${scores}</tbody></table>` : ""}
      ${result.files_deleted ? `<p class="note">The files have expired and were deleted.</p>` : `
        ${result.setup ? setupBlock(result.setup) : gguf ? commandBlock("RUN IT IN OLLAMA (after downloading, same folder)", `echo 'FROM ./${gguf.name}' > Modelfile\nollama create ${local} -f Modelfile\nollama run ${local}`) : ""}
        ${files ? `<div class="files-head"><small>DOWNLOAD THE FILES</small><span class="hint">links work for 24 hours</span></div><ul class="files">${files}</ul>` : ""}
        ${result.download_script ? `<details><summary>Download them all from a terminal instead</summary>${commandBlock("DOWNLOAD AND CHECK EVERY FILE", String(result.download_script).trim())}</details>` : ""}`}`;
  } else {
    body = `<p class="note">${esc(job.failure?.message ?? "The job did not finish.")} Nothing was charged${job.status === "cancelled" && job.charged_usd ? ` beyond the ${money(job.charged_usd)} cancel fee` : ""}.</p>`;
  }
  root.innerHTML = `${header(job.status === "running" ? "RUNNING" : job.status.toUpperCase(), tone)}
    ${title(job.model, [job.preset_label, money(job.price_usd)].filter(Boolean).join(" · "))}${body}
    <footer><code>${esc(job.id)}</code></footer>`;
}

function render(card: Card) {
  current = card;
  if (card.kind === "quote") renderQuote(card.data); else renderJob(card.data);
  schedulePoll();
}

function cardFrom(result: { structuredContent?: unknown } | undefined): Card | null {
  const value = result?.structuredContent as Card | undefined;
  return value && (value.kind === "quote" || value.kind === "job") && value.data && typeof value.data === "object" ? value : null;
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (current?.kind !== "job" || (current.data.status !== "queued" && current.data.status !== "running")) return;
  const jobId = current.data.id;
  pollTimer = setTimeout(async () => {
    try {
      const card = cardFrom(await app.callServerTool({ name: "get_job", arguments: { job_id: jobId } }));
      if (card?.kind === "job" && card.data.id === jobId) { render(card); return; }
    } catch { /* keep the last state and try again */ }
    schedulePoll();
  }, POLL_MS);
}

async function copy(text: string, button: HTMLElement) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const area = document.createElement("textarea");
    area.value = text; document.body.appendChild(area); area.select();
    try { document.execCommand("copy"); } finally { area.remove(); }
  }
  button.textContent = "Copied"; setTimeout(() => { button.textContent = "Copy"; }, 1600);
}

root.addEventListener("click", event => {
  const target = (event.target as HTMLElement).closest<HTMLElement>("[data-copy],[data-start],[data-link],[data-tab]");
  if (!target) return;
  event.preventDefault();
  if (target.dataset.tab && current?.kind === "job") { setupTab = target.dataset.tab as typeof setupTab; renderJob(current.data); return; }
  if (target.dataset.copy !== undefined) void copy(target.dataset.copy, target);
  if (target.dataset.link) void app.openLink({ url: target.dataset.link });
  if (target.dataset.start !== undefined && current?.kind === "quote") {
    target.setAttribute("disabled", "");
    target.textContent = "Asked Claude to start it…";
    void app.sendMessage({ role: "user", content: [{ type: "text", text: `Yes, start the Oathbreaker job for ${current.data.model} at ${money(Number(target.dataset.start))} (quote ${current.data.id}).` }] });
  }
});

function applyTheme() {
  const context = app.getHostContext();
  const theme = context?.theme;
  if (theme) document.documentElement.dataset.theme = theme;
  const variables = context?.styles?.variables as Record<string, string | undefined> | undefined;
  if (variables) for (const [name, value] of Object.entries(variables)) if (value) document.documentElement.style.setProperty(name, value);
}

app.ontoolresult = result => { const card = cardFrom(result); if (card) render(card); };
// Design preview outside a host: cloud-card.html#preview=<url-encoded card JSON>.
if (location.hash.startsWith("#preview=")) { try { const card = cardFrom({ structuredContent: JSON.parse(decodeURIComponent(location.hash.slice(9))) }); if (card) { current = card; if (card.kind === "quote") renderQuote(card.data); else renderJob(card.data); } } catch { /* ignore */ } }
app.onhostcontextchanged = () => applyTheme();
app.onteardown = async () => { clearTimeout(pollTimer); return {}; };
void app.connect().then(applyTheme);
