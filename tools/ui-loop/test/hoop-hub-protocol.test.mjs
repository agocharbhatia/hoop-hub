import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BOARD_NOTE, NEW_BOARD_TITLE, TASK_IDS, DRAFT_QUESTION, validateOptions, normalizeDraft, workflowCase, fingerprint } from '../scripts/hoop-hub-protocol.mjs';

test('Hoop Hub experiments reject production, unrelated local services, and invalid run names', () => {
  const valid = { phase: 'baseline', origin: 'http://127.0.0.1:4810', runName: 'baseline-one', repeats: 1 };
  assert.doesNotThrow(() => validateOptions(valid));
  for (const origin of ['https://tryhoophub.duckdns.org', 'http://127.0.0.1:4173', 'http://localhost:4810']) assert.throws(() => validateOptions({ ...valid, origin }));
  for (const runName of ['../replace', '/tmp/run', '']) assert.throws(() => validateOptions({ ...valid, runName }));
  assert.throws(() => validateOptions({ ...valid, repeats: 0 }));
});

test('draft preparation is explicitly not submission or a completed research answer', () => {
  const spec = workflowCase('prepare-question', null, 'http://127.0.0.1:4810', null);
  assert.match(spec.goal, /Do not submit/);
  assert.equal(spec.outcomeKind, 'draft-survives-reload');
  assert.deepEqual(spec.writes, []);
  assert.equal(normalizeDraft(` ${DRAFT_QUESTION}\n`), normalizeDraft(DRAFT_QUESTION.slice(0, -1)));
});

test('private saved-state checks reject wrong titles, chart identities, and unsaved board notes', async () => {
  const fixtures = { comparison: { sessionId: 'comparison-id' }, comparisonTurnId: 'comparison-turn', explorer: { sessionId: 'explorer-id' }, explorerTurnId: 'explorer-turn', chartIndex: 1, boardId: 'board-id' };
  let payload = { session: { title: 'Original title' } };
  const context = { request: { fetch: async () => ({ ok: () => true, status: () => 200, json: async () => payload }) } };
  assert.equal(await workflowCase('rename-research', fixtures, 'http://127.0.0.1:4810', context).verify(), false);
  const pin = workflowCase('pin-chart', fixtures, 'http://127.0.0.1:4810', context);
  payload = { items: [{ artifact: { type: 'scatter_chart' }, source: { sessionId: 'other-session', turnId: 'explorer-turn', artifactIndex: 1 } }] };
  assert.equal(await pin.verify(), false);
  payload.items[0].source.sessionId = 'explorer-id';
  assert.equal(await pin.verify(), true);
  const note = workflowCase('create-board-note', fixtures, 'http://127.0.0.1:4810', context);
  let index = 0;
  context.request.fetch = async () => ({ ok: () => true, status: () => 200, json: async () => index++ % 2 === 0 ? { boards: [{ id: 'new-board', title: NEW_BOARD_TITLE }] } : { items: [{ note: 'Still unsaved' }] } });
  assert.equal(await note.verify(), false);
  context.request.fetch = async () => ({ ok: () => true, status: () => 200, json: async () => index++ % 2 === 0 ? { boards: [{ id: 'new-board', title: NEW_BOARD_TITLE }] } : { items: [{ note: BOARD_NOTE }] } });
  assert.equal(await note.verify(), true);
  assert.deepEqual(TASK_IDS, ['prepare-question', 'reopen-research', 'rename-research', 'pin-chart', 'create-board-note']);
});

test('source fingerprints cover nested UI files, relative paths, dependency changes, and empty files', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hoop-hub-fingerprint-'));
  try {
    const roots = [path.join(directory, 'before'), path.join(directory, 'after')];
    for (const root of roots) {
      await mkdir(path.join(root, 'apps/web/src/lib/components/research'), { recursive: true });
      await writeFile(path.join(root, 'apps/web/src/app.html'), '<html></html>');
      await writeFile(path.join(root, 'apps/web/src/lib/components/research/Sidebar.svelte'), '<nav>Saved research</nav>');
      await writeFile(path.join(root, 'apps/web/package.json'), '{"dependencies":{}}');
    }
    const [before, after] = roots;
    const original = await fingerprint(before);
    assert.equal(original, await fingerprint(after), 'absolute checkout location must not affect the source identity');
    await writeFile(path.join(after, 'apps/web/src/lib/components/research/Sidebar.svelte'), '<nav>Updated navigation</nav>');
    assert.notEqual(original, await fingerprint(after), 'a nested component change must invalidate a resume');
    await writeFile(path.join(after, 'apps/web/src/lib/components/research/Sidebar.svelte'), '<nav>Saved research</nav>');
    await rename(path.join(after, 'apps/web/src/lib/components/research/Sidebar.svelte'), path.join(after, 'apps/web/src/lib/components/research/History.svelte'));
    assert.notEqual(original, await fingerprint(after), 'the same bytes under a different path are a different source tree');
    await rename(path.join(after, 'apps/web/src/lib/components/research/History.svelte'), path.join(after, 'apps/web/src/lib/components/research/Sidebar.svelte'));
    await writeFile(path.join(after, 'apps/web/package.json'), '{"dependencies":{"bits-ui":"2.22.0"}}');
    assert.notEqual(original, await fingerprint(after));
    await writeFile(path.join(after, 'apps/web/package.json'), '{"dependencies":{}}');
    await writeFile(path.join(after, 'apps/web/src/new-theme.css'), '');
    assert.notEqual(original, await fingerprint(after), 'new empty files must still affect the source inventory');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
