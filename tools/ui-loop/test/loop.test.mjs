import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runLoop } from "../src/loop.mjs";

const example = JSON.parse(await readFile(new URL("./fixtures/engine-config.json", import.meta.url)));

/** Exercise promotion and rollback as state transitions; these synthetic fixtures are not UX evidence. */
async function exercise({ confirmationRegression = false, rounds = 1, designRejectOnce = false, unrelatedHoldout = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ui-loop-unit-"));
  const config = structuredClone(example);
  config.budget.maxRounds = rounds;
  if (unrelatedHoldout) {
    config.regions.find(r => r.id === "hours-label").paths = ["/"];
    config.tasks.find(t => t.holdout).start = "/unrelated";
  }
  const prompts = [], jobs = [];
  let review = 0, designReviews = 0;
  const providerFactory = ({ budget }) => ({ infer: async ({ prompt, role }) => {
    budget.reserve(); prompts.push(prompt);
    if (role === "design-review") {
      designReviews++;
      if (designRejectOnce && designReviews === 1) return { approve: false, reason: "Use Time review to make the review action explicit." };
      return { approve: true, reason: "Fixture admission check" };
    }
    review++;
    const roundNumber = Number(prompt.match(/r(\d+)-discovery-/)?.[1] ?? review);
    return {
      hypothesis: "Use an explicit time review label", expectedBenefit: "Fewer navigation actions",
      evidenceIds: [`r${roundNumber}-discovery-${config.tasks[0].id}`],
      operations: roundNumber > 1 ? [] : [{ region: "hours-label", kind: "text", property: "", value: designRejectOnce && review === 1 ? "Time view" : "Time review" }],
    };
  } });
  const sessionRunner = async ({ id, task, operations }) => {
    jobs.push({ id, task: task.id, operations: structuredClone(operations) });
    const candidate = operations.length > 0;
    return { id, taskId: task.id, holdout: Boolean(task.holdout), status: "completed", success: !(confirmationRegression && task.holdout && candidate), actions: candidate ? 1 : 3, steps: [], checks: [] };
  };
  try {
    const state = await runLoop(config, directory, { providerFactory, sessionRunner, browserFactory: async () => ({ close: async () => {} }), log: () => {} });
    return { state, jobs, prompts };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("confirmation regression rolls back a screening winner", async () => {
  const { state } = await exercise({ confirmationRegression: true });
  assert.equal(state.rounds[0].screenDecision.promote, true);
  assert.equal(state.rounds[0].confirmDecision.promote, false);
  assert.equal(state.rounds[0].status, "rejected_confirmation");
  assert.deepEqual(state.accepted, []);
});

test("withheld tasks are absent from reviewer prompts and included in confirmation", async () => {
  const { state, jobs, prompts } = await exercise();
  const withheld = state.config.tasks.find(t => t.holdout);
  assert.ok(prompts.every(p => !p.includes(withheld.goal) && !p.includes(withheld.id)));
  assert.equal(jobs.filter(j => j.id.includes("discovery") && j.task === withheld.id).length, 0);
  assert.equal(jobs.filter(j => j.id.includes("confirm") && j.task === withheld.id).length, 4);
  assert.equal(state.accepted.length, 1);
});

test("the next iteration evaluates the confirmed incumbent, not the original baseline", async () => {
  const { state, jobs } = await exercise({ rounds: 2 });
  const next = jobs.filter(j => j.id.startsWith("r2-discovery"));
  assert.equal(next.length, 2);
  assert.ok(next.every(j => j.operations[0]?.value === "Time review"));
  assert.equal(state.rounds[1].status, "no_supported_proposal");
});

test("design feedback repairs the executable proposal before any comparison", async () => {
  const { state, prompts, jobs } = await exercise({ designRejectOnce: true });
  assert.equal(state.rounds[0].refinementAttempts.length, 2);
  assert.equal(state.rounds[0].refinementAttempts[0].proposal.operations[0].value, "Time view");
  assert.equal(state.accepted[0].value, "Time review");
  assert.ok(prompts.some(p => p.includes("Feedback: Use Time review")));
  assert.ok(jobs.filter(j => j.id.includes("screen") && j.id.endsWith("candidate")).every(j => j.operations[0].value === "Time review"));
});

test("an unrelated-page holdout cannot confirm a route-scoped edit", async () => {
  const { state, jobs } = await exercise({ unrelatedHoldout: true });
  assert.equal(state.rounds[0].status, "rejected_missing_transfer_task");
  assert.deepEqual(state.accepted, []);
  assert.equal(jobs.filter(j => j.id.includes("screen")).length, 0);
});
