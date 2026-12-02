export const ACTION_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["click", "type", "fill", "press", "scroll", "done"] },
    x: { type: "number" }, y: { type: "number" },
    text: { type: "string" }, key: { type: "string" },
    answer: { type: "string" },
    observation: { type: "string" },
  },
  required: ["action", "x", "y", "text", "key", "answer", "observation"],
};

export const COMPREHENSION_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    answers: { type: "array", items: {
      type: "object", additionalProperties: false,
      properties: { id: { type: "string" }, choice: { type: "string" }, evidence: { type: "string" } },
      required: ["id", "choice", "evidence"],
    } },
    unclearControls: { type: "array", items: { type: "string" } },
  }, required: ["answers", "unclearControls"],
};

export const PROPOSAL_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    hypothesis: { type: "string" },
    expectedBenefit: { type: "string" },
    objective: {
      type: "object", additionalProperties: false,
      properties: { kind: { type: "string", enum: ["task_efficiency", "legibility", "comprehension"] }, region: { type: "string" } },
      required: ["kind", "region"],
    },
    evidenceIds: { type: "array", items: { type: "string" } },
    operations: {
      type: "array", items: {
        type: "object", additionalProperties: false,
        properties: {
          region: { type: "string" },
          kind: { type: "string", enum: ["hide", "text", "style"] },
          value: { type: "string" }, property: { type: "string" },
        }, required: ["region", "kind", "value", "property"],
      },
    },
  }, required: ["hypothesis", "expectedBenefit", "objective", "evidenceIds", "operations"],
};

export const STYLE_PROPERTIES = new Set([
  "font-size", "font-weight", "line-height", "letter-spacing", "color",
  "background-color", "padding", "padding-top", "padding-bottom",
  "margin", "margin-top", "margin-bottom", "gap", "border-radius", "box-shadow", "white-space",
]);

export const DESIGN_REVIEW_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: { approve: { type: "boolean" }, reason: { type: "string" } },
  required: ["approve", "reason"],
};

/** Fail before inference when the experiment could not produce an interpretable result. */
export function validateConfig(c) {
  requireThat(c?.version === 1, "config.version must be 1");
  const origin = new URL(c.origin);
  requireThat(["http:", "https:"].includes(origin.protocol), "origin must be HTTP(S)");
  requireThat(origin.origin === c.origin, "origin must have no path or trailing slash");
  requireThat(c.budget?.maxCalls === null || (Number.isSafeInteger(c.budget?.maxCalls) && c.budget.maxCalls > 0), "budget.maxCalls must be a positive integer or null for explicitly uncapped runs");
  for (const key of ["maxRounds", "maxSteps", "screenRepeats", "confirmRepeats", "concurrency", "timeoutMs"]) {
    requireThat(Number.isSafeInteger(c.budget?.[key]) && c.budget[key] > 0, `budget.${key} must be a positive integer`);
  }
  requireThat(c.budget.concurrency <= 8, "concurrency must be at most 8");
  requireThat(c.budget.maxSteps <= 30, "maxSteps must be at most 30");
  requireThat(c.models?.tester && c.models?.reviewer, "explicit tester and reviewer models required");
  if (c.provider) {
    requireThat(["codex", "openai-compatible"].includes(c.provider.kind), "unsupported provider kind");
    if (c.provider.kind === "openai-compatible") {
      const endpoint = new URL(c.provider.baseUrl);
      requireThat(endpoint.protocol === "https:" || (endpoint.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)), "direct inference must use HTTPS or loopback HTTP");
      requireThat(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash, "endpoint must not contain embedded credentials, query or fragment");
      requireThat(/^[A-Z][A-Z0-9_]+$/.test(c.provider.apiKeyEnv), "apiKeyEnv must name an environment variable");
    }
  }
  requireThat(Array.isArray(c.tasks) && c.tasks.length >= 2, "at least two tasks required");
  requireThat(c.tasks.some(t => !t.holdout) && c.tasks.some(t => t.holdout), "need both discovery and withheld confirmation tasks");
  requireThat(new Set(c.tasks.map(t => t.id)).size === c.tasks.length, "duplicate task IDs");
  for (const task of c.tasks) {
    requireThat(/^[a-z0-9-]+$/.test(task.id), "task IDs must be lowercase letters, digits and hyphens");
    requireThat(typeof task.goal === "string" && task.goal.length > 5, `${task.id}: goal required`);
    requireThat(new URL(task.start, c.origin).origin === c.origin, `${task.id}: start must stay on origin`);
    if (task.mode === "comprehension") {
      requireThat(task.questions?.length > 0, `${task.id}: comprehension questions required`);
      requireThat(new Set(task.questions.map(q => q.id)).size === task.questions.length, "duplicate comprehension question IDs");
      for (const q of task.questions) {
        requireThat(q.options?.length >= 2 && q.options.some(o => o.id === q.expected), "question needs explicit options and independent expected answer");
        requireThat(typeof q.sourceEvidence === "string" && q.sourceEvidence.length > 10, "ground each expected answer in actual application behavior");
      }
    } else requireThat(Array.isArray(task.assertions) && task.assertions.length > 0, `${task.id}: independent assertions required`);
    for (const a of task.assertions ?? []) {
      requireThat(["url", "visible", "text", "answer"].includes(a.kind), `${task.id}: unsupported assertion`);
      if (a.kind !== "answer" && a.kind !== "url") requireThat(typeof a.selector === "string", "assertion selector required");
      if (a.kind !== "visible") requireThat(typeof a.pattern === "string" && a.pattern.length > 0, "assertion pattern required");
      if (a.pattern) new RegExp(a.pattern, "i");
    }
    for (const condition of task.preconditions ?? []) {
      const url = new URL(condition.url);
      requireThat(["http:", "https:"].includes(url.protocol), "preconditions must use HTTP(S)");
      requireThat(Array.isArray(condition.path) && condition.path.every(k => typeof k === "string"), "precondition JSON path required");
      requireThat(Number.isSafeInteger(condition.minItems) && condition.minItems > 0, "precondition minItems must be positive");
    }
  }
  requireThat(Array.isArray(c.regions) && c.regions.length > 0, "regions required");
  requireThat(new Set(c.regions.map(r => r.id)).size === c.regions.length, "duplicate region IDs");
  for (const r of c.regions) {
    requireThat(/^[a-z0-9-]+$/.test(r.id) && typeof r.selector === "string", "region needs stable ID and selector");
    requireThat(Array.isArray(r.allow) && r.allow.every(k => ["hide", "text", "style"].includes(k)), "invalid region refinement permissions");
    requireThat(!r.protected || r.allow.length === 0, "protected regions cannot be edited");
    if (r.allow.includes("text")) requireThat(typeof r.originalText === "string", "text changes require originalText");
  }
  requireThat(c.gate?.minWins >= 1 && c.gate?.minActionReduction > 0 && c.gate.minActionReduction < 1, "explicit conservative promotion gate required");
  return c;
}

