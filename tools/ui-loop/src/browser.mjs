import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ACTION_SCHEMA, COMPREHENSION_SCHEMA } from "./contracts.mjs";
import { BudgetExceeded } from "./provider.mjs";
import { installNativeControls, applyNativeSelection } from "./native-controls.mjs";

/** Install ephemeral refinements before rendering so control and candidate use identical application code. */
export function installRefinements({ regions, operations }) {
  const apply = () => {
    if (!document.documentElement) return;
    const styles = [];
    for (const op of operations) {
      const region = regions.find(r => r.id === op.region);
      if (region.paths && !region.paths.includes(location.pathname)) continue;
      if (op.kind === "hide") styles.push(`${region.selector}{display:none!important}`);
      if (op.kind === "style") styles.push(`${region.selector}{${op.property}:${op.value}!important}`);
      if (op.kind === "text") {
        for (const element of document.querySelectorAll(region.selector)) {
          if (!element.children.length && element.textContent.trim() === region.originalText) element.textContent = op.value;
        }
      }
    }
    let style = document.getElementById("ui-loop-refinements");
    if (!style) { style = document.createElement("style"); style.id = "ui-loop-refinements"; document.documentElement.append(style); }
    const css = styles.join("\n");
    if (style.textContent !== css) style.textContent = css;
  };
  new MutationObserver(apply).observe(document, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", apply);
  apply();
}

/** Observe meaningful regions privately; this information is never sent to navigation testers. */
export async function observeRegions(page, regions) {
  return page.evaluate(regions => regions.map(region => {
    const elements = (!region.paths || region.paths.includes(location.pathname)) ? [...document.querySelectorAll(region.selector)] : [];
    let inViewport = false, area = 0, clippedLabels = 0;
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) continue;
      const width = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0));
      const height = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
      area += width * height;
      if (width > 0 && height > 0) inViewport = true;
      if (width > 0 && height > 0 && style.textOverflow === "ellipsis" && element.scrollWidth > element.clientWidth + 1) clippedLabels++;
    }
    return { id: region.id, matched: elements.length, inViewport, clippedLabels, viewportFraction: Math.min(1, area / (innerWidth * innerHeight)) };
  }), regions);
}

/** Assert external outcomes; a participant's claim of completion is never sufficient. */
export async function checkOutcome(page, task, answer) {
  const checks = [];
  for (const assertion of task.assertions) {
    try {
      let value;
      if (assertion.kind === "url") value = new URL(page.url()).pathname + new URL(page.url()).search;
      else if (assertion.kind === "answer") value = answer ?? "";
      else if (assertion.kind === "visible") value = await page.locator(assertion.selector).first().isVisible();
      else value = await page.locator(assertion.selector).first().innerText({ timeout: 1500 });
      const passed = assertion.kind === "visible" ? value === true : new RegExp(assertion.pattern, "i").test(value);
      checks.push({ kind: assertion.kind, passed });
    } catch { checks.push({ kind: assertion.kind, passed: false }); }
  }
  return { success: checks.every(c => c.passed), checks };
}

