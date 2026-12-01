import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { QueryAnswerAgentToolResult, QueryAnswerResponse } from '$lib/contracts/answer-response';
import type { DynamicAgentQueryTraceResponse } from '$lib/contracts/query-trace';
import { normalizeEndpointParams } from '$lib/server/data/adapters';
import { getEndpointCatalogEntry } from '$lib/server/data/catalog';
import type { EndpointFetchResult, StatsEndpointFetcher } from '$lib/server/data/adapters/stats-endpoint-client';
import { createDynamicQueryAgent } from '$lib/server/agent/service';
import type {
	DynamicAgentAdapter,
	DynamicAgentCompletionInput,
	DynamicAgentModelResponse,
	DynamicAgentPlayerDirectory,
	DynamicAgentTeamDirectory
} from '$lib/server/agent/types';
import { buildRawEndpointCacheKey, getDataStore, resetDataStoreForTests, stableStringify } from '$lib/server/data/store';
import { buildLeagueWidePlayerRankingRequest } from '$lib/server/nightly/current-season';
import {
	POST,
	_setDefaultDynamicAgentFactoryForTests,
	_setQueryRouteDependenciesForTests
} from '../../routes/api/query/+server';
import { GET } from '../../routes/api/query-trace/[traceId]/+server';

type ScriptedModel = DynamicAgentAdapter & {
	inputs: DynamicAgentCompletionInput[];
};

const ORIGINAL_DB_PATH = process.env.HOOP_HUB_DB_PATH;
const ORIGINAL_LIVE_FETCH = process.env.HOOP_HUB_ENABLE_LIVE_NBA;

/* Helper functions */

function createPostEvent(body: BodyInit): Parameters<typeof POST>[0] {
	return {
		request: new Request('http://localhost/api/query', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body
		})
	} as Parameters<typeof POST>[0];
}

function createTraceEvent(traceId: string): Parameters<typeof GET>[0] {
	return {
		params: {
			traceId
		}
	} as Parameters<typeof GET>[0];
}

async function parseJson(response: Response): Promise<unknown> {
	return response.json();
}

function createScriptedModel(responses: DynamicAgentModelResponse[]): ScriptedModel {
	const inputs: DynamicAgentCompletionInput[] = [];

	return {
		inputs,
		async complete(input) {
			inputs.push(input);
			const response = responses.shift();
			if (!response) {
				throw new Error('No scripted model response left.');
			}
			return response;
		}
	};
}

function toolCall(id: string, name: string, args: Record<string, unknown>): DynamicAgentModelResponse {
	return {
		content: null,
		toolCalls: [
			{
				id,
				name,
				arguments: JSON.stringify(args)
			}
		]
	};
}

function emptyAssistantTurn(): DynamicAgentModelResponse {
	return {
		content: null,
		toolCalls: []
	};
}

function finalResponse(payload: unknown): DynamicAgentModelResponse {
	return {
		content: JSON.stringify(payload),
		toolCalls: []
	};
}

function buildEndpointResult(overrides: Partial<EndpointFetchResult> = {}): EndpointFetchResult {
	return {
		endpointId: 'playerdashptshots',
		payload: {
			resultSets: [
				{
					name: 'Overall',
					headers: ['PLAYER_ID', 'PLAYER_NAME', 'SHOT_TYPE', 'FG_PCT', 'FGA_FREQUENCY'],
					rowSet: [['1630173', 'Scottie Barnes', 'Pull Up Mid-Range', 0.474, 0.112]]
				}
			]
		},
		cacheStatus: 'miss',
		sourceStatus: 'ok',
		latencyMs: 8,
		stale: false,
		isProvisional: true,
		parserVersion: 'v1',
		...overrides
	};
}

function createFakePlayerDirectory(): DynamicAgentPlayerDirectory {
	return {
		ensureAvailable() {
			return { ok: true };
		},
		findByNameOrAlias(name) {
			if (name !== 'Scottie Barnes') {
				return [];
			}

			return [
				{
					playerId: '1630173',
					canonicalName: 'Scottie Barnes',
					normalizedName: 'scottie barnes',
					teamId: '1610612761',
					snapshotVersion: 'test',
					importedAt: '2026-01-01T00:00:00.000Z'
				}
			];
		}
	};
}

function createFakeTeamDirectory(): DynamicAgentTeamDirectory {
	return {
		findByNameOrAlias() {
			return [];
		}
	};
}

