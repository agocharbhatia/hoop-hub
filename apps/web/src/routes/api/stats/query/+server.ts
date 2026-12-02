import { runResearch } from '$lib/server/beta/limits';
import { BetaError } from '$lib/server/beta/config';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { executeSemanticQuery, validateSemanticQueryRequest } from '$lib/server/semantic/query-service';
import { fetchStatsEndpointWithCache } from '$lib/server/data/adapters/stats-endpoint-client';
import { resolveLatestStartedNbaSeason } from '$lib/server/season-intent';

let testNow: Date | undefined;

/** Pins dated NBA fixtures without changing the production route's current-date behavior. */
export function _setStatsQueryNowForTests(now: Date | null): void {
	testNow = now ?? undefined;
}

export const POST: RequestHandler = async ({ request }) => {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON body.' }, { status: 400 });
	}

	const parsed = validateSemanticQueryRequest(body, { allowPlayerSeasonHistory: true });
	if (!parsed.ok) {
		return json({ error: parsed.error }, { status: 400 });
	}

	try {
		const result = await runResearch(() => {
			const now = testNow ?? new Date();
			const season = parsed.value.query.filters.season;
			const archivedFetcher = season && season < resolveLatestStartedNbaSeason(now)
				? (endpointRequest: Parameters<typeof fetchStatsEndpointWithCache>[0]) =>
					fetchStatsEndpointWithCache({ ...endpointRequest, signal: request.signal })
				: undefined;
			return executeSemanticQuery(parsed.value, now, archivedFetcher);
		}, { signal: request.signal });
		return json(result, { status: 200 });
	} catch (error) {
		if (error instanceof BetaError) return json({ error: error.message, code: error.code }, { status: error.status, headers: error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {} });
		if (request.signal.aborted) return new Response(null, { status: 499 });
		console.error('Unexpected semantic query handler error.');
		return json({ error: 'Internal server error.' }, { status: 500 });
	}
};
