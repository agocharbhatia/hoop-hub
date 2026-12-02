import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { comparePairs, regionLedger, pairedSignProbability } from "../src/evidence.mjs";
import { CallBudget, BudgetExceeded } from "../src/provider.mjs";
import { validateConfig, validateProposal } from "../src/contracts.mjs";
import { validateAction, publicQuestions, gradeComprehension } from "../src/browser.mjs";
import { mapLimit, mergeRefinements } from "../src/loop.mjs";

const gate = { minWins: 2, minActionReduction: 0.15 };
const session = (success, actions, taskId = "find-hours") => ({ success, actions, taskId, status: "completed" });
const pair = (a, b) => ({ control: a, candidate: b });
const config = JSON.parse(await readFile(new URL("./fixtures/engine-config.json", import.meta.url)));

test("a faster failed task cannot be promoted", () => {
  const result = comparePairs([pair(session(true, 8), session(false, 1)), pair(session(true, 8), session(false, 1))], gate);
  assert.equal(result.promote, false);
  assert.equal(result.reason, "regression");
});

test("infrastructure failures cannot become UI findings", () => {
  const result = comparePairs([pair({ ...session(false, 1), status: "infrastructure_error" }, session(true, 1))], gate);
  assert.equal(result.reason, "infrastructure_error");
});

test("aggregate gains cannot hide a task regression", () => {
  const pairs = [pair(session(true, 3, "a"), session(false, 1, "a")), ...Array.from({ length: 4 }, () => pair(session(false, 5, "b"), session(true, 2, "b")))];
  assert.equal(comparePairs(pairs, gate).promote, false);
});

test("requires reproducible action improvement with no losses", () => {
  assert.equal(comparePairs([pair(session(true, 4), session(true, 2))], gate).promote, false);
  assert.equal(comparePairs([pair(session(true, 4), session(true, 2)), pair(session(true, 4), session(true, 2))], gate).promote, true);
  assert.equal(comparePairs([pair(session(true, 20), session(true, 19)), pair(session(true, 20), session(true, 19))], gate).promote, false);
});

test("call reservations stay within budget under concurrent workers", async () => {
  const budget = new CallBudget(3);
  const results = await Promise.allSettled(Array.from({ length: 8 }, async () => budget.reserve()));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 3);
  assert.equal(budget.calls, 3);
  assert.throws(() => budget.reserve(), BudgetExceeded);
});

test("requires withheld tasks and independent outcome assertions", () => {
  assert.equal(validateConfig(structuredClone(config)).version, 1);
  const withoutHoldout = structuredClone(config);
  withoutHoldout.tasks.forEach(t => t.holdout = false);
  assert.throws(() => validateConfig(withoutHoldout), /withheld/);
  const withoutOracle = structuredClone(config);
  withoutOracle.tasks[0].assertions = [];
  assert.throws(() => validateConfig(withoutOracle), /independent assertions/);
});

test("rejects forged evidence, protected edits, and CSS injection", () => {
  const evidence = new Set(["observed-session"]);
  const proposal = { hypothesis: "Clearer navigation", expectedBenefit: "Fewer detours", evidenceIds: ["observed-session"], operations: [{ region: "hours-label", kind: "text", property: "", value: "Time review" }] };
  assert.equal(validateProposal(proposal, config, evidence), proposal);
  assert.throws(() => validateProposal({ ...proposal, evidenceIds: ["invented-session"] }, config, evidence), /real discovery/);
  assert.throws(() => validateProposal({ ...proposal, operations: [{ region: "navigation", kind: "hide", property: "", value: "" }] }, config, evidence), /permissions/);
  assert.throws(() => validateProposal({ ...proposal, operations: [{ region: "course-subtitle", kind: "style", property: "color", value: "red;}body{display:none" }] }, config, evidence), /unsafe/);
});

test("exposure never becomes a reading or removal claim", () => {
  const ledger = regionLedger([{ id: "s1", steps: [{ regions: [{ id: "caption", inViewport: true }], targetRegions: [] }] }], [{ id: "caption", purpose: "orientation" }]);
  assert.equal(ledger[0].exposedSessions, 1);
  assert.equal(ledger[0].interactedSessions, 0);
  assert.match(ledger[0].interpretation, /does not establish redundancy/);
});

test("bounds concurrent browser jobs and drains started work after errors", async () => {
  let active = 0, peak = 0, finished = 0;
  await assert.rejects(mapLimit([0, 1, 2, 3, 4], 2, async item => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--; finished++;
    if (item === 1) throw new Error("invalid session");
    return item;
  }), /invalid session/);
  assert.equal(active, 0);
  assert.ok(peak <= 2);
  assert.ok(finished >= 2 && finished < 5);
});

test("rejects browser operations outside the observation surface", () => {
  assert.throws(() => validateAction({ action: "click", x: 1300, y: 10 }, { width: 1280, height: 900 }), /outside screenshot/);
  assert.throws(() => validateAction({ action: "press", key: "Control+L" }, { width: 1280, height: 900 }), /Unsupported/);
  assert.throws(() => validateAction({ action: "scroll", x: 0, y: Infinity }, { width: 1280, height: 900 }), /Invalid/);
});

