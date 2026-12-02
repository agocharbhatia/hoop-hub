import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../bin/hoop-hub-summarize.mjs', import.meta.url));

test('portable summaries write under the chosen evidence root and reject mismatched or incomplete batches', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hoop-hub-summary-'));
  const manifest = { protocolHash: 'same-protocol', model: 'fixture-model', viewport: { width: 1440, height: 900 }, taskIds: ['pin-chart'], repeats: 1, fixtureKind: 'synthetic-local', maxCompletionRetries: 2 };
  const record = { manifest, calls: 0, usage: [], results: [{ id: 'pin-chart-1', status: 'completed', success: true, verifiedOutcome: true, actions: 3, steps: [] }] };
  const save = (name, value) => writeFile(path.join(directory, name, 'results.json'), JSON.stringify(value));
  const summarize = async () => {
    await execute(process.execPath, [script, 'baseline-one', 'candidate-one'], { env: { ...process.env, UI_LOOP_OUTPUT_DIR: directory } });
    return JSON.parse(await readFile(path.join(directory, 'evaluation-summary.json'), 'utf8'));
  };
  try {
    await Promise.all(['baseline-one', 'candidate-one'].map(name => mkdir(path.join(directory, name))));
    await save('baseline-one', record);
    await save('candidate-one', { ...record, manifest: { ...manifest, appSourceHash: 'expected-different-ui' } });
    const matched = await summarize();
    assert.equal(matched.comparisonValid, true);
    assert.equal(matched.runs[0].results[0].trajectory, 'baseline-one/pin-chart-1/session.json');
    await save('candidate-one', { ...record, manifest: { ...manifest, model: 'different-model' } });
    assert.equal((await summarize()).comparisonValid, false);
    await save('candidate-one', { ...record, results: [] });
    assert.equal((await summarize()).comparisonValid, false);
    await save('candidate-one', { ...record, results: [{ ...record.results[0], status: 'infrastructure_error' }] });
    assert.equal((await summarize()).comparisonValid, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
