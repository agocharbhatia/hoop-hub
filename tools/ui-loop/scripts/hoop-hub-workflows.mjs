import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runSession } from '../src/browser.mjs';
import { CallBudget, CodexProvider } from '../src/provider.mjs';
import { PROTOCOL, TASK_IDS, validateOptions, fingerprint, prepareFixtures, workflowCase } from './hoop-hub-protocol.mjs';

/** Fresh participants test browser workflows, while private API reads distinguish saved outcomes from claims. */
export async function main(args = process.argv.slice(2), env = process.env) {
  const [phase = 'baseline', origin = 'http://127.0.0.1:4810', runName = `${phase}-desktop`, repeatArg = '1'] = args;
  const repeats = Number(repeatArg);
  validateOptions({ phase, origin, runName, repeats });
  if (!env.HOOP_HUB_SOURCE_ROOT) throw new Error('Set HOOP_HUB_SOURCE_ROOT to the exact source tree served by this build.');
  const model = env.UI_LOOP_MODEL ?? 'gpt-6-luna';
  const directory = path.resolve(env.UI_LOOP_OUTPUT_DIR ?? path.join(os.tmpdir(), 'hoop-hub-ui-loop'), runName);
  const viewport = { width: Number(env.UI_LOOP_WIDTH ?? 1440), height: Number(env.UI_LOOP_HEIGHT ?? 900) };
  if (![viewport.width, viewport.height].every(value => Number.isSafeInteger(value) && value >= 320 && value <= 3840)) throw new Error('Invalid viewport.');
  const taskIds = env.HOOP_HUB_TASKS ? env.HOOP_HUB_TASKS.split(',') : TASK_IDS;
  if (!taskIds.length || new Set(taskIds).size !== taskIds.length || taskIds.some(id => !TASK_IDS.includes(id))) throw new Error('Unknown or duplicate task IDs.');
  const health = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(10000) });
  if (!health.ok) throw new Error(`Build unavailable: HTTP ${health.status}`);
  await mkdir(directory, { recursive: true });
  const runnerFiles = ['./hoop-hub-workflows.mjs', './hoop-hub-protocol.mjs', '../src/browser.mjs', '../src/provider.mjs', '../src/native-controls.mjs', '../src/contracts.mjs'];
  const protocolHash = createHash('sha256').update(Buffer.concat(await Promise.all(runnerFiles.map(file => readFile(new URL(file, import.meta.url)))))).digest('hex');
  const manifest = { protocol: PROTOCOL, protocolHash, appSourceHash: await fingerprint(env.HOOP_HUB_SOURCE_ROOT), phase, origin, model, viewport, taskIds, repeats, fixtureKind: 'synthetic-local', maxCompletionRetries: 2 };
  const previous = await readFile(path.join(directory, 'results.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (previous && JSON.stringify(previous.manifest) !== JSON.stringify(manifest)) throw new Error('Build or protocol changed. Choose a new run name.');
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const budget = new CallBudget(null);
  budget.calls = previous?.calls ?? 0;
  budget.usage = previous?.usage ?? [];
  const provider = new CodexProvider({ model, budget, directory, timeoutMs: 90000, effort: 'low' });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const setupContext = await browser.newContext();
  const results = previous?.results ?? [];
  let fixtures = await readFile(path.join(directory, 'fixtures.json'), 'utf8').then(JSON.parse).catch(() => null);
  const save = () => writeFile(path.join(directory, 'results.json'), JSON.stringify({ manifest, results, calls: budget.calls, usage: budget.usage }, null, 2));
  try {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const taskId of taskIds) {
        const id = `${taskId}-${repeat}`;
        if (results.some(result => result.id === id)) continue;
        // The very first draft participant sees the actual empty starting screen, before fixture seeding.
        if (taskId !== 'prepare-question' && !fixtures) {
          fixtures = await prepareFixtures(setupContext, origin);
          await writeFile(path.join(directory, 'fixtures.json'), JSON.stringify(fixtures, null, 2));
        }
        const spec = workflowCase(taskId, fixtures, origin, setupContext);
        if (repeat > 1 && ['rename-research', 'pin-chart', 'create-board-note'].includes(taskId)) throw new Error('Mutation repeats require a fresh database/run; do not count pre-existing state as a new success.');
        const task = { id: taskId, start: spec.start, goal: spec.goal, assertions: spec.assertions, allowSubmit: spec.writes.length > 0 };
        const config = { origin, viewport, colorScheme: 'dark', regions: [], readOnly: !task.allowSubmit, allowedWrites: spec.writes, ready: 'main', settleMs: 650, budget: { maxSteps: taskId === 'pin-chart' ? 28 : 24, maxCompletionRetries: 2 } };
        const result = await runSession({ browser, config, task, operations: [], provider, directory: path.join(directory, id), id, verifyOutcome: spec.verify });
        result.outcomeKind = spec.outcomeKind;
        result.verifiedOutcome = result.success && result.checks.some(check => check.kind === 'persisted_state' && check.passed);
        results.push(result);
        await save();
        console.log(JSON.stringify({ id, status: result.status, success: result.success, verifiedOutcome: result.verifiedOutcome, actions: result.actions, completionRejections: result.completionRejections ?? 0, blockedWrites: result.blockedWrites, error: result.error }));
        if (result.status !== 'completed') throw new Error('Infrastructure failure retained. Inspect it before running a new evidence directory.');
      }
    }
  } finally {
    await save();
    await setupContext.close();
    await browser.close();
  }
  console.log(`Evidence: ${directory}`);
  return { manifest, results, calls: budget.calls, directory };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
