import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/* Isolated readiness fixture helpers */

/** PATH fixtures and a simulated clock belong in a subprocess so other backend tests keep real prerequisites. */
function exerciseReadiness(scenario: 'recover' | 'healthy-cache' | 'still-broken') {
	const directory = mkdtempSync(join(tmpdir(), 'hoop-readiness-'));
	const binaries = join(directory, 'bin'); mkdirSync(binaries);
	const source = `
		import { readFileSync, writeFileSync } from 'node:fs';
		import { join } from 'node:path';
		const binaries = ${JSON.stringify(binaries)};
		const lineBreak = String.fromCharCode(10);
		const executable = (name, available) => writeFileSync(join(binaries, name), [
			'#!/bin/sh', 'echo ' + name + ' >> "$HOOP_HUB_TEST_PROBE_LOG"', 'exit ' + (available ? 0 : 1)
		].join(lineBreak) + lineBreak, { mode: 0o755 });
		executable('ffmpeg', ${scenario === 'healthy-cache'});
		executable('ffprobe', true); executable('node', true);
		const calls = () => readFileSync(process.env.HOOP_HUB_TEST_PROBE_LOG, 'utf8').trim().split(lineBreak).length;
		let now = 1_000_000;
		Date.now = () => now;
		const { readinessChecks } = await import(${JSON.stringify(new URL('./readiness.ts', import.meta.url).href)});
		const { getBetaStore } = await import(${JSON.stringify(new URL('./store.ts', import.meta.url).href)});
		try {
			const first = readinessChecks(), firstCalls = calls();
			executable('ffmpeg', ${scenario === 'recover'});
			now += ${scenario === 'healthy-cache' ? 30_000 : 3_000};
			const second = readinessChecks(), secondCalls = calls();
			const evidence = {
				first: first.map(({name, ok}) => ({name, ok})),
				second: second.map(({name, ok}) => ({name, ok})),
				firstCalls, secondCalls
			};
			if (${scenario === 'healthy-cache'}) {
				now += 31_000;
				evidence.expired = readinessChecks().map(({name, ok}) => ({name, ok}));
				evidence.expiredCalls = calls();
			}
			console.log(JSON.stringify(evidence));
		} finally { getBetaStore().data.close(); }
	`;
	try {
		const result = spawnSync(process.execPath, ['--eval', source], {
			encoding: 'utf8', timeout: 15_000,
			env: {
				...process.env, PATH: binaries + delimiter + process.env.PATH,
				HOOP_HUB_AUTH_MODE: 'invite', HOOP_HUB_DB_PATH: join(directory, 'readiness.sqlite'),
				ORIGIN: 'http://127.0.0.1:4811', OPENAI_API_KEY: 'readiness-fixture-not-a-real-key',
				OPENAI_AGENT_MODEL: 'readiness-fixture-model', HOOP_HUB_DATA_USE: 'public',
				HOOP_HUB_NBA_PUBLIC_DISPLAY_ALLOWED: '1', HOOP_HUB_EXPORT_DIR: join(directory, 'exports'),
				HOOP_HUB_TEST_PROBE_LOG: join(directory, 'probe-calls')
			}
		});
		assert.equal(result.status, 0, result.stderr);
		return JSON.parse(result.stdout.trim()) as {
			first: Array<{ name: string; ok: boolean }>;
			second: Array<{ name: string; ok: boolean }>;
			expired?: Array<{ name: string; ok: boolean }>;
			firstCalls: number; secondCalls: number; expiredCalls?: number;
		};
	} finally { rmSync(directory, { recursive: true, force: true }); }
}

/* End isolated readiness fixture helpers */

test('readiness recovers from a cold failed prerequisite within the rollout polling window', () => {
	const result = exerciseReadiness('recover');
	assert.deepEqual(result.first.filter(check => !check.ok).map(check => check.name), ['video compiler']);
	assert.equal(result.second.every(check => check.ok), true, 'healthy prerequisites must be rechecked before the old sixty-second failure cache expires');
	assert.ok(result.secondCalls > result.firstCalls);
});

test('healthy readiness remains cached for sixty seconds and then detects a broken prerequisite', () => {
	const result = exerciseReadiness('healthy-cache');
	assert.equal(result.first.every(check => check.ok), true);
	assert.equal(result.second.every(check => check.ok), true);
	assert.equal(result.secondCalls, result.firstCalls);
	assert.equal(result.expired?.find(check => check.name === 'video compiler')?.ok, false);
	assert.ok(result.expiredCalls! > result.secondCalls);
});

test('retrying readiness never admits prerequisites that remain broken', () => {
	const result = exerciseReadiness('still-broken');
	assert.equal(result.first.find(check => check.name === 'video compiler')?.ok, false);
	assert.equal(result.second.find(check => check.name === 'video compiler')?.ok, false);
	assert.ok(result.secondCalls > result.firstCalls, 'a failed prerequisite must be checked again without converting failure into success');
});
