import { writeFile } from "node:fs/promises";
import path from "node:path";
import { regionLedger } from "./evidence.mjs";

/** Keep decisions, failed experiments, and raw evidence reviewable without another model call. */
export async function writeReport(state, directory) {
  const completed = state.sessions.filter(s => s.status === "completed");
  const ledger = regionLedger(completed, state.config.regions);
  const tokenUsage = state.usage.reduce((sum, call) => ({
    input: sum.input + (call.usage?.input_tokens ?? 0),
    cachedInput: sum.cachedInput + (call.usage?.cached_input_tokens ?? 0),
    output: sum.output + (call.usage?.output_tokens ?? 0),
    callsWithUsage: sum.callsWithUsage + Number(Boolean(call.usage)),
  }), { input: 0, cachedInput: 0, output: 0, callsWithUsage: 0 });
  const markdown = [
    "# UI experiment evidence", "", `Status: ${state.status}`, "",
    `Inference calls: ${state.calls}. Call limit: ${state.config.budget.maxCalls ?? "none (explicitly authorized)"}. Accepted operations: ${state.accepted.length}.`, "",
    `Recorded usage: ${JSON.stringify(tokenUsage)}. Dollar cost: unknown.`, "",
    "## Decisions", "",
    ...state.rounds.flatMap(r => [
      `### Round ${r.index}: ${r.status}`, "", r.proposal?.hypothesis ?? "No proposal produced.", "",
      `Screening: ${JSON.stringify(r.screenDecision ?? null)}`, "",
      `Design admission: ${JSON.stringify(r.designReview ?? null)}`, "",
      ...(r.validationError ? [`Proposal validation: ${r.validationError}`, ""] : []),
      `Independent confirmation: ${JSON.stringify(r.confirmDecision ?? null)}`, "",
    ]),
    "## Element contribution", "", "Exposure means viewport intersection, not reading. Interaction counts are descriptive and never sufficient for deletion.", "",
    "| Region | Exposed sessions | Interacted sessions | Clipped sessions | Protected |", "| --- | ---: | ---: | ---: | --- |",
    ...ledger.map(r => `| ${r.id} | ${r.exposedSessions} | ${r.interactedSessions} | ${r.clippedSessions} | ${r.protected} |`), "",
    "## Sessions", "",
    ...state.sessions.map(s => `- [${s.id}](sessions/${s.id}/session.json): ${s.status}, success=${s.success}, actions=${s.actions}. [First view](sessions/${s.id}/00.png). [Final view](sessions/${s.id}/final.png).`), "",
    "## First-use comprehension", "",
    ...state.sessions.filter(s => s.comprehension).flatMap(s => [
      `### ${s.id}: ${s.comprehension.correct}/${s.comprehension.total}`, "",
      ...s.comprehension.items.map(i => `- ${i.prompt} Result: ${i.correct ? "correct" : i.selected === "unknown" ? "unclear" : "incorrect"}. Visible evidence reported: ${i.evidence}`), "",
    ]),
    "## Limits", "", ...state.limitations.map(s => `- ${s}`), "",
    ...(state.error ? ["## Execution error", "", state.error, ""] : []),
  ].join("\n");
  await writeFile(path.join(directory, "report.md"), markdown);
  const rows = ledger.map(r => `<tr><th>${escape(r.id)}</th><td>${r.exposedSessions}</td><td>${r.interactedSessions}</td><td>${r.clippedSessions}</td><td>${escape(r.purpose ?? "")}</td></tr>`).join("");
  const sessions = state.sessions.map(s => `<tr><th><a href="sessions/${s.id}/session.json">${escape(s.id)}</a></th><td>${escape(s.status)}</td><td>${s.success ? "Pass" : "Fail"}</td><td>${s.actions}</td><td><a href="sessions/${s.id}/00.png">Start</a> / <a href="sessions/${s.id}/final.png">Finish</a></td></tr>`).join("");
  const rounds = state.rounds.map(r => `<section><h2>Round ${r.index}: ${escape(r.status)}</h2><p>${escape(r.proposal?.hypothesis ?? "No proposal produced.")}</p><p>${escape(r.proposal?.expectedBenefit ?? "")}</p>${r.designReview ? `<p><strong>Design admission:</strong> ${escape(r.designReview.reason)}</p>` : ""}${r.validationError ? `<p>${escape(r.validationError)}</p>` : ""}<details><summary>Comparison evidence</summary><pre>${escape(JSON.stringify({ objective: r.proposal?.objective, operations: r.proposal?.operations, screening: r.screenDecision, confirmation: r.confirmDecision }, null, 2))}</pre></details></section>`).join("");
  const comprehension = state.sessions.some(s => s.comprehension) ? `<h2>First-use comprehension</h2><p>Predictions are graded against fixed application contracts. These are model answers, not measurements from human instructors.</p>${state.sessions.filter(s => s.comprehension).map(s => `<details><summary>${escape(s.id)}: ${s.comprehension.correct}/${s.comprehension.total} correct</summary>${s.comprehension.items.map(item => `<p><strong>${escape(item.prompt)}</strong><br>Predicted: ${escape(item.options.find(o => o.id === item.selected)?.text ?? "Cannot determine from the interface")}<br>Actual: ${escape(item.options.find(o => o.id === item.expected)?.text ?? item.expected)}<br><small>Reported visible evidence: ${escape(item.evidence)}</small></p>`).join("")}</details>`).join("")}` : "";
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UI experiment evidence</title><style>body{font:16px/1.6 system-ui,sans-serif;color:#202420;background:#fbfcfa;margin:0}main{max-width:1150px;margin:48px auto;padding:0 24px}h1{font-size:32px;letter-spacing:-1px;margin-bottom:8px}h2{font-size:21px;margin-top:40px}p{max-width:85ch}a{color:#215b43}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:11px 12px;text-align:left;border-bottom:1px solid #d8dfd8}thead th{border-bottom:2px solid #727e72}tbody th{font-weight:500}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef1ed;padding:16px}details{margin:18px 0}summary{cursor:pointer}small{color:#566056}.table-wrap{overflow:auto}</style><main><h1>UI experiment evidence</h1><p>${escape(state.status)}. ${state.calls} inference calls; limit: ${state.config.budget.maxCalls ?? "none (authorized)"}. ${state.accepted.length} accepted operations.</p><p>Recorded tokens: ${tokenUsage.input} input, ${tokenUsage.output} output. Monetary cost is unknown. These are synthetic sessions, not human participants.</p>${state.error ? `<pre>${escape(state.error)}</pre>` : ""}${rounds}<h2>Element contribution</h2><p>Exposure means viewport intersection. It does not prove reading. An unused element is a candidate for investigation, not automatic removal.</p><div class="table-wrap"><table><thead><tr><th>Region</th><th>Exposed sessions</th><th>Interacted sessions</th><th>Clipped sessions</th><th>Intended purpose</th></tr></thead><tbody>${rows}</tbody></table></div><h2>Session evidence</h2><div class="table-wrap"><table><thead><tr><th>Session</th><th>Execution</th><th>Outcome</th><th>Actions</th><th>Screenshots</th></tr></thead><tbody>${sessions}</tbody></table></div><h2>Limits</h2><ul>${state.limitations.map(l => `<li>${escape(l)}</li>`).join("")}</ul><p><a href="result.json">Complete machine-readable evidence</a></p></main></html>`;
  await writeFile(path.join(directory, "report.html"), html.replace("<h2>Element contribution</h2>", `${comprehension}<h2>Element contribution</h2>`));
}

/* Report encoding helpers */
function escape(value) { return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
/* End report encoding helpers */