function createAgentWithModel(
	model: DynamicAgentAdapter,
	endpointFetcher: StatsEndpointFetcher,
	options: { now?: () => Date; playerDirectory?: DynamicAgentPlayerDirectory } = {}
) {
	return createDynamicQueryAgent({
		model,
		endpointFetcher,
		playerDirectory: options.playerDirectory ?? createFakePlayerDirectory(),
		teamDirectory: createFakeTeamDirectory(),
		...(options.now ? { now: options.now } : {})
	});
}

function createRegressionPlayerDirectory(): DynamicAgentPlayerDirectory {
	const players = [
		{ playerId: '1630567', canonicalName: 'Scottie Barnes', normalizedName: 'scottie barnes', teamId: '1610612761' },
		{ playerId: '202695', canonicalName: 'Kawhi Leonard', normalizedName: 'kawhi leonard', teamId: '1610612746' }
	];
	return {
		ensureAvailable: () => ({ ok: true }),
		findByNameOrAlias(name) {
			return players.filter((player) => player.canonicalName.toLowerCase() === name.toLowerCase()).map((player) => ({
				...player, snapshotVersion: 'regression-test', importedAt: '2026-11-30T00:00:00.000Z'
			}));
		}
	};
}

function seedStaleCurrentSeasonPlayerStats(now: Date) {
	const request = buildLeagueWidePlayerRankingRequest('2026-27', 'Regular Season');
	const params = normalizeEndpointParams(request.endpointId, request.params);
	const endpoint = getEndpointCatalogEntry(request.endpointId);
	assert.ok(endpoint, 'The league-wide player stats endpoint must be registered.');
	const snapshotDate = now.toISOString().slice(0, 10);
	const paramsJson = stableStringify(params);
	const payload = {
		resultSets: [{
			name: 'LeagueDashPlayerStats',
			headers: ['PLAYER_ID', 'PLAYER_NAME', 'TEAM_ID', 'GP', 'MIN', 'PTS', 'REB', 'AST', 'FG_PCT'],
			rowSet: [['1630567', 'Scottie Barnes', 1610612761, 14, 34.7, 26.6, 6.8, 4.9, 0.503]]
		}]
	};
	getDataStore().putRawEndpointCache({
		cacheKey: buildRawEndpointCacheKey({ endpointId: request.endpointId, params, parserVersion: endpoint.parserVersion, snapshotDate }),
		endpointId: request.endpointId,
		paramsJson,
		payloadJson: JSON.stringify(payload),
		fetchedAt: `${snapshotDate}T08:00:00.000Z`,
		expiresAt: `${snapshotDate}T09:00:00.000Z`,
		snapshotDate,
		parserVersion: endpoint.parserVersion,
		isProvisional: false
	});
}