/** Each participant gets a new cookie jar, fresh model context, and screenshot-only observations. */
export async function runSession({ browser, config, task, operations, provider, directory, id, verifyOutcome }) {
  await mkdir(directory, { recursive: true });
  const context = await browser.newContext({ viewport: task.viewport ?? config.viewport, colorScheme: config.colorScheme ?? "light", reducedMotion: "reduce", deviceScaleFactor: 1 });
  const result = { id, taskId: task.id, holdout: Boolean(task.holdout), status: "completed", success: false, actions: 0, steps: [], answer: "", checks: [], pageErrors: [], blockedWrites: 0 };
  const started = Date.now();
  let page;
  const canSubmit = config.readOnly === false && task.allowSubmit === true;
  const writeOrigin = config.auth ? new URL(config.auth.url).origin : config.origin;
  const outcome = async () => {
    const checked = await checkOutcome(page, task, result.answer);
    if (checked.success && verifyOutcome) {
      const verified = await verifyOutcome({ page, context });
      checked.checks.push({ kind: "persisted_state", passed: verified === true });
      checked.success = verified === true;
    }
    return checked;
  };
  try {
    if (config.auth) {
      const response = await context.request.post(config.auth.url, { data: config.auth.body, timeout: 15000 });
      if (!response.ok()) throw new Error(`Authentication setup returned ${response.status()}`);
    }
    for (const condition of task.preconditions ?? []) {
      const response = await context.request.get(condition.url, { timeout: 15000 });
      if (!response.ok()) throw new Error(`Task precondition returned ${response.status()}`);
      const body = await response.json();
      const value = condition.path.reduce((current, key) => current?.[key], body);
      if (!Array.isArray(value) || value.length < condition.minItems) throw new Error(`Task precondition unmet: ${condition.path.join(".")} needs at least ${condition.minItems} items`);
    }
    await context.addInitScript(installRefinements, { regions: config.regions, operations });
    await context.addInitScript(installNativeControls);
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.isNavigationRequest() && url.origin !== config.origin) return route.abort();
      // Some views acknowledge reads on opening. Permit only explicitly declared API receipts.
      const readReceipt = config.auth && url.origin === new URL(config.auth.url).origin &&
        (config.allowedReadSideEffects ?? []).some(rule => rule.method === request.method() && new RegExp(rule.pathname).test(url.pathname));
      const allowedWrite = canSubmit && url.origin === writeOrigin && (!config.allowedWrites ||
        config.allowedWrites.some(rule => rule.method === request.method() && new RegExp(rule.pathname).test(url.pathname)));
      if (!allowedWrite && !["GET", "HEAD", "OPTIONS"].includes(request.method()) && !readReceipt) {
        result.blockedWrites++;
        (result.blockedRequests ??= []).push({ method: request.method(), pathname: url.pathname });
        return route.abort();
      }
      if (readReceipt) result.readReceipts = (result.readReceipts ?? 0) + 1;
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => result.pageErrors.push(error.message.slice(0, 300)));
    await page.goto(new URL(task.start, config.origin).href, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.locator(task.ready ?? config.ready ?? "main").first().waitFor({ state: "visible", timeout: 15000 });
    await settle(page, config.settleMs ?? 250);
    await verifyRefinements(page, config.regions, operations);
    if (task.mode === "comprehension") {
      const screenshot = path.join(directory, "00.png");
      await page.screenshot({ path: screenshot, animations: "disabled" });
      result.steps.push({ index: 0, screenshot: "00.png", url: new URL(page.url()).pathname, regions: await observeRegions(page, config.regions), targetRegions: [] });
      const questions = publicQuestions(task.questions, id.replace(/-(control|candidate)$/, ""));
      const prediction = await provider.infer({
        role: "comprehension", images: [screenshot], schema: COMPREHENSION_SCHEMA,
        prompt: [
          "You teach a course and coordinate teaching assistants. You have never used this application. From this screenshot, predict what its controls and information mean BEFORE clicking. Ordinary software expectations are fine; do not assume product-specific behavior or technical knowledge of its implementation. Return choice=unknown when the interface does not give you enough information. Do not invent confusion or roleplay an age or disability.",
          "For each question return its id, a choice id, and one short quotation or description of visible evidence. This is not a reasoning trace. Also list any visible controls whose effects are unclear. Do not use tools or source code.",
          `Questions: ${JSON.stringify(questions)}`,
        ].join("\n"),
      });
      result.comprehension = gradeComprehension(task.questions, prediction);
      result.success = result.comprehension.correct === result.comprehension.total;
      result.unclearControls = prediction.unclearControls;
      result.overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      if (result.overflow || result.pageErrors.length || result.blockedWrites) result.success = false;
      await page.screenshot({ path: path.join(directory, "final.png"), animations: "disabled" });
      return result;
    }
    for (let stepIndex = 0; stepIndex < config.budget.maxSteps; stepIndex++) {
      const screenshot = path.join(directory, `${String(stepIndex).padStart(2, "0")}.png`);
      await page.screenshot({ path: screenshot, animations: "disabled" });
      const step = { index: stepIndex, screenshot: path.basename(screenshot), url: new URL(page.url()).pathname, regions: await observeRegions(page, config.regions), controls: await observeControls(page), targetRegions: [] };
      result.steps.push(step);
      const history = result.steps.slice(0, -1).slice(-5).map(s => ({ action: s.action, error: s.error ?? null }));
      const prompt = [
        "Use this application to achieve the goal. You are seeing it for the first time. Use only the screenshot, not files, source, DOM, tools or outside knowledge of this app.",
        "The screenshot has pixel coordinates with (0,0) at its top left. Choose ONE action. click uses x,y. type inserts text in the focused field. fill uses x,y,text to replace an editable field's entire value; dates use YYYY-MM-DD. Clicking a dropdown opens a capturable browser menu with the original options: click an option or use arrow keys and Enter. press uses one of: Tab, Shift+Tab, Enter, Escape, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, Backspace. scroll uses x,y as delta pixels. done supplies your final answer. For unused fields return 0 or an empty string. Observation is one short factual description of what is visible, not a reasoning trace.",
        canSubmit ? "Try to finish naturally. This is an authorized synthetic-data workflow: save the changes requested by the goal. Do not delete data or change unrelated settings." : "Do not invent difficulties or roleplay incompetence. Try to finish naturally. Do not perform destructive actions or submit changes.",
        `Goal: ${task.goal}`, `Previous actions: ${JSON.stringify(history)}`,
        result.completionRejections ? "An earlier completion claim did not pass the independent completion check. Continue if you can, or describe the visible blocker. No information about missing fields or the correct action is available." : "Claim completion only after observing a saved record or a save confirmation.",
        `Remaining actions: ${config.budget.maxSteps - stepIndex}`,
      ].join("\n");
      const action = await provider.infer({ prompt, images: [screenshot], schema: ACTION_SCHEMA, role: "tester" });
      step.action = action;
      validateAction(action, task.viewport ?? config.viewport);
      if (action.action === "done") {
        result.answer = action.answer;
        const checked = await outcome();
        result.firstCompletionPassed ??= checked.success;
        if (checked.success || !verifyOutcome || (result.completionRejections ?? 0) >= (config.budget.maxCompletionRetries ?? 0)) break;
        result.completionRejections = (result.completionRejections ?? 0) + 1;
        step.completionRejected = true;
        continue;
      }
      result.actions++;
      try {
        step.targetRegions = await targetRegions(page, action, config.regions);
        step.interactedControl = await interactedControl(page, action);
        step.nativeSelection = await perform(page, action);
        await settle(page, config.settleMs ?? 250);
        // Navigation tasks end when the independent oracle passes, avoiding another paid completion call.
        const checked = await outcome();
        if (checked.success) { result.terminal = "oracle_pass"; break; }
      } catch (error) { step.error = error.message.slice(0, 300); }
    }
    Object.assign(result, await outcome());
    result.overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    if (result.overflow || result.pageErrors.length || result.blockedWrites) result.success = false;
    await page.screenshot({ path: path.join(directory, "final.png"), animations: "disabled" });
  } catch (error) {
    result.status = error instanceof BudgetExceeded ? "budget_exhausted" : "infrastructure_error";
    result.error = error.message;
    if (page) await page.screenshot({ path: path.join(directory, "error.png") }).catch(() => {});
  } finally {
    result.durationMs = Date.now() - started;
    await context.close();
    await writeFile(path.join(directory, "session.json"), JSON.stringify(result, null, 2));
  }
  return result;
}

