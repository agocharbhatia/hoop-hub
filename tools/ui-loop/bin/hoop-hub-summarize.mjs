import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const runs = process.argv.slice(2);
if (!runs.length || runs.some(name => !/^[a-z0-9-]+$/.test(name))) throw new Error('Pass one or more evaluation run names.');
const directory = path.resolve(process.env.UI_LOOP_OUTPUT_DIR ?? path.join(os.tmpdir(), 'hoop-hub-ui-loop'));
const records = await Promise.all(runs.map(async name => ({ name, ...JSON.parse(await readFile(path.join(directory, name, 'results.json'), 'utf8')) })));
const comparableSettings = record => JSON.stringify({ protocolHash: record.manifest.protocolHash, model: record.manifest.model, viewport: record.manifest.viewport, tasks: record.manifest.taskIds, repeats: record.manifest.repeats, fixtureKind: record.manifest.fixtureKind, maxCompletionRetries: record.manifest.maxCompletionRetries });
const summary = {
  comparisonValid: records.length >= 2 && new Set(records.map(comparableSettings)).size === 1 && records.every(record => record.results.length === record.manifest.taskIds.length && record.results.every(result => result.status === 'completed')),
  measurement: 'Screenshot-model workflow checks using local synthetic data. Exposure is not proof of reading. Draft preparation is not answer generation.',
  runs: records.map(record => {
    const controls = new Map();
    for (const result of record.results) {
      for (const step of result.steps) {
        for (const control of step.controls ?? []) {
          const key = `${control.tag}:${control.name}`;
          const usage = controls.get(key) ?? { tag: control.tag, name: control.name, exposedSteps: 0, interactions: 0, actions: {} };
          usage.exposedSteps++;
          controls.set(key, usage);
        }
        if (step.interactedControl) {
          const control = step.interactedControl;
          const key = `${control.tag}:${control.name}`;
          const usage = controls.get(key) ?? { tag: control.tag, name: control.name, exposedSteps: 0, interactions: 0, actions: {} };
          usage.interactions++;
          usage.actions[step.action.action] = (usage.actions[step.action.action] ?? 0) + 1;
          controls.set(key, usage);
        }
      }
    }
    return {
      name: record.name, manifest: record.manifest,
      attempts: record.results.length,
      verifiedOutcomes: record.results.filter(result => result.success && result.verifiedOutcome).length,
      withoutContinuation: record.results.filter(result => result.success && !result.completionRejections).length,
      infrastructureErrors: record.results.filter(result => result.status !== 'completed').length,
      calls: record.calls,
      recordedUsage: record.usage.reduce((total, entry) => {
        for (const [key, value] of Object.entries(entry.usage ?? {})) if (typeof value === 'number') total[key] = (total[key] ?? 0) + value;
        return total;
      }, {}),
      results: record.results.map(result => ({ id: result.id, outcomeKind: result.outcomeKind, success: result.success, verifiedOutcome: result.verifiedOutcome, actions: result.actions, completionRejections: result.completionRejections ?? 0, status: result.status, blockedWrites: result.blockedWrites, pageErrors: result.pageErrors, error: result.error, trajectory: `${record.name}/${result.id}/session.json`, screenshot: `${record.name}/${result.id}/final.png` })),
      controls: [...controls.values()].sort((left, right) => right.interactions - left.interactions || right.exposedSteps - left.exposedSteps),
    };
  }),
};
await writeFile(path.join(directory, 'evaluation-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ comparisonValid: summary.comparisonValid, runs: summary.runs.map(({ name, attempts, verifiedOutcomes, withoutContinuation, calls, infrastructureErrors }) => ({ name, attempts, verifiedOutcomes, withoutContinuation, calls, infrastructureErrors })) }, null, 2));
