import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export const PROTOCOL = 'hoop-hub-workflows-v2-portable';
export const TASK_IDS = ['prepare-question', 'reopen-research', 'rename-research', 'pin-chart', 'create-board-note'];
export const DRAFT_QUESTION = 'Compare Stephen Curry and Damian Lillard from three-point range in 2025-26.';
export const BOARD_TITLE = 'Shooting study';
export const NEW_BOARD_TITLE = 'Scouting notes';
export const BOARD_NOTE = 'Watch how spacing changes without the starting point guard.';
export const RENAMED_TITLE = 'Perimeter matchup';

/* Protocol helpers */
export function validateOptions({ phase, origin, runName, repeats }) {
  if (!['baseline', 'candidate', 'confirmation'].includes(phase)) throw new Error('Use baseline, candidate, or confirmation phase.');
  if (!['http://127.0.0.1:4810', 'http://127.0.0.1:4811'].includes(origin)) throw new Error('Only the owned local synthetic builds on ports 4810 and 4811 are permitted.');
  if (!/^[a-z0-9-]+$/.test(runName)) throw new Error('Run name must contain lowercase letters, digits, or hyphens.');
  if (repeats !== 1) throw new Error('Each batch requires a fresh synthetic database. Use one repeat per run.');
}

/** A resumed run must not silently mix a different component tree, theme, icon family, or dependency lock. */
export async function fingerprint(sourceRoot) {
  const root = path.resolve(sourceRoot);
  const files = await sourceFiles(root, 'apps/web/src');
  for (const directory of ['apps/web/static', 'apps/web/scripts']) files.push(...await sourceFiles(root, directory, true));
  const configuration = ['components.json', 'package.json', 'bun.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'svelte.config.js', 'vite.config.ts', 'tsconfig.json'];
  for (const name of configuration) {
    const file = `apps/web/${name}`;
    try { await readFile(path.join(root, file)); files.push(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  files.sort();
  const hash = createHash('sha256');
  // Bound simultaneous file reads so asset-heavy checkouts do not exhaust descriptors or memory.
  for (let index = 0; index < files.length; index += 16) {
    const records = await Promise.all(files.slice(index, index + 16).map(async file => ({ file, contents: await readFile(path.join(root, file)) })));
    for (const { file, contents } of records) {
      // Lengths and relative paths distinguish renames and ambiguous byte concatenations across checkouts.
      hash.update(`${Buffer.byteLength(file)}\0${file}\0${contents.length}\0`);
      hash.update(contents);
    }
  }
  return hash.digest('hex');
}

/* Source inventory helpers */
async function sourceFiles(root, relative, optional = false) {
  let entries;
  try { entries = await readdir(path.join(root, relative), { withFileTypes: true }); }
  catch (error) { if (optional && error.code === 'ENOENT') return []; throw error; }
  const files = await Promise.all(entries.map(async entry => {
    const file = `${relative}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(root, file);
    if (entry.isSymbolicLink()) throw new Error(`Source fingerprint refuses symlink: ${file}`);
    return entry.isFile() ? [file] : [];
  }));
  return files.flat();
}
/* End source inventory helpers */

/** Only the evaluator can inspect saved data; participants receive screenshots and their natural goal. */
export async function api(context, origin, endpoint, method = 'GET', data) {
  const response = await context.request.fetch(new URL(endpoint, origin).href, { method, data, headers: { origin } });
  if (!response.ok()) throw new Error(`Fixture ${method} ${endpoint}: HTTP ${response.status()}`);
  return response.status() === 204 ? undefined : response.json();
}

export function findResearchFixture(sessions, predicate, label) {
  const session = sessions.find(predicate);
  if (!session) throw new Error(`Synthetic fixture missing: ${label}`);
  return session;
}

export function normalizeDraft(value) { return value.trim().replace(/\s+/g, ' ').replace(/[.!?]$/, '').toLowerCase(); }
/* End protocol helpers */

/** The opt-in fixture route persists the actual research artifacts used by normal app APIs. */
export async function prepareFixtures(context, origin) {
  const before = await api(context, origin, '/api/boards');
  if (before.boards.some(board => [BOARD_TITLE, NEW_BOARD_TITLE].includes(board.title))) throw new Error('Use a fresh synthetic database: evaluation board titles already exist.');
  const seeded = await context.request.get(`${origin}/dev/research`);
  if (!seeded.ok() || !(await seeded.text()).includes('Synthetic QA fixtures')) throw new Error('The owned local synthetic fixture lab is not enabled.');
  const listing = await api(context, origin, '/api/research?limit=50');
  const comparison = findResearchFixture(listing.sessions, session => /Scottie Barnes/.test(session.title) && /Jayson Tatum/.test(session.title), 'player comparison');
  const explorer = findResearchFixture(listing.sessions, session => /Compare three-point volume and efficiency across NBA players/.test(session.title), 'shooting explorer');
  const comparisonDetail = await api(context, origin, `/api/research/${comparison.sessionId}`);
  const explorerDetail = await api(context, origin, `/api/research/${explorer.sessionId}`);
  const turn = explorerDetail.turns[0];
  const chartIndex = turn.response.artifacts.findIndex(artifact => artifact.type === 'scatter_chart');
  if (chartIndex < 0) throw new Error('Synthetic explorer lacks its scatter chart.');
  const board = await api(context, origin, '/api/boards', 'POST', { title: BOARD_TITLE });
  return { comparison, comparisonTurnId: comparisonDetail.turns[0].turnId, explorer, explorerTurnId: turn.turnId, chartIndex, boardId: board.id };
}

/** Task definitions are fixed across builds; random fixture identifiers are private evaluator state. */
export function workflowCase(id, fixtures, origin, setupContext) {
  const main = [{ kind: 'visible', selector: 'main' }];
  if (id === 'prepare-question') return {
    id, start: '/', goal: `Prepare this question so it is ready to send: ${DRAFT_QUESTION} Do not submit the question.`,
    assertions: main, writes: [], outcomeKind: 'draft-survives-reload',
    verify: async ({ page }) => {
      const textarea = page.locator('main textarea').first();
      if (normalizeDraft(await textarea.inputValue().catch(() => '')) !== normalizeDraft(DRAFT_QUESTION)) return false;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(expected => document.querySelector('main textarea')?.value.trim().replace(/\s+/g, ' ').replace(/[.!?]$/, '').toLowerCase() === expected, normalizeDraft(DRAFT_QUESTION), { timeout: 5000 });
      return true;
    }
  };
  if (!fixtures) throw new Error('Seed fixtures after the empty-screen task and before saved-work tasks.');
  const comparisonPath = `/api/research/${fixtures.comparison.sessionId}`;
  if (id === 'reopen-research') return {
    id, start: '/', goal: 'Open the saved research question comparing Scottie Barnes and Jayson Tatum.', assertions: main, writes: [], outcomeKind: 'saved-research-reopened',
    verify: async ({ page }) => {
      if (new URL(page.url()).searchParams.get('research') !== fixtures.comparison.sessionId || !await page.locator('article[aria-label="Research result"]').first().isVisible()) return false;
      const detail = await api(setupContext, origin, comparisonPath);
      return detail.turns.some(turn => turn.turnId === fixtures.comparisonTurnId);
    }
  };
  if (id === 'rename-research') return {
    id, start: `/?research=${fixtures.comparison.sessionId}`, goal: `Rename this saved research to ${RENAMED_TITLE} and finish saving the title.`, assertions: main,
    writes: [{ method: 'PATCH', pathname: `^${comparisonPath}$` }], outcomeKind: 'research-title-saved',
    verify: async () => (await api(setupContext, origin, comparisonPath)).session.title === RENAMED_TITLE
  };
  if (id === 'pin-chart') return {
    id, start: `/?research=${fixtures.explorer.sessionId}`, goal: `Save the three-point volume and efficiency chart from this research to the board called ${BOARD_TITLE}. Finish pinning the chart.`, assertions: main,
    writes: [{ method: 'POST', pathname: `^/api/boards/${fixtures.boardId}/items$` }], outcomeKind: 'chart-snapshot-saved',
    verify: async () => (await api(setupContext, origin, `/api/boards/${fixtures.boardId}`)).items.some(item => item.artifact?.type === 'scatter_chart' && item.source?.sessionId === fixtures.explorer.sessionId && item.source?.turnId === fixtures.explorerTurnId && item.source?.artifactIndex === fixtures.chartIndex)
  };
  if (id === 'create-board-note') return {
    id, start: '/', goal: `Create a research board called ${NEW_BOARD_TITLE}. Add this note to it and finish saving: ${BOARD_NOTE}`, assertions: main,
    writes: [{ method: 'POST', pathname: '^/api/boards$' }, { method: 'POST', pathname: '^/api/boards/[0-9a-f-]{36}/items$' }], outcomeKind: 'board-and-note-saved',
    verify: async () => {
      const listing = await api(setupContext, origin, '/api/boards');
      const board = listing.boards.find(board => board.title === NEW_BOARD_TITLE);
      return Boolean(board && (await api(setupContext, origin, `/api/boards/${board.id}`)).items.some(item => item.note.trim() === BOARD_NOTE));
    }
  };
  throw new Error(`Unknown task: ${id}`);
}