/* Browser action helpers */
/** Records viewport exposure, never whether a participant read or understood a control. */
export async function observeControls(page) {
  return page.evaluate(() => {
    const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=tab],[role=button]';
    return [...document.querySelectorAll(selector)].filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth && !element.closest('[inert],[hidden],[aria-hidden=true]') && getComputedStyle(element).visibility !== 'hidden';
    }).map(element => ({
      tag: element.tagName.toLowerCase(), role: element.getAttribute('role'),
      name: (element.getAttribute('aria-label') || element.getAttribute('title') || (element.labels?.[0]?.textContent) || element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 180),
      href: element instanceof HTMLAnchorElement ? new URL(element.href).pathname + new URL(element.href).search : null,
      disabled: Boolean(element.disabled),
    }));
  });
}

/** Attribute an action to the actual hit control without giving DOM access to participants. */
async function interactedControl(page, action) {
  if (!["click", "fill", "press", "type"].includes(action.action)) return null;
  return page.evaluate(action => {
    const target = ['click', 'fill'].includes(action.action) ? document.elementFromPoint(action.x, action.y) : document.activeElement;
    const element = target?.closest('a[href],button,input,select,textarea,summary,[role=tab],[role=button]');
    if (!element) return null;
    return {
      tag: element.tagName.toLowerCase(), role: element.getAttribute('role'),
      name: (element.getAttribute('aria-label') || element.getAttribute('title') || element.labels?.[0]?.textContent || element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 180),
      href: element instanceof HTMLAnchorElement ? new URL(element.href).pathname + new URL(element.href).search : null,
    };
  }, action);
}

/** Counterbalance option positions without ever exposing expected answers or source evidence. */
export function publicQuestions(questions, seed) {
  let state = [...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 2166136261);
  return questions.map(q => {
    const options = q.options.map(o => ({ ...o }));
    for (let index = options.length - 1; index > 0; index--) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      const next = (state >>> 0) % (index + 1);
      [options[index], options[next]] = [options[next], options[index]];
    }
    return { id: q.id, prompt: q.prompt, options };
  });
}

