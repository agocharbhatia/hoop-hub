import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { installRefinements, observeRegions, verifyRefinements, checkOutcome, runSession } from "../src/browser.mjs";
import { installNativeControls, applyNativeSelection } from "../src/native-controls.mjs";

let browser, server, origin, directory, writes = 0;
const regions = [
  { id: "label", selector: "#label", originalText: "Hours", allow: ["text"] },
  { id: "caption", selector: "#caption", allow: ["hide"] },
];

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "ui-loop-browser-"));
  server = createServer((request, response) => {
    if (request.url === "/fixture-empty") { response.setHeader("Content-Type", "application/json"); response.end('{"items":[]}'); return; }
    if (request.method === "POST") writes++;
    response.setHeader("Content-Type", "text/html");
    if (request.url === '/native' || request.url === '/native-dialog') {
      const dialog = request.url === '/native-dialog';
      response.end(`<!doctype html>${dialog ? '<dialog style="position:fixed;inset:0;margin:0;width:100vw;height:100vh;max-width:none;max-height:none">' : ''}<main><h1>Assignment</h1><label>Assign to<select style="position:absolute;left:20px;top:100px;width:220px;height:44px" onchange="document.querySelector('#selected').textContent=this.value"><option value="">Choose a TA</option><optgroup label="Available"><option value="private-value">Alex Nguyen</option><option disabled>Unavailable TA</option><option hidden>Hidden option</option></optgroup></select></label><label>Hours<input style="position:absolute;left:300px;top:100px;width:100px;height:44px" value="130" oninput="document.querySelector('#hours').textContent=this.value"></label><p id="selected"></p><p id="hours"></p></main>${dialog ? '</dialog><script>document.querySelector("dialog").showModal()</script>' : ''}`);
      return;
    }
    response.end(`<!doctype html><main><h1>${request.url === "/history" ? "History" : "Home"}</h1><p id="caption">Redundant caption</p><button id="navigate" style="position:absolute;left:20px;top:100px;width:160px;height:50px"><span id="label">Hours</span></button><button id="write" style="position:absolute;left:220px;top:100px;width:160px;height:50px">Submit</button><button id="read" style="position:absolute;left:420px;top:100px;width:160px;height:50px">Read receipt</button></main><script>document.querySelector('#navigate').onclick=()=>location.href='/history';document.querySelector('#write').onclick=()=>fetch('/write',{method:'POST'}).catch(()=>{});document.querySelector('#read').onclick=()=>fetch('/read',{method:'POST'}).catch(()=>{});</script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: "chrome", headless: true });
});

after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("text refinements survive rerendering and preserve the existing action", async () => {
  const context = await browser.newContext();
  try {
    const operations = [{ region: "label", kind: "text", value: "Time review" }];
    await context.addInitScript(installRefinements, { regions, operations });
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelector("#label").textContent === "Time review");
    await page.evaluate(() => document.querySelector("#label").outerHTML = '<span id="label">Hours</span>');
    await page.waitForFunction(() => document.querySelector("#label").textContent === "Time review");
    await verifyRefinements(page, regions, operations);
    await page.getByRole("button", { name: "Time review" }).click();
    await page.waitForURL(`${origin}/history`);
    assert.equal((await checkOutcome(page, { assertions: [{ kind: "url", pattern: "^/history$" }] }, "")).success, true);
  } finally { await context.close(); }
});

test("hidden regions are matched but never falsely counted as exposed", async () => {
  const context = await browser.newContext();
  try {
    await context.addInitScript(installRefinements, { regions, operations: [{ region: "caption", kind: "hide" }] });
    const page = await context.newPage();
    await page.goto(origin);
    const caption = (await observeRegions(page, regions)).find(r => r.id === "caption");
    assert.equal(caption.matched, 1);
    assert.equal(caption.inViewport, false);
  } finally { await context.close(); }
});

test("rejects missing targets instead of measuring a nonexistent change", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await assert.rejects(verifyRefinements(page, [{ id: "missing", selector: "#does-not-exist" }], [{ region: "missing", kind: "hide" }]), /did not match/);
  } finally { await page.close(); }
});

test("a claimed completion cannot pass an independent browser assertion", async () => {
  const config = { origin, regions, viewport: { width: 800, height: 600 }, ready: "main h1", settleMs: 30, readOnly: true, budget: { maxSteps: 2 } };
  const task = { id: "history", start: "/", goal: "Open history", assertions: [{ kind: "url", pattern: "^/history$" }] };
  const result = await runSession({ browser, config, task, operations: [], id: "false-done", directory: path.join(directory, "false-done"), provider: { infer: async () => ({ action: "done", answer: "I opened history." }) } });
  assert.equal(result.status, "completed");
  assert.equal(result.success, false);
});

test("read-only experiments block application writes before they reach the server", async () => {
  writes = 0;
  let call = 0;
  const config = { origin, regions, viewport: { width: 800, height: 600 }, ready: "main h1", settleMs: 60, readOnly: true, budget: { maxSteps: 2 } };
  const task = { id: "blocked-write", start: "/", goal: "Inspect the page", assertions: [{ kind: "url", pattern: "^/$" }] };
  const provider = { infer: async () => ++call === 1 ? { action: "click", x: 280, y: 125 } : { action: "done", answer: "Done" } };
  const result = await runSession({ browser, config, task, operations: [], provider, id: "blocked-write", directory: path.join(directory, "blocked-write") });
  assert.equal(result.blockedWrites, 1);
  assert.equal(writes, 0);
  assert.equal(result.success, false);
});

test("declared read receipts are allowed while other submissions remain blocked and attributable", async () => {
  const config = { origin, auth: { url: `${origin}/auth`, body: {} }, allowedReadSideEffects: [{ method: "POST", pathname: "^/read$" }], regions, viewport: { width: 800, height: 600 }, ready: "main h1", settleMs: 60, readOnly: true, budget: { maxSteps: 1 } };
  const task = { id: "read", start: "/", goal: "Inspect", assertions: [{ kind: "url", pattern: "^/$" }] };
  const read = await runSession({ browser, config, task, operations: [], provider: { infer: async () => ({ action: "click", x: 500, y: 125 }) }, id: "read-receipt", directory: path.join(directory, "read-receipt") });
  assert.equal(read.success, true);
  assert.equal(read.readReceipts, 1);
  assert.equal(read.blockedWrites, 0);
  assert.ok(read.steps[0].controls.some(control => control.name === "Read receipt"));
  assert.equal(read.steps[0].interactedControl.name, "Read receipt");
  const write = await runSession({ browser, config, task, operations: [], provider: { infer: async () => ({ action: "click", x: 280, y: 125 }) }, id: "not-a-receipt", directory: path.join(directory, "not-a-receipt") });
  assert.equal(write.success, false);
  assert.equal(write.blockedWrites, 1);
  assert.deepEqual(write.blockedRequests, [{ method: "POST", pathname: "/write" }]);
});

test("native menus expose actual labels, exclude hidden options, and apply real control changes", async () => {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  try {
    await context.addInitScript(installNativeControls);
    const page = await context.newPage(); await page.goto(`${origin}/native`);
    assert.equal(await page.evaluate(() => window.__uiLoopNativeControls.click(100, 120)), true);
    assert.deepEqual(await page.evaluate(() => window.__uiLoopNativeControls.describe()), { open: true, labels: ['Choose a TA', 'Alex Nguyen', 'Unavailable TA'] });
    const menu = page.getByRole('listbox', { name: 'Browser dropdown' });
    const menuBox = await menu.boundingBox();
    assert.ok(Math.abs(menuBox.y - 144) < 2, 'a short menu should open immediately below its control');
    assert.equal(await menu.getByRole('option', { name: 'Unavailable TA' }).isDisabled(), true);
    assert.equal(await menu.getByRole('option', { name: 'Hidden option' }).count(), 0);
    const option = await menu.getByRole('option', { name: 'Alex Nguyen', exact: true }).boundingBox();
    await page.evaluate(({ x, y }) => window.__uiLoopNativeControls.click(x, y), { x: option.x + 10, y: option.y + 10 });
    assert.deepEqual(await applyNativeSelection(page), { index: 1, label: 'Alex Nguyen' });
    assert.equal(await page.locator('#selected').innerText(), 'private-value');
    assert.equal(await page.getByRole('listbox').count(), 0);
  } finally { await context.close(); }
});

test("the agent can operate native menus by keyboard and replace existing numeric input", async () => {
  const actions = [{ action: 'click', x: 100, y: 120 }, { action: 'press', key: 'End' }, { action: 'press', key: 'Enter' }, { action: 'fill', x: 350, y: 120, text: '110' }];
  const config = { origin, regions: [], viewport: { width: 800, height: 600 }, ready: 'main h1', settleMs: 30, readOnly: true, budget: { maxSteps: 4 } };
  const task = { id: 'native-complete', start: '/native', goal: 'Choose Alex and set hours to 110', assertions: [{ kind: 'text', selector: '#selected', pattern: '^private-value$' }, { kind: 'text', selector: '#hours', pattern: '^110$' }] };
  const result = await runSession({ browser, config, task, operations: [], id: 'native-complete', directory: path.join(directory, 'native-complete'), provider: { infer: async ({ prompt }) => {
    assert.ok(!prompt.includes('private-value'));
    return actions.shift();
  } } });
  assert.equal(result.success, true);
  assert.equal(result.actions, 4);
  assert.equal(result.steps[2].nativeSelection.label, 'Alex Nguyen');
});

test("captured option clicks work inside the native dialog top layer", async () => {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  try {
    await context.addInitScript(installNativeControls);
    const page = await context.newPage(); await page.goto(`${origin}/native-dialog`);
    await page.evaluate(() => window.__uiLoopNativeControls.click(100, 120));
    const option = await page.getByRole('listbox').getByRole('option', { name: 'Alex Nguyen' }).boundingBox();
    await page.evaluate(({ x, y }) => window.__uiLoopNativeControls.click(x, y), { x: option.x + 10, y: option.y + 10 });
    assert.equal((await applyNativeSelection(page))?.label, 'Alex Nguyen');
    assert.equal(await page.locator('#selected').innerText(), 'private-value');
  } finally { await context.close(); }
});

test("completed workflow claims require independently verified saved state", async () => {
  const config = { origin, regions: [], viewport: { width: 800, height: 600 }, ready: 'main h1', readOnly: true, budget: { maxSteps: 1 } };
  const task = { id: 'unsaved', start: '/', assertions: [{ kind: 'url', pattern: '^/$' }] };
  const result = await runSession({ browser, config, task, operations: [], provider: { infer: async () => ({ action: 'done', answer: 'Saved' }) }, verifyOutcome: async () => false, id: 'unsaved', directory: path.join(directory, 'unsaved') });
  assert.equal(result.success, false);
  assert.deepEqual(result.checks.at(-1), { kind: 'persisted_state', passed: false });
});

test('synthetic writes require task opt-in and remain restricted to the declared endpoint', async () => {
  const config = { origin, regions: [], viewport: { width: 800, height: 600 }, ready: 'main h1', readOnly: false, settleMs: 30, budget: { maxSteps: 1 }, allowedWrites: [{ method: 'POST', pathname: '^/write$' }] };
  const task = { id: 'scoped-save', start: '/', allowSubmit: true, assertions: [{ kind: 'visible', selector: 'main h1' }] };
  const before = writes;
  const allowed = await runSession({ browser, config, task, operations: [], provider: { infer: async () => ({ action: 'click', x: 280, y: 125 }) }, verifyOutcome: async () => writes === before + 1, id: 'scoped-save', directory: path.join(directory, 'scoped-save') });
  assert.equal(allowed.success, true);
  assert.equal(writes, before + 1);
  const blocked = await runSession({ browser, config, task, operations: [], provider: { infer: async () => ({ action: 'click', x: 500, y: 125 }) }, id: 'unrelated-write', directory: path.join(directory, 'unrelated-write') });
  assert.equal(blocked.success, false);
  assert.equal(blocked.blockedWrites, 1);
  assert.equal(writes, before + 1);
  const noOptIn = await runSession({ browser, config, task: { ...task, allowSubmit: false }, operations: [], provider: { infer: async () => ({ action: 'click', x: 280, y: 125 }) }, id: 'no-write-opt-in', directory: path.join(directory, 'no-write-opt-in') });
  assert.equal(noOptIn.success, false);
  assert.equal(writes, before + 1);
});

test('a bounded completion retry records the false claim without revealing the missing action', async () => {
  let verified = false, calls = 0;
  const config = { origin, regions: [], viewport: { width: 800, height: 600 }, ready: 'main h1', readOnly: true, settleMs: 30, budget: { maxSteps: 3, maxCompletionRetries: 1 } };
  const task = { id: 'completion-retry', start: '/', assertions: [{ kind: 'visible', selector: 'main h1' }] };
  const result = await runSession({ browser, config, task, operations: [], provider: { infer: async ({ prompt }) => {
    calls++;
    if (calls === 1) return { action: 'done', answer: 'Saved' };
    assert.match(prompt, /earlier completion claim did not pass/);
    assert.ok(!prompt.includes('private-oracle-secret'));
    verified = true;
    return { action: 'click', x: 700, y: 500 };
  } }, verifyOutcome: async () => verified, id: 'completion-retry', directory: path.join(directory, 'completion-retry') });
  assert.equal(result.success, true);
  assert.equal(result.firstCompletionPassed, false);
  assert.equal(result.completionRejections, 1);
  assert.equal(result.actions, 1);
  assert.equal(calls, 2);
});

test("missing task data is rejected before spending on inference", async () => {
  let calls = 0;
  const config = { origin, regions, viewport: { width: 800, height: 600 }, ready: "main h1", readOnly: true, budget: { maxSteps: 2 } };
  const task = { id: "empty", start: "/", goal: "Open a record", preconditions: [{ url: `${origin}/fixture-empty`, path: ["items"], minItems: 1 }], assertions: [{ kind: "url", pattern: "^/history$" }] };
  const result = await runSession({ browser, config, task, operations: [], id: "empty", directory: path.join(directory, "empty"), provider: { infer: async () => { calls++; return { action: "done", answer: "" }; } } });
  assert.equal(calls, 0);
  assert.equal(result.status, "infrastructure_error");
  assert.match(result.error, /precondition unmet/);
});

test("wrapping removes measured truncation without changing the label", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<span id="label" style="display:block;width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:16px Arial">Syllabus &amp; Assessments</span>');
    const before = await observeRegions(page, regions);
    assert.equal(before.find(r => r.id === "label").clippedLabels, 1);
    await page.evaluate(installRefinements, { regions, operations: [{ region: "label", kind: "style", property: "white-space", value: "normal" }] });
    const after = await observeRegions(page, regions);
    assert.equal(after.find(r => r.id === "label").clippedLabels, 0);
    assert.equal(await page.locator("#label").innerText(), "Syllabus & Assessments");
  } finally { await page.close(); }
});

test("first-use comprehension is tested before any navigation and without revealing the answer", async () => {
  let calls = 0;
  const config = { origin, regions, viewport: { width: 800, height: 600 }, ready: "main h1", settleMs: 20, readOnly: true, budget: { maxSteps: 2 } };
  const task = { id: "first-use", mode: "comprehension", start: "/", questions: [{ id: "effect", prompt: "What will Hours do?", options: [{ id: "open", text: "Open history" }, { id: "write", text: "Delete data" }], expected: "open", sourceEvidence: "PRIVATE TEST EXPECTATION" }] };
  const provider = { infer: async ({ prompt }) => {
    calls++;
    assert.ok(!prompt.includes("PRIVATE TEST EXPECTATION"));
    return { answers: [{ id: "effect", choice: "open", evidence: "Hours" }], unclearControls: [] };
  } };
  const result = await runSession({ browser, config, task, operations: [], provider, id: "first-use", directory: path.join(directory, "first-use") });
  assert.equal(calls, 1);
  assert.equal(result.actions, 0);
  assert.equal(result.steps[0].url, "/");
  assert.equal(result.comprehension.correct, 1);
  assert.equal(result.success, true);
});
