import type { DynamicAgentAdapter } from '$lib/server/agent/types';
import { BetaError, getBetaConfig } from './config';
import { currentPrincipal, withPrincipal } from './context';
import { getBetaStore, type BetaStore } from './store';

const MAX_WAITING_REQUESTS = 64;
const MAX_WAIT_MS = 90_000;
const researchWorkers = createWorkPool(() => new BetaError('Research is busy. Try again shortly.', 503, 'research_busy', 10));
const modelWorkers = createWorkPool(() => new BetaError('The answer service is busy. Try again shortly.', 503, 'model_busy', 5));

type ResearchOptions = {
	sessionId?: string;
	signal?: AbortSignal;
	onQueued?: () => void;
};

/** Keep the host responsive under bursts and preserve question order within a conversation. */
export async function runResearch<T>(work: () => T | Promise<T>, options: ResearchOptions = {}, store?: BetaStore): Promise<T> {
	options.signal?.throwIfAborted();
	const principal = currentPrincipal();
	if (!principal || principal.mode === 'local') return work();
	const config = getBetaConfig();
	const key = options.sessionId ? `${principal.userId}:${options.sessionId}` : undefined;
	return researchWorkers.run(config.concurrentResearch, () => {
		if (principal.mode === 'invite' && (config.researchPerDay > 0 || config.researchPerMinute > 0)) {
			consumeResearchQuota(store ?? getBetaStore(), principal.userId, config, Date.now());
		}
		return withPrincipal({ ...principal, runId: crypto.randomUUID() }, work);
	}, { ...options, key });
}

export function admitExport(store?: BetaStore, now = Date.now()): void {
	const principal = currentPrincipal();
	if (principal?.mode !== 'invite') return;
	const limit = getBetaConfig().exportsPerDay;
	if (limit > 0) (store ?? getBetaStore()).consumeCounter(`export-day:${principal.userId}:${utcDay(now)}`, limit, nextDay(now), now);
}

/** Let an admitted question wait for a model call that is still settling after cancellation. */
export function guardModel(model: DynamicAgentAdapter): DynamicAgentAdapter {
	return {
		supportsDirectFinalAnswer: model.supportsDirectFinalAnswer,
		async complete(input) {
			const principal = currentPrincipal();
			if (!principal || principal.mode === 'local') return model.complete(input);
			if (!principal.runId) throw new BetaError('Research admission is required.', 503, 'admission_required');
			return modelWorkers.run(getBetaConfig().concurrentResearch, async () => {
				const started = performance.now();
				try {
					const result = await model.complete(input);
					console.info(JSON.stringify({ event: 'model_completed', requestId: principal.requestId, durationMs: Math.round(performance.now() - started) }));
					return result;
				} catch (error) {
					console.info(JSON.stringify({ event: 'model_incomplete', requestId: principal.requestId, durationMs: Math.round(performance.now() - started) }));
					throw error;
				}
			}, { signal: input.signal });
		}
	};
}

export function usageSummary(store?: BetaStore, now = Date.now()) {
	const principal = currentPrincipal();
	const config = getBetaConfig();
	const day = utcDay(now);
	const researchLimit = principal?.mode === 'invite' ? config.researchPerDay : 0;
	const exportLimit = principal?.mode === 'invite' ? config.exportsPerDay : 0;
	return {
		limited: researchLimit > 0,
		resetsAt: new Date(nextDay(now)).toISOString(),
		research: { used: researchLimit ? (store ?? getBetaStore()).counter(`research-day:${principal?.userId}:${day}`) : 0, limit: researchLimit },
		exports: { used: exportLimit ? (store ?? getBetaStore()).counter(`export-day:${principal?.userId}:${day}`) : 0, limit: exportLimit }
	};
}

/* Worker admission helpers */

type WorkOptions = { key?: string; signal?: AbortSignal; onQueued?: () => void };
type WaitingJob = { key?: string; limit: number; start: () => void };

function createWorkPool(busy: () => BetaError) {
	let active = 0;
	const activeKeys = new Set<string>();
	const waiting: WaitingJob[] = [];
	const canStart = (limit: number, key?: string) => active < limit && (!key || !activeKeys.has(key));
	const reserve = (key?: string) => {
		active++;
		if (key) activeKeys.add(key);
	};

	return {
		async run<T>(limit: number, work: () => T | Promise<T>, { key, signal, onQueued }: WorkOptions): Promise<T> {
			signal?.throwIfAborted();
			if (canStart(limit, key)) reserve(key);
			else {
				if (waiting.length >= MAX_WAITING_REQUESTS) throw busy();
				await new Promise<void>((resolve, reject) => {
					const cleanup = () => {
						clearTimeout(timer);
						signal?.removeEventListener('abort', abort);
					};
					const remove = (reason: unknown) => {
						const index = waiting.indexOf(job);
						if (index < 0) return;
						waiting.splice(index, 1);
						cleanup();
						reject(reason);
					};
					const abort = () => remove(signal?.reason);
					const timer = setTimeout(() => remove(busy()), MAX_WAIT_MS);
					const job = { limit, key, start() { cleanup(); reserve(key); resolve(); } };
					waiting.push(job);
					signal?.addEventListener('abort', abort, { once: true });
					try { onQueued?.(); } catch (error) { remove(error); }
				});
			}

			try {
				signal?.throwIfAborted();
				return await work();
			} finally {
				active--;
				if (key) activeKeys.delete(key);
				// An active conversation can block its own follow-ups while other visitors use free workers.
				for (let index = 0; index < waiting.length && active < limit;) {
					const next = waiting[index];
					if (canStart(next.limit, next.key)) {
						waiting.splice(index, 1);
						next.start();
					} else index++;
				}
			}
		}
	};
}

/* End worker admission helpers */

/* UTC quota window helpers */

function consumeResearchQuota(store: BetaStore, userId: string, config: ReturnType<typeof getBetaConfig>, now: number) {
	const minute = Math.floor(now / 60_000);
	store.db.transaction(() => {
		if (config.researchPerMinute > 0) {
			store.consumeCounter(`research-minute:${userId}:${minute}`, config.researchPerMinute, (minute + 1) * 60_000, now);
		}
		if (config.researchPerDay > 0) {
			store.consumeCounter(`research-day:${userId}:${utcDay(now)}`, config.researchPerDay, nextDay(now), now);
		}
	}).immediate();
}

function utcDay(now: number): string { return new Date(now).toISOString().slice(0, 10); }
function nextDay(now: number): number { return (Math.floor(now / 86_400_000) + 1) * 86_400_000; }

/* End UTC quota window helpers */