/** Grade against fixed source-grounded answers rather than a second model's opinion. */
export function gradeComprehension(questions, prediction) {
  if (!Array.isArray(prediction.answers) || prediction.answers.length !== questions.length || new Set(prediction.answers.map(a => a.id)).size !== questions.length || prediction.answers.some(a => !questions.some(q => q.id === a.id))) throw new Error("Invalid comprehension answer contract");
  const items = questions.map(q => {
    const answer = prediction.answers.find(a => a.id === q.id);
    if (answer.choice !== "unknown" && !q.options.some(o => o.id === answer.choice)) throw new Error("Invalid comprehension choice");
    return { id: q.id, prompt: q.prompt, options: q.options, selected: answer.choice, expected: q.expected, correct: answer.choice === q.expected, evidence: answer.evidence, sourceEvidence: q.sourceEvidence };
  });
  return { correct: items.filter(i => i.correct).length, total: items.length, items };
}

/** A missing target or invalid CSS cannot masquerade as an effective refinement. */
export async function verifyRefinements(page, regions, operations) {
  const errors = await page.evaluate(({ regions, operations }) => operations.flatMap(op => {
    const region = regions.find(r => r.id === op.region);
    if (region.paths && !region.paths.includes(location.pathname)) return [];
    const elements = [...document.querySelectorAll(region.selector)];
    if (!elements.length) return [`Refinement target ${region.id} did not match`];
    if (op.kind === "hide" && elements.some(e => getComputedStyle(e).display !== "none")) return [`Hide refinement ${region.id} was not applied`];
    if (op.kind === "text" && elements.some(e => e.children.length || e.textContent.trim() !== op.value)) return [`Text refinement ${region.id} was not applied exactly to a leaf element`];
    if (op.kind === "style" && !CSS.supports(op.property, op.value)) return [`Invalid CSS for ${region.id}`];
    return [];
  }), { regions, operations });
  if (errors.length) throw new Error(errors.join("; "));
}
export function validateAction(action, viewport) {
  if (!["click", "type", "fill", "press", "scroll", "done"].includes(action.action)) throw new Error("Invalid agent action");
  if (["click", "fill"].includes(action.action) && (!Number.isFinite(action.x) || !Number.isFinite(action.y) || action.x < 0 || action.y < 0 || action.x >= viewport.width || action.y >= viewport.height)) throw new Error("Click outside screenshot");
  if (["type", "fill"].includes(action.action) && (typeof action.text !== "string" || action.text.length > 2000)) throw new Error("Invalid typing action");
  if (action.action === "press" && !browserKey(action.key)) throw new Error("Unsupported keyboard key");
  if (action.action === "scroll" && (!Number.isFinite(action.x) || !Number.isFinite(action.y) || Math.abs(action.x) > 2000 || Math.abs(action.y) > 2000)) throw new Error("Invalid scroll delta");
}
async function targetRegions(page, action, regions) {
  return page.evaluate(({ action, regions }) => {
    const element = ["click", "fill"].includes(action.action) ? document.elementFromPoint(action.x, action.y) : document.activeElement;
    return regions.filter(r => (!r.paths || r.paths.includes(location.pathname)) && [...document.querySelectorAll(r.selector)].some(e => e === element || e.contains(element))).map(r => r.id);
  }, { action, regions });
}
async function perform(page, action) {
  if (action.action === "click") {
    const handled = await page.evaluate(({ x, y }) => window.__uiLoopNativeControls?.click(x, y), action);
    if (!handled) await page.mouse.click(action.x, action.y);
  }
  if (action.action === "fill") {
    await page.evaluate(() => window.__uiLoopNativeControls?.dismiss());
    const handle = await page.evaluateHandle(({ x, y }) => document.elementFromPoint(x, y), action);
    try { await handle.asElement().fill(action.text, { timeout: 3000 }); } finally { await handle.dispose(); }
  }
  if (action.action === "type") {
    if (!await page.evaluate(text => window.__uiLoopNativeControls?.type(text), action.text)) await page.keyboard.insertText(action.text);
  }
  if (action.action === "press") {
    const key = browserKey(action.key);
    const handled = await page.evaluate(key => {
      const bridge = window.__uiLoopNativeControls;
      if (bridge?.key(key)) return true;
      if (['Enter', 'Space', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key) && bridge?.openFocused()) {
        if (!['Enter', 'Space'].includes(key)) bridge.key(key);
        return true;
      }
      return false;
    }, key);
    if (!handled) await page.keyboard.press(key);
  }
  if (action.action === "scroll") {
    if (!await page.evaluate(y => window.__uiLoopNativeControls?.scroll(y), action.y)) await page.mouse.wheel(action.x, action.y);
  }
  return applyNativeSelection(page);
}
/** Tolerate letter case from participants without admitting arbitrary key combinations. */
function browserKey(key) {
  return ["Tab", "Shift+Tab", "Enter", "Escape", "Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Backspace"].find(value => value.toLowerCase() === String(key).toLowerCase());
}
async function settle(page, milliseconds) {
  await page.waitForTimeout(milliseconds);
}
/* End browser action helpers */