describe('POST /api/query', () => {
	const originalConsoleError = console.error;

	beforeEach(() => {
		console.error = () => {};
		process.env.HOOP_HUB_DB_PATH = ':memory:';
		process.env.HOOP_HUB_ENABLE_LIVE_NBA = '0';
		resetDataStoreForTests();
	});

	afterEach(() => {
		console.error = originalConsoleError;
		_setQueryRouteDependenciesForTests(null);
		_setDefaultDynamicAgentFactoryForTests(null);
		resetDataStoreForTests();
		process.env.HOOP_HUB_DB_PATH = ORIGINAL_DB_PATH;
		process.env.HOOP_HUB_ENABLE_LIVE_NBA = ORIGINAL_LIVE_FETCH;
	});

	test('returns an answer-first payload from the injected dynamic agent', async () => {
		let receivedQuestion = '';
		_setQueryRouteDependenciesForTests({
			async answerQuestion(question) {
				receivedQuestion = question;
				return {
					status: 'ok',
					answer: 'Tyrese Haliburton led the sample answer.',
					artifacts: [],
					toolResults: [],
					citations: [],
					warnings: [],
					traceId: 'trace-dynamic-test'
				};
			}
		});

		const response = await POST(
			createPostEvent(
				JSON.stringify({
					question: '  Who led the league in assists? '
				})
			)
		);
		const payload = (await parseJson(response)) as QueryAnswerResponse;

		assert.equal(response.status, 200);
		assert.equal(receivedQuestion, 'Who led the league in assists?');
		assert.equal(payload.status, 'ok');
		assert.equal(payload.answer, 'Tyrese Haliburton led the sample answer.');
		assert.equal(payload.traceId, 'trace-dynamic-test');
	});

	test('returns 400 for invalid request bodies', async () => {
		const invalidJsonResponse = await POST(createPostEvent('{invalid-json'));
		const invalidJsonPayload = (await parseJson(invalidJsonResponse)) as { error: string };

		assert.equal(invalidJsonResponse.status, 400);
		assert.equal(invalidJsonPayload.error, 'Invalid JSON body.');

		const invalidSchemaResponse = await POST(
			createPostEvent(
				JSON.stringify({
					question: '   '
				})
			)
		);
		const invalidSchemaPayload = (await parseJson(invalidSchemaResponse)) as { error: string };

		assert.equal(invalidSchemaResponse.status, 400);
		assert.match(invalidSchemaPayload.error, /question is required/i);
	});

	test('returns 500 when the dynamic engine crashes', async () => {
		_setQueryRouteDependenciesForTests({
			async answerQuestion() {
				throw new Error('engine exploded');
			}
		});

		const response = await POST(
			createPostEvent(
				JSON.stringify({
					question: 'Who led the league in assists?'
				})
			)
		);
		const payload = (await parseJson(response)) as { error: string };

		assert.equal(response.status, 500);
		assert.equal(payload.error, 'Internal server error.');
	});

	test('persists dynamic agent traces retrievable by trace route', async () => {
		const model = createScriptedModel([
			toolCall('endpoint-1', 'call_nba_stats_endpoint', {
				endpointId: 'playerdashptshots',
				params: {
					PlayerID: '1630173'
				}
			}),
			emptyAssistantTurn(),
			finalResponse({
				answer: 'Scottie Barnes is at 47.4% in the fetched row.',
				artifacts: [],
				warnings: []
			})
		]);
		const agent = createAgentWithModel(model, async () => buildEndpointResult());
		_setQueryRouteDependenciesForTests({
			answerQuestion: agent.answerQuestion
		});

		const queryResponse = await POST(
			createPostEvent(
				JSON.stringify({
					question: 'Show Scottie Barnes pull-up shooting'
				})
			)
		);
		const queryPayload = (await parseJson(queryResponse)) as QueryAnswerResponse;
		const traceResponse = await GET(createTraceEvent(queryPayload.traceId));
		const tracePayload = (await parseJson(traceResponse)) as DynamicAgentQueryTraceResponse;

		assert.equal(queryResponse.status, 200);
		assert.equal(traceResponse.status, 200);
		assert.equal(tracePayload.runtime, 'dynamic_agent');
		assert.equal(tracePayload.traceId, queryPayload.traceId);
		assert.equal(tracePayload.toolCalls.length, 1);
		assert.equal(tracePayload.toolCalls[0]?.toolName, 'call_nba_stats_endpoint');
		assert.deepEqual(tracePayload.modelUsage, {
			calls: 3,
			inputTokens: 0,
			outputTokens: 0,
			totalTokens: 0,
			cachedInputTokens: 0,
			cacheWriteInputTokens: 0
		});
		assert.equal(tracePayload.sourceCalls[0]?.endpointId, 'playerdashptshots');
		assert.equal(tracePayload.cache.misses, 1);
	});

	test('answers a Scottie Barnes pull-up mid-range fg% question through player resolution and endpoint fetch', async () => {
		const model = createScriptedModel([
			toolCall('players-1', 'resolve_players', { names: ['Scottie Barnes'] }),
			toolCall('endpoint-1', 'call_nba_stats_endpoint', {
				endpointId: 'playerdashptshots',
				params: {
					PlayerID: '1630173',
					Season: '2025-26'
				}
			}),
			emptyAssistantTurn(),
			finalResponse({
				answer: 'Assuming 2025-26 Regular Season rows, Scottie Barnes is 47.4% on pull-up mid-range attempts in the fetched playerdashptshots data.',
				artifacts: [
					{
						type: 'table',
						shape: 'table',
						columns: ['PLAYER_NAME', 'SHOT_TYPE', 'FG_PCT'],
						rows: [
							{
								PLAYER_NAME: 'Scottie Barnes',
								SHOT_TYPE: 'Pull Up Mid-Range',
								FG_PCT: 0.474
							}
						]
					}
				],
				warnings: []
			})
		]);
		let endpointRequest: Parameters<StatsEndpointFetcher>[0] | null = null;
		const endpointFetcher: StatsEndpointFetcher = async (request) => {
			endpointRequest = { endpointId: request.endpointId, params: request.params };
			return buildEndpointResult();
		};
		const agent = createAgentWithModel(model, endpointFetcher);
		_setQueryRouteDependenciesForTests({
			answerQuestion: agent.answerQuestion
		});

		const response = await POST(
			createPostEvent(
				JSON.stringify({
					question: 'show me Scottie Barnes pull up mid range fg%'
				})
			)
		);
		const payload = (await parseJson(response)) as QueryAnswerResponse;

		assert.equal(response.status, 200);
		assert.equal(payload.status, 'ok');
		assert.match(payload.answer, /Scottie Barnes/i);
		assert.match(payload.answer, /47\.4%/);
		assert.deepEqual(endpointRequest, {
			endpointId: 'playerdashptshots',
			params: {
				PlayerID: '1630173',
				Season: '2025-26'
			}
		});
		assert.deepEqual(
			payload.toolResults.map((toolResult) => toolResult.toolName),
			['resolve_players', 'call_nba_stats_endpoint']
		);
		assert.equal(payload.artifacts[0]?.type, 'table');
	});

	test('returns Scottie Barnes current-season stats from the verified semantic row through /api/query', async () => {
		const now = new Date('2026-11-30T10:00:00.000Z');
		seedStaleCurrentSeasonPlayerStats(now);
		const model = createScriptedModel([
			toolCall('resolve-scottie', 'resolve_players', { names: ['Scottie Barnes'] }),
			toolCall('scottie-stats', 'execute_semantic_query', {
				query: {
					operation: 'lookup', entity: 'player', subject: { ids: ['1630567'] },
					metrics: ['pts', 'reb', 'ast', 'gp', 'min', 'fg_pct'],
					filters: { season: '2026-27', seasonType: 'Regular Season' }, outputMode: 'table'
				}
			}),
			finalResponse({ answer: 'Scottie Barnes has 99 points and 99 rebounds per game.', artifacts: [{ type: 'table', shape: 'table', columns: [], rows: [] }], warnings: [] })
		]);
		const agent = createAgentWithModel(model, async () => {
			assert.fail('Semantic lookup must use the seeded cache and must not call the live endpoint fetcher.');
		}, { now: () => now, playerDirectory: createRegressionPlayerDirectory() });
		_setQueryRouteDependenciesForTests({ answerQuestion: agent.answerQuestion });

		const response = await POST(createPostEvent(JSON.stringify({ question: 'Scottie Barnes stats this season' })));
		const payload = (await parseJson(response)) as QueryAnswerResponse;
		const traceResponse = await GET(createTraceEvent(payload.traceId));
		const trace = (await parseJson(traceResponse)) as DynamicAgentQueryTraceResponse;
		const semanticTool = payload.toolResults.find((result) => result.toolName === 'execute_semantic_query') as QueryAnswerAgentToolResult | undefined;

		assert.equal(response.status, 200);
		assert.equal(payload.status, 'ok');
		assert.match(payload.answer, /Scottie Barnes — 2026-27 Regular Season/);
		assert.match(payload.answer, /26\.6 PPG, 6\.8 RPG, 4\.9 APG, 14 GP, 34\.7 MPG, 50\.3% FG/);
		assert.doesNotMatch(payload.answer, /99/);
		assert.ok(payload.warnings.some((warning) => warning.code === 'stale_source_data'));
		assert.equal(semanticTool?.response.ok, true);
		assert.equal((semanticTool?.request.query as { filters: { season: string | null } }).filters.season, '2026-27');
		assert.equal(trace.sourceCalls[0]?.stale, true);
		assert.equal(trace.sourceCalls[0]?.cacheStatus, 'stale_hit');
	});

	test('reports returned but unmatchable Kawhi video links through /api/query', async () => {
		const model = createScriptedModel([
			toolCall('resolve-kawhi', 'resolve_players', { names: ['Kawhi Leonard'] }),
			toolCall('kawhi-clips', 'find_video_clips', {
				playerId: '202695', season: '2025-26', seasonType: 'Regular Season', eventType: 'custom_shot',
				customShot: { result: 'made', shotValue: 3, actionFamily: 'pull_up' }
			}),
			finalResponse({ answer: 'The NBA did not return video links.', artifacts: [], warnings: [] })
		]);
		const gamebookGameId = '0022500952';
		const otherShotGameId = '0022500001';
		const shotPayload = { resultSets: [{ name: 'Shot_Chart_Detail', headers: [
			'GAME_ID', 'GAME_EVENT_ID', 'PLAYER_ID', 'GAME_DATE', 'SHOT_MADE_FLAG', 'SHOT_TYPE', 'ACTION_TYPE', 'SHOT_DISTANCE', 'LOC_X', 'LOC_Y'
		], rowSet: Array.from({ length: 64 }, (_, index) => {
			// The NBA game book confirms these two makes in this game. It does not publish GAME_EVENT_ID,
			// so the event IDs below are fixture keys and do not claim to identify playable media.
			if (index === 0) return [gamebookGameId, '1', '202695', '20260311', 1, '3PT Field Goal', 'Pullup Jump Shot', 27, 20, 200];
			if (index === 1) return [gamebookGameId, '2', '202695', '20260311', 1, '3PT Field Goal', 'FB Running Pullup Shot', 25, 18, 205];
			return [otherShotGameId, String(index + 1), '202695', '20251101', 1, '3PT Field Goal', 'Pullup Jump Shot', 24, 20, 200];
		}) }] };
		// This is an actual NBA media URL already present in the local Kawhi 2025-26 cache; its event is unrelated to the filtered fixture rows.
		const unrelatedGameId = '0022500027';
		const videoPayload = { resultSets: {
			Meta: { videoUrls: [{ murl: 'https://videos.nba.com/nba/pbp/media/2025/10/31/0022500027/18/6a9083a3-0a5c-a758-fea6-a1daa5d90e08_960x540.mp4' }] },
			playlist: [{ gi: unrelatedGameId, ei: '18', y: 2025, m: 10, d: 31, dsc: "Leonard 11' Running Jump Shot (2 PTS) (Harden 1 AST)" }]
		} };
		const endpointFetcher: StatsEndpointFetcher = async ({ endpointId }) => ({
			endpointId,
			payload: endpointId === 'shotchartdetail' ? shotPayload : videoPayload,
			cacheStatus: 'miss', sourceStatus: 'ok', latencyMs: 1, stale: false, isProvisional: false, parserVersion: 'v1'
		});
		const agent = createAgentWithModel(model, endpointFetcher, { playerDirectory: createRegressionPlayerDirectory() });
		_setQueryRouteDependenciesForTests({ answerQuestion: agent.answerQuestion });

		const response = await POST(createPostEvent(JSON.stringify({ question: 'Kawhi Leonard pull-up three-point makes 2025-26' })));
		const payload = (await parseJson(response)) as QueryAnswerResponse;
		const clipResult = payload.toolResults.find((result) => result.toolName === 'find_video_clips') as QueryAnswerAgentToolResult | undefined;
		const playlist = payload.artifacts.find((artifact) => artifact.type === 'video_playlist');
		const shotChart = payload.artifacts.find((artifact) => artifact.type === 'shot_chart');

		assert.equal(response.status, 200);
		assert.equal(payload.status, 'coverage_gap');
		assert.match(payload.answer, /64 matching plays for Kawhi Leonard/);
		assert.match(payload.answer, /NBA returned video links, but I could not match them/);
		assert.doesNotMatch(payload.answer, /NBA did not return video links/);
		assert.equal(clipResult?.response.ok, true);
		assert.equal((clipResult?.response.data as { matchingShotEventCount: number }).matchingShotEventCount, 64);
		assert.equal((clipResult?.response.data as { videoAvailability: string }).videoAvailability, 'association_failed');
		assert.equal(playlist?.type === 'video_playlist' ? playlist.clips.length : -1, 0);
		assert.equal(playlist?.type === 'video_playlist' ? playlist.coverage?.videoAvailability : null, 'association_failed');
		assert.equal(shotChart?.type === 'shot_chart' ? shotChart.shots.length : -1, 64);
		assert.deepEqual(shotChart?.type === 'shot_chart' ? shotChart.shots.filter((shot) => shot.gameId === gamebookGameId).map((shot) => shot.label) : [], ['Pullup Jump Shot', 'FB Running Pullup Shot']);
		assert.match(payload.warnings[0]?.message ?? '', /returned video links.*could not match/);
	});
});