test("legibility requires measured clipping improvement and successful task guardrails", () => {
  const observed = (success, clippedLabels) => ({ ...session(success, 2), steps: [{ regions: [{ id: "label", clippedLabels }] }] });
  const objective = { kind: "legibility", region: "label" };
  const pairs = Array.from({ length: 2 }, () => pair(observed(true, 1), observed(true, 0)));
  assert.equal(comparePairs(pairs, gate, objective).promote, true);
  assert.equal(comparePairs(pairs.map(p => ({ ...p, candidate: observed(false, 0) })), gate, objective).promote, false);
  assert.equal(comparePairs(pairs.map(p => ({ ...p, candidate: observed(true, 1) })), gate, objective).promote, false);
});

test("a label revision supersedes its old overlay instead of becoming an impossible compound patch", () => {
  const original = [{ region: "label", kind: "text", property: "", value: "First" }];
  const revised = mergeRefinements(original, [{ region: "label", kind: "text", property: "", value: "Second" }]);
  assert.equal(revised.length, 1);
  assert.equal(revised[0].value, "Second");
  assert.equal(original[0].value, "First");
});

test("comprehension prompts contain choices but never the expected answer or source contract", () => {
  const questions = [{ id: "effect", prompt: "What happens?", options: [{ id: "one", text: "Open a preview" }, { id: "two", text: "Commit now" }], expected: "one", sourceEvidence: "PRIVATE SOURCE CONTRACT" }];
  const first = publicQuestions(questions, "matched-pair");
  assert.deepEqual(first, publicQuestions(questions, "matched-pair"));
  assert.equal(first[0].expected, undefined);
  assert.equal(first[0].sourceEvidence, undefined);
  assert.ok(!JSON.stringify(first).includes("PRIVATE SOURCE CONTRACT"));
  assert.deepEqual(questions[0].options.map(o => o.id), ["one", "two"]);
});

test("comprehension scores use fixed contracts and preserve unknown answers as failures", () => {
  const questions = [{ id: "effect", prompt: "What happens?", options: [{ id: "one", text: "Open a preview" }, { id: "two", text: "Commit now" }], expected: "one", sourceEvidence: "Actual handler opens preview" }];
  assert.equal(gradeComprehension(questions, { answers: [{ id: "effect", choice: "one", evidence: "Preview" }] }).correct, 1);
  assert.equal(gradeComprehension(questions, { answers: [{ id: "effect", choice: "unknown", evidence: "Unclear" }] }).correct, 0);
  assert.throws(() => gradeComprehension(questions, { answers: [{ id: "invented", choice: "one" }] }), /contract/);
});

test("comprehension gains cannot hide losing understanding of a previously clear control", () => {
  const observed = correct => ({ ...session(false, 0), comprehension: { correct: correct.filter(Boolean).length, total: correct.length, items: correct.map((value, id) => ({ id: String(id), correct: value })) } });
  const objective = { kind: "comprehension", region: "intro" };
  const improved = Array.from({ length: 2 }, () => pair(observed([true, false, false]), observed([true, true, false])));
  assert.equal(comparePairs(improved, gate, objective).promote, true);
  const traded = Array.from({ length: 2 }, () => pair(observed([true, false, false]), observed([false, true, true])));
  assert.equal(comparePairs(traded, gate, objective).promote, false);
});

test("paired sign probabilities stay correct for small and large batches", () => {
  assert.ok(Math.abs(pairedSignProbability(5, 0) - 0.03125) < 1e-12);
  assert.ok(Math.abs(pairedSignProbability(3, 0) - 0.125) < 1e-12);
  assert.equal(pairedSignProbability(4, 4), 1);
  const large = pairedSignProbability(700, 300);
  assert.ok(Number.isFinite(large) && large >= 0 && large < 0.001);
});

test("fixed-batch confirmation requires both primary improvement and unseen transfer", () => {
  const observed = (primary, secondary, holdout) => ({ ...session(false, 0), holdout, comprehension: { correct: Number(primary) + Number(secondary), total: 2, items: [{ id: "primary", correct: primary }, { id: "secondary", correct: secondary }] } });
  const objective = { kind: "comprehension", region: "help" };
  const rule = { ...gate, phase: "confirm", primaryQuestionIds: ["primary"], confirmationAlpha: 0.05, minComprehensionEffect: 0.15 };
  const pairs = Array.from({ length: 8 }, (_, index) => pair(observed(false, true, index >= 4), observed(true, true, index >= 4)));
  const decision = comparePairs(pairs, rule, objective);
  assert.equal(decision.promote, true);
  assert.equal(decision.transferPairs, 4);
  assert.ok(decision.pValue < 0.01);
  assert.equal(comparePairs(pairs.map(p => ({ control: { ...p.control, holdout: false }, candidate: p.candidate })), rule, objective).promote, false);
  const harmed = pairs.map(p => ({ control: p.control, candidate: observed(true, false, p.candidate.holdout) }));
  assert.equal(comparePairs(harmed, rule, objective).promote, false);
});

test("unrelated comprehension gains cannot improve the preregistered control meaning", () => {
  const observed = secondary => ({ ...session(false, 0), holdout: true, comprehension: { correct: Number(secondary), total: 2, items: [{ id: "primary", correct: false }, { id: "secondary", correct: secondary }] } });
  const pairs = Array.from({ length: 8 }, () => pair(observed(false), observed(true)));
  assert.equal(comparePairs(pairs, { ...gate, phase: "confirm", primaryQuestionIds: ["primary"] }, { kind: "comprehension", region: "help" }).promote, false);
});
