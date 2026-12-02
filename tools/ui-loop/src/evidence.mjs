/** Compare matched task/viewport pairs without allowing a fast failure to look efficient. */
export function comparePairs(pairs, gate, objective = { kind: "task_efficiency" }) {
  const invalid = pairs.filter(p => p.control.status !== "completed" || p.candidate.status !== "completed");
  if (invalid.length) return { promote: false, reason: "infrastructure_error", invalidPairs: invalid.length };
  if (!pairs.length) return { promote: false, reason: "no_pairs" };
  if (objective.kind === "comprehension" && gate.primaryQuestionIds?.length) return compareComprehension(pairs, gate, objective);
  let wins = 0, losses = 0, controlActions = 0, candidateActions = 0, qualityWins = 0, comprehensionGain = 0;
  const perTask = {};
  for (const { control: a, candidate: b } of pairs) {
    const task = perTask[a.taskId] ??= { controlSuccesses: 0, candidateSuccesses: 0, pairs: 0 };
    task.pairs++;
    task.controlSuccesses += Number(a.success);
    task.candidateSuccesses += Number(b.success);
    if (a.success && !b.success) losses++;
    else if (!a.success && b.success) wins++;
    else if (a.success && b.success) {
      controlActions += a.actions;
      candidateActions += b.actions;
      if (b.actions < a.actions) wins++;
      if (b.actions > a.actions) losses++;
    }
    if (objective.kind === "legibility") {
      const clipped = s => s.steps?.[0]?.regions?.find(r => r.id === objective.region)?.clippedLabels ?? null;
      const before = clipped(a), after = clipped(b);
      if (before !== null && after !== null && before > after) qualityWins++;
      if (before !== null && after !== null && after > before) losses++;
    }
    if (objective.kind === "comprehension" && a.comprehension && b.comprehension) {
      const delta = b.comprehension.correct - a.comprehension.correct;
      comprehensionGain += delta;
      if (delta > 0) qualityWins++;
      if (delta < 0) losses++;
      if (a.comprehension.items?.some(item => item.correct && !b.comprehension.items?.find(other => other.id === item.id)?.correct)) losses++;
    }
  }
  const successGain = Object.values(perTask).reduce((sum, t) => sum + t.candidateSuccesses - t.controlSuccesses, 0);
  const actionReduction = controlActions ? (controlActions - candidateActions) / controlActions : 0;
  const taskRegression = Object.values(perTask).some(t => t.candidateSuccesses < t.controlSuccesses);
  const improved = objective.kind === "comprehension" ? qualityWins >= gate.minWins && comprehensionGain > 0
    : objective.kind === "legibility"
    ? qualityWins >= gate.minWins && pairs.every(p => p.control.success && p.candidate.success)
    : wins >= gate.minWins && (successGain > 0 || actionReduction >= gate.minActionReduction);
  const promote = !taskRegression && losses === 0 && improved;
  return { promote, reason: promote ? "objective_improvement" : taskRegression || losses ? "regression" : "insufficient_evidence", objective, wins, qualityWins, losses, successGain, comprehensionGain, actionReduction, pairs: pairs.length, perTask };
}

/** A fixed confirmation batch tests a preregistered concept; unrelated correct guesses cannot win it. */
function compareComprehension(pairs, gate, objective) {
  const primary = new Set(gate.primaryQuestionIds);
  let wins = 0, losses = 0, effect = 0, evaluated = 0, transferEffect = 0, transferPairs = 0;
  const guardrails = new Map();
  for (const { control: a, candidate: b } of pairs) {
    if (!a.comprehension || !b.comprehension) {
      if (a.success && !b.success) return { promote: false, reason: "behavior_regression", objective };
      continue;
    }
    const before = a.comprehension.items.filter(i => primary.has(i.id));
    const after = b.comprehension.items.filter(i => primary.has(i.id));
    if (before.length && before.length === after.length) {
      const delta = (after.filter(i => i.correct).length - before.filter(i => i.correct).length) / before.length;
      effect += delta; evaluated++;
      if (delta > 0) wins++;
      if (delta < 0) losses++;
      if (a.holdout) { transferEffect += delta; transferPairs++; }
    }
    for (const item of a.comprehension.items.filter(i => !primary.has(i.id))) {
      const other = b.comprehension.items.find(i => i.id === item.id);
      if (!other) continue;
      const counts = guardrails.get(item.id) ?? { wins: 0, losses: 0 };
      if (!item.correct && other.correct) counts.wins++;
      if (item.correct && !other.correct) counts.losses++;
      guardrails.set(item.id, counts);
    }
  }
  const primaryEffect = evaluated ? effect / evaluated : 0;
  const pValue = pairedSignProbability(wins, losses);
  const guardrailAlpha = (gate.confirmationAlpha ?? 0.05) / Math.max(1, guardrails.size);
  const regressions = [...guardrails.entries()].filter(([, c]) => c.losses > c.wins && pairedSignProbability(c.losses, c.wins) <= guardrailAlpha).map(([id]) => id);
  const screening = gate.phase === "screen";
  const supported = wins >= gate.minWins && primaryEffect >= (gate.minComprehensionEffect ?? 0.15)
    && (screening || (pValue <= (gate.confirmationAlpha ?? 0.05) && transferPairs > 0 && transferEffect > 0));
  const promote = supported && !regressions.length;
  return { promote, reason: promote ? "supported_model_comprehension_gain" : regressions.length ? "supported_guardrail_regression" : "insufficient_evidence", objective, phase: gate.phase, wins, losses, primaryEffect, primaryPairs: evaluated, pValue, transferEffect, transferPairs, guardrailRegressions: regressions, guardrailAlpha, sampleLimit: "Fixed-batch evidence about this model sampler, not human users; no repeated peeking or retrying the same hypothesis to force a win." };
}

/* Statistical helpers */
export function pairedSignProbability(wins, losses) {
  const total = wins + losses;
  if (!total || wins <= losses) return 1;
  let logTerm = -total * Math.LN2, logTail = -Infinity;
  for (let k = 0; k <= total; k++) {
    if (k >= wins) {
      const maximum = Math.max(logTail, logTerm);
      logTail = maximum + Math.log(Math.exp(logTail - maximum) + Math.exp(logTerm - maximum));
    }
    if (k < total) logTerm += Math.log(total - k) - Math.log(k + 1);
  }
  return Math.min(1, Math.exp(logTail));
}
/* End statistical helpers */

/** Preserve exposure and action attribution separately; neither is a claim of reading. */
export function regionLedger(sessions, regions) {
  return regions.map(region => {
    const observed = sessions.map(s => ({
      id: s.id,
      exposures: s.steps.filter(step => step.regions?.some(r => r.id === region.id && r.inViewport)).length,
      interactions: s.steps.filter(step => step.targetRegions?.includes(region.id)).length,
      clipped: s.steps.some(step => step.regions?.some(r => r.id === region.id && r.clippedLabels > 0)),
    }));
    return {
      id: region.id, purpose: region.purpose, protected: Boolean(region.protected),
      exposedSessions: observed.filter(r => r.exposures > 0).length,
      interactedSessions: observed.filter(r => r.interactions > 0).length,
      interactions: observed.reduce((sum, r) => sum + r.interactions, 0),
      clippedSessions: observed.filter(r => r.clipped).length,
      evidenceIds: observed.filter(r => r.exposures || r.interactions).map(r => r.id),
      interpretation: "Exposure is viewport intersection, not reading. No interaction does not establish redundancy.",
    };
  });
}
