import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DataStore } from '$lib/server/data/store/data-store';
import { currentPrincipal, withPrincipal, type ResearchPrincipal } from './context';
import { admitExport, guardModel, runResearch, usageSummary } from './limits';
import { BetaStore } from './store';

/* Admission fixture helpers */

const principal: ResearchPrincipal = { userId: 'limited-user', name: 'Tester', email: 'test@example.com', mode: 'invite' };
const visitor: ResearchPrincipal = { ...principal, mode: 'public' };
const settings = {
	HOOP_HUB_RESEARCH_PER_DAY: '2',
	HOOP_HUB_RESEARCH_PER_MINUTE: '5',
	HOOP_HUB_CONCURRENT_RESEARCH: '1',
	HOOP_HUB_EXPORTS_PER_DAY: '3',
	HOOP_HUB_QUERY_BUDGET_USD: '0.15',
	HOOP_HUB_USER_DAILY_BUDGET_USD: '0.5',
	HOOP_HUB_DAILY_BUDGET_USD: '0.000001'
};

async function withSettings(work: () => unknown) {
	const prior = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
	Object.assign(process.env, settings);
	try { await work(); }
	finally {
		for (const [key, value] of Object.entries(prior)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

/* End admission fixture helpers */

test('a public burst completes across visitors and the same visitor regardless of configured quotas', async () => withSettings(async () => {
	process.env.HOOP_HUB_CONCURRENT_RESEARCH = '4';
	let active = 0;
	let peak = 0;
	const batchStarted = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const requests = Array.from({ length: 40 }, (_, index) => withPrincipal(index < 32 ? visitor : { ...visitor, userId: `visitor-${index}` }, () =>
		runResearch(async () => {
			peak = Math.max(peak, ++active);
			if (active === 4) batchStarted.resolve();
			try {
				await finish.promise;
				assert.equal(currentPrincipal()?.userId, index < 32 ? visitor.userId : `visitor-${index}`);
				return currentPrincipal()?.runId;
			} finally { active--; }
		})
	));
	await batchStarted.promise;
	finish.resolve();
	assert.equal(new Set(await Promise.all(requests)).size, requests.length);
	assert.equal(peak, 4);
	withPrincipal(visitor, () => {
		for (let index = 0; index < 10; index++) admitExport();
		assert.equal(usageSummary().limited, false);
		assert.deepEqual(usageSummary().exports, { used: 0, limit: 0 });
	});
}));

test('configured invite quotas count executed requests and release the worker after rejection', async () => withSettings(async () => {
	const data = new DataStore({ dbPath: ':memory:' });
	const store = new BetaStore(data);
	try {
		await withPrincipal(principal, async () => {
			await runResearch(() => 'first', {}, store);
			await runResearch(() => 'second', {}, store);
			await assert.rejects(runResearch(() => assert.fail('Quota must be checked before execution'), {}, store), /reached this limit/);
			assert.equal(usageSummary(store).research.used, 2);
		});
		await withPrincipal(visitor, () => runResearch(() => 'public', {}, store));
	} finally { data.close(); }
}));

test('follow-ups on the same conversation wait in order while other conversations can run', async () => withSettings(async () => {
	process.env.HOOP_HUB_CONCURRENT_RESEARCH = '2';
	const finish = Promise.withResolvers<void>();
	const order: string[] = [];
	const first = withPrincipal(visitor, () => runResearch(() => finish.promise, { sessionId: 'one' }));
	await withPrincipal(visitor, async () => {
		const followUps = ['second', 'third'].map((message) => runResearch(() => order.push(message), { sessionId: 'one' }));
		await runResearch(() => order.push('different chat'), { sessionId: 'two' });
		assert.deepEqual(order, ['different chat']);
		finish.resolve();
		await Promise.all([first, ...followUps]);
		assert.deepEqual(order, ['different chat', 'second', 'third']);
	});
}));

test('cancellation removes queued work and a settled failure releases its slot to the next visitor', async () => withSettings(async () => {
	const finish = Promise.withResolvers<void>();
	const disconnected = new AbortController();
	await withPrincipal(visitor, async () => {
		const first = runResearch(() => finish.promise);
		const cancelled = runResearch(() => assert.fail('A disconnected request must never start'), { signal: disconnected.signal });
		const next = runResearch(() => 'next');
		const failure = assert.rejects(first, /source failed/);
		disconnected.abort();
		await assert.rejects(cancelled, { name: 'AbortError' });
		finish.reject(new Error('source failed'));
		await failure;
		assert.equal(await next, 'next');
	});
}));

test('a full waiting queue sheds excess work and cancellation immediately reopens capacity', async () => withSettings(async () => {
	const finish = Promise.withResolvers<void>();
	const disconnected = new AbortController();
	await withPrincipal(visitor, async () => {
		const first = runResearch(() => finish.promise);
		const queued = Array.from({ length: 64 }, () => runResearch(() => undefined, { signal: disconnected.signal }));
		const settled = Promise.allSettled(queued);
		await assert.rejects(runResearch(() => assert.fail('Overflow must never start')), { status: 503, code: 'research_busy' });
		disconnected.abort();
		assert.ok((await settled).every((result) => result.status === 'rejected'));
		const next = runResearch(() => 'next');
		finish.resolve();
		await first;
		assert.equal(await next, 'next');
	});
}));

test('model work waits for an outstanding call to settle and admits a new call afterward', async () => withSettings(async () => {
	let calls = 0;
	const finish = Promise.withResolvers<void>();
	const model = guardModel({ async complete() {
		calls++;
		await finish.promise;
		return { content: 'ok', toolCalls: [] };
	} });
	await withPrincipal({ ...principal, runId: 'run-one' }, async () => {
		const first = model.complete({ messages: [] });
		const second = model.complete({ messages: [] });
		assert.equal(calls, 1);
		finish.resolve();
		await Promise.all([first, second]);
		assert.equal(calls, 2);
	});
}));

test('failed model calls release permits and dollar settings do not block later calls', async () => withSettings(async () => {
	let calls = 0;
	const usage = { inputTokens: 1000000, outputTokens: 1000000, totalTokens: 2000000 };
	const model = guardModel({ async complete() {
		if (++calls === 1) throw new Error('Network failure');
		return { content: 'ok', toolCalls: [], usage };
	} });
	await withPrincipal({ ...principal, runId: 'run-one' }, async () => {
		await assert.rejects(model.complete({ messages: [] }), /Network failure/);
		assert.deepEqual((await model.complete({ messages: [] })).usage, usage);
		await model.complete({ messages: [] });
		assert.equal(calls, 3);
	});
}));

test('deployed model calls still require a research run', async () => withSettings(async () => {
	const model = guardModel({ complete: async () => ({ content: 'ok', toolCalls: [] }) });
	await withPrincipal(principal, () => assert.rejects(model.complete({ messages: [] }), /admission/));
	await withPrincipal({ ...principal, runId: 'run-one' }, async () => assert.equal((await model.complete({ messages: [] })).content, 'ok'));
}));