/** A proposal is executable only within the predeclared refinement surface. */
export function validateProposal(proposal, config, evidenceIds) {
  requireThat(typeof proposal.hypothesis === "string", "hypothesis required");
  requireThat(Array.isArray(proposal.operations) && proposal.operations.length <= 3, "at most three operations per hypothesis");
  if (!proposal.operations.length) return proposal;
  if (proposal.objective) requireThat(proposal.objective.region === proposal.operations[0].region, "objective must name the region actually changed");
  requireThat(proposal.evidenceIds?.length > 0 && proposal.evidenceIds.every(id => evidenceIds.has(id)), "proposal must cite real discovery sessions");
  requireThat(new Set(proposal.operations.map(op => op.region)).size === 1, "one region per hypothesis keeps comparisons interpretable");
  for (const op of proposal.operations) {
    const region = config.regions.find(r => r.id === op.region);
    requireThat(region && !region.protected && region.allow.includes(op.kind), "operation outside declared refinement permissions");
    requireThat(typeof op.value === "string" && op.value.length <= 500, "operation value too long");
    if (op.kind === "text") requireThat(op.value.trim().length > 0, "replacement text cannot be empty");
    if (op.kind === "style") {
      requireThat(STYLE_PROPERTIES.has(op.property), "style property not permitted");
      requireThat(!/[;{}<>]|url\s*\(|expression\s*\(|!important/i.test(op.value), "unsafe style value");
    }
  }
  if (proposal.objective?.kind === "legibility") {
    requireThat(proposal.operations.every(op => op.region === proposal.objective.region && (op.kind === "text" || (op.kind === "style" && ["white-space", "line-height"].includes(op.property)))), "legibility experiments may only change the measured label's text or wrapping");
  } else requireThat(!proposal.objective || ["task_efficiency", "comprehension"].includes(proposal.objective.kind), "unsupported objective");
  return proposal;
}

/* Validation helpers */
export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

/** Apply the project's prose convention before evaluating generated UI copy. */
export function normalizeProposalCopy(proposal) {
  const result = structuredClone(proposal);
  for (const operation of result.operations ?? []) {
    if (operation.kind === "text" && typeof operation.value === "string") operation.value = plainPunctuation(operation.value);
  }
  return result;
}

export function plainPunctuation(value) {
  return value.replace(/—([^—]+)—/g, " ($1) ").replace(/—/g, ", ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/ {2,}/g, " ").trim();
}
/* End validation helpers */
