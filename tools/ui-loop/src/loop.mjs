import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { runSession } from "./browser.mjs";
import { comparePairs, regionLedger } from "./evidence.mjs";
import { PROPOSAL_SCHEMA, DESIGN_REVIEW_SCHEMA, validateProposal, normalizeProposalCopy } from "./contracts.mjs";
import { BudgetExceeded, CallBudget, CodexProvider } from "./provider.mjs";
import { HttpVisionProvider } from "./http-provider.mjs";
import { writeReport } from "./report.mjs";

/** Screen one hypothesis at a time; only fresh confirmation can advance the incumbent. */
export async function runLoop(config, directory, { providerFactory, browserFactory, sessionRunner = runSession, log = console.log } = {}) {
  await mkdir(directory, { recursive: true });
  const budget = new CallBudget(config.budget.maxCalls);
  const factory = providerFactory ?? (options => config.provider?.kind === "openai-compatible" ? new HttpVisionProvider({ ...options, provider: config.provider }) : new CodexProvider(options));
  const tester = factory({ model: config.models.tester, budget, directory, timeoutMs: config.budget.timeoutMs });
  const reviewer = factory({ model: config.models.reviewer, budget, directory, timeoutMs: config.budget.reviewerTimeoutMs ?? config.budget.timeoutMs, effort: "low" });
  const state = { version: 1, startedAt: new Date().toISOString(), status: "running", config, accepted: [], rounds: [], sessions: [], calls: 0, usage: [], limitations: ["Synthetic browser experiments do not establish human usability or user preference.", "No monetary cost estimate is available without verified provider pricing.", "Viewport exposure and model observations do not prove reading.", "Confirmed refinements are browser overlays; source integration requires review."] };
  await writeFile(path.join(directory, "config.json"), JSON.stringify(config, null, 2));
  const browser = browserFactory ? await browserFactory() : await chromium.launch({ headless: true, ...(config.browserChannel ? { channel: config.browserChannel } : {}) });
  const checkpoint = async () => {
    state.calls = budget.calls; state.usage = budget.usage;
    await writeFile(path.join(directory, "result.json"), JSON.stringify(state, null, 2));
    await writeReport(state, directory);
  };
  try {
    for (let roundIndex = 0; roundIndex < config.budget.maxRounds; roundIndex++) {
      if (budget.calls >= budget.limit) { state.status = "budget_exhausted"; break; }
      const round = { index: roundIndex + 1, status: "discovery" };
      state.rounds.push(round);
      log(`Round ${round.index}: evaluate incumbent (${state.accepted.length} accepted operations)`);
      const discoveryTasks = config.tasks.filter(t => !t.holdout);
      const discovery = await mapLimit(discoveryTasks, config.budget.concurrency, async task => {
        const id = `r${round.index}-discovery-${task.id}`;
        return sessionRunner({ browser, config, task, operations: state.accepted, provider: tester, id, directory: path.join(directory, "sessions", id) });
      });
      state.sessions.push(...discovery);
      await checkpoint();
      if (discovery.some(s => s.status !== "completed")) { state.status = discovery.some(s => s.status === "budget_exhausted") ? "budget_exhausted" : "infrastructure_error"; round.status = state.status; break; }
      const ledger = regionLedger(discovery, config.regions);
      const reviewRegions = config.regions.map(({ source, primaryQuestionIds, ...region }) => region);
      const evidence = discovery.map(s => ({ id: s.id, taskId: s.taskId, success: s.success, actions: s.actions, comprehension: s.comprehension, unclearControls: s.unclearControls, steps: s.steps.map(step => ({ index: step.index, action: step.action, targetRegions: step.targetRegions, error: step.error ?? null })) }));
      const prompt = [
        "Review this product interface and the observed discovery sessions. Propose ONE focused, reversible UI refinement supported by actual evidence. Return no operations if there is no actionable evidence. Never invent observed confusion or cite nonexistent sessions.",
        "Preserve the product's visual identity, capabilities, accessibility, and native navigation expectations. Prefer clearer labels, removal of genuinely redundant material, or improved hierarchy. No interaction with a region is not evidence it is unnecessary. Testers are models, not representative humans. Do not redesign the whole page or add decorative UI. Every operation must be allowed by its region. Text operations must target a leaf element. No arbitrary JavaScript or source changes are possible.",
        "Predeclare the objective: task_efficiency means independently improved completion or fewer actions. legibility means removing measured text truncation from ONE editable label while preserving all tested task outcomes and action counts. A legibility proposal must cite a region with clippedSessions > 0; it may only change that region's text or permitted white-space/line-height wrapping. Prefer preserving both concepts in an existing navigation name. Never claim a usability gain from a subjective rating. Do not propose the same operation again after it has been rejected.",
        "For first-use comprehension sessions, the comprehension objective means improving correctly predicted control effects or information meanings against fixed source-grounded questions. Focus on the app's mental model, unclear labels, and distinction between viewing, previewing, and committing changes. Do not add a new card or tutorial for every control. Replace vague existing copy before adding copy. A model's confident answer can still be wrong; inspect the recorded expected answers and actual predictions.",
        "Prioritize misunderstood displayed information or uncertainty about a state-changing decision before a merely exploratory tab. Prefer one clear existing label or sentence that explains the work area, not implementation terms or extra UI. Preserve source-grounded behavior and facts.",
        `Product brief: ${config.brief}`,
        `Regions and permissions: ${JSON.stringify(reviewRegions)}`,
        `Observed usage: ${JSON.stringify(ledger)}`,
        `Observed sessions: ${JSON.stringify(evidence)}`,
        `Previous feedback to incorporate: ${JSON.stringify(state.rounds.slice(0, -1).map(r => ({ hypothesis: r.proposal?.hypothesis, operations: r.proposal?.operations, decision: r.status, designFeedback: r.designReview?.reason, validationError: r.validationError, comparisonReason: (r.confirmDecision ?? r.screenDecision)?.reason })))}`,
        "Only the discovery goals are available to you. Withheld confirmation tasks must remain unknown.",
      ].join("\n");
      const images = discovery.map(s => path.join(directory, "sessions", s.id, "final.png")).slice(0, 2);
      const proposed = normalizeProposalCopy(await reviewer.infer({ prompt, images, schema: PROPOSAL_SCHEMA, role: "reviewer" }));
      try { round.proposal = validateProposal(proposed, config, new Set(discovery.map(s => s.id))); }
      catch (error) {
        round.proposal = proposed; round.status = "rejected_invalid_proposal"; round.validationError = error.message;
        log(`Rejected invalid proposal: ${error.message}`); await checkpoint(); continue;
      }
      if (!round.proposal.operations.length) { round.status = "no_supported_proposal"; state.status = "no_supported_proposal"; break; }
      const fingerprint = value => JSON.stringify(value.map(op => [op.region, op.kind, op.property ?? "", op.value]).sort());
      if (state.rounds.slice(0, -1).some(r => r.proposal && fingerprint(r.proposal.operations) === fingerprint(round.proposal.operations))) {
        round.status = "duplicate_proposal"; state.status = "no_supported_proposal"; break;
      }
      let admitted = false;
      round.refinementAttempts = [];
      for (let repair = 0; repair <= 1; repair++) {
        if (repair) {
          const revised = normalizeProposalCopy(await reviewer.infer({
            role: "reviewer", images, schema: PROPOSAL_SCHEMA,
            prompt: `${prompt}\nThe first executable proposal failed design admission. Refine it using this concrete feedback; preserve its source-grounded intent. You have one repair attempt.\nRejected proposal: ${JSON.stringify(round.proposal)}\nFeedback: ${round.designReview.reason}`,
          }));
          try { round.proposal = validateProposal(revised, config, new Set(discovery.map(s => s.id))); }
          catch (error) { round.validationError = error.message; break; }
          if (!round.proposal.operations.length) break;
        }
        round.designReview = await reviewer.infer({
          role: "design-review", schema: DESIGN_REVIEW_SCHEMA,
          prompt: [
            "Independently review the ACTUAL executable UI operations below, not just the proposer's explanation. Reject filler words, unnatural copy, a mismatch between the explanation and actual change, loss of the original destination's meaning, destructive hiding, or conflict with the product brief. This is an admission check before testing, not evidence of user improvement. Approve restrained changes preserving product meaning; do not demand novelty for a task-focused workspace. Use no tools.",
            `Product: ${config.brief}`, `Original regions: ${JSON.stringify(reviewRegions)}`, `Actual proposal: ${JSON.stringify(round.proposal)}`,
            `Verified discovery facts: ${JSON.stringify(discovery.flatMap(s => s.comprehension?.items?.map(i => ({ fact: i.options.find(o => o.id === i.expected)?.text, sourceEvidence: i.sourceEvidence })) ?? []))}`,
          ].join("\n"),
        });
        round.refinementAttempts.push({ proposal: round.proposal, designReview: round.designReview });
        if (round.designReview.approve === true) { admitted = true; break; }
        log(`Refinement needed before browser experiments: ${round.designReview.reason}`);
      }
      if (!admitted) { round.status = "rejected_design"; await checkpoint(); continue; }
      if (state.rounds.slice(0, -1).some(r => r.proposal && fingerprint(r.proposal.operations) === fingerprint(round.proposal.operations))) { round.status = "duplicate_proposal"; state.status = "no_supported_proposal"; break; }
      log(`Round ${round.index}: ${round.proposal.hypothesis}`);
      const candidate = mergeRefinements(state.accepted, round.proposal.operations);
      if (fingerprint(candidate) === fingerprint(state.accepted)) { round.status = "no_effect_proposal"; state.status = "no_supported_proposal"; break; }
      const targetRegion = config.regions.find(r => r.id === round.proposal.operations[0].region);
      const affected = task => !targetRegion.paths || targetRegion.paths.includes(new URL(task.start, config.origin).pathname);
      const affectedDiscovery = discoveryTasks.filter(affected);
      const affectedConfirmation = config.tasks.filter(affected);
      round.affectedTaskIds = affectedDiscovery.map(t => t.id);
      round.transferTaskIds = affectedConfirmation.filter(t => t.holdout).map(t => t.id);
      if (!affectedConfirmation.some(task => task.holdout)) {
        round.status = "rejected_missing_transfer_task";
        round.validationError = "The edited surface requires a withheld transfer task; unrelated-page holdouts are insufficient.";
        await checkpoint(); continue;
      }
      round.status = "screening";
      round.screen = await compareBatch({ config, browser, provider: tester, directory, round: round.index, phase: "screen", tasks: affectedDiscovery, repeats: config.budget.screenRepeats, control: state.accepted, candidate, sessions: state.sessions, log, sessionRunner });
      round.screenDecision = comparePairs(round.screen, { ...config.gate, phase: "screen", primaryQuestionIds: targetRegion.primaryQuestionIds }, round.proposal.objective);
      await checkpoint();
      if (!round.screenDecision.promote) { round.status = "rejected_screen"; log(`Rejected: ${round.screenDecision.reason}`); continue; }
      round.status = "confirming";
      log(`Round ${round.index}: fresh confirmation including withheld tasks`);
      round.confirm = await compareBatch({ config, browser, provider: tester, directory, round: round.index, phase: "confirm", tasks: affectedConfirmation, repeats: config.budget.confirmRepeats, control: state.accepted, candidate, sessions: state.sessions, log, sessionRunner });
      round.confirmDecision = comparePairs(round.confirm, { ...config.gate, phase: "confirm", primaryQuestionIds: targetRegion.primaryQuestionIds }, round.proposal.objective);
      if (round.confirmDecision.promote) {
        state.accepted = candidate;
        round.status = "accepted";
        log(`Accepted after confirmation: ${round.proposal.hypothesis}`);
      } else { round.status = "rejected_confirmation"; log(`Rolled back: ${round.confirmDecision.reason}`); }
      await checkpoint();
    }
    if (state.status === "running") state.status = "round_limit";
  } catch (error) {
    state.status = error instanceof BudgetExceeded ? "budget_exhausted" : "infrastructure_error";
    state.error = error.message;
  } finally {
    await browser.close();
    state.finishedAt = new Date().toISOString();
    await writeFile(path.join(directory, "accepted-refinements.json"), JSON.stringify({ regions: config.regions, operations: state.accepted }, null, 2));
    await checkpoint();
  }
  return state;
}

/** Run balanced conditions with fresh contexts; never reuse discovery trajectories as controls. */
async function compareBatch({ config, browser, provider, directory, round, phase, tasks, repeats, control, candidate, sessions, log, sessionRunner }) {
  const jobs = tasks.flatMap(task => Array.from({ length: repeats }, (_, repeat) => ({ task, repeat })));
  return mapLimit(jobs, config.budget.concurrency, async ({ task, repeat }) => {
    const pair = {};
    // Alternating order avoids always evaluating the candidate later in the server's lifetime.
    for (const condition of (repeat + tasks.indexOf(task) + round) % 2 ? ["candidate", "control"] : ["control", "candidate"]) {
      const id = `r${round}-${phase}-${task.id}-${repeat}-${condition}`;
      pair[condition] = await sessionRunner({ browser, config, task, operations: condition === "control" ? control : candidate, provider, id, directory: path.join(directory, "sessions", id) });
      sessions.push(pair[condition]);
      log(`${phase} ${task.id} ${condition}: ${pair[condition].status}, success=${pair[condition].success}, actions=${pair[condition].actions}`);
      if (pair[condition].status === "budget_exhausted") throw new BudgetExceeded("Budget exhausted during comparison; no promotion");
      if (pair[condition].status === "infrastructure_error") throw new Error(`Experiment infrastructure failed in ${id}; no UI verdict: ${pair[condition].error}`);
    }
    return pair;
  });
}

/* Scheduling helpers */
/** Keep one current value for each refinement so later rounds can revise an accepted label. */
export function mergeRefinements(incumbent, proposal) {
  const values = new Map(incumbent.map(op => [`${op.region}:${op.kind}:${op.property ?? ""}`, op]));
  for (const op of proposal) values.set(`${op.region}:${op.kind}:${op.property ?? ""}`, op);
  return [...values.values()];
}
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0, failure;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure) {
      const index = cursor++;
      if (index >= items.length) return;
      try { results[index] = await fn(items[index], index); } catch (error) { failure = error; }
    }
  }));
  if (failure) throw failure;
  return results;
}
/* End scheduling helpers */
