<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { browser } from '$app/environment';
	import { afterNavigate, beforeNavigate, goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { createWorkspaceDrafts, isQuestionDraft, type WorkspaceDrafts } from '$lib/client/workspace-drafts';
	import { researchDisplayTitle } from '$lib/presentation/research-title';
	import type { PageData } from './$types';
	import AnswerFeedback from '$lib/components/research/AnswerFeedback.svelte';
	import ResearchStart from '$lib/components/research/ResearchStart.svelte';
	import ResearchTitle from '$lib/components/research/ResearchTitle.svelte';
	import ThemeToggle from '$lib/components/ThemeToggle.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Textarea } from '$lib/components/ui/textarea';
	let { data }: { data: PageData } = $props();
	let usage = $state<{ limited: boolean; research: { used: number; limit: number }; resetsAt: string }>();
	import { IconArrowUp, IconBallBasketball, IconPlus, IconHistory, IconPlayerStop } from '$lib/components/icons';
	import ResearchResult from '$lib/components/research/ResearchResult.svelte';
	import ResearchProgress from '$lib/components/research/ResearchProgress.svelte';
	import ResearchSidebar from '$lib/components/research/ResearchSidebar.svelte';
	import type { QueryAnswerArtifact, QueryAnswerResponse } from '$lib/contracts/answer-response';
	import type { QueryProgress } from '$lib/contracts/query-progress';
	import type { ResearchRefineRequest } from '$lib/contracts/research-views';
	import type { SavedResearchDetail, SavedResearchList, SavedResearchSummary } from '$lib/contracts/research-contract';
	import { getAssistantMessageContent } from '$lib/presentation/query-response';
	import { consumeQueryStream, reconcileArtifactSnapshot } from '$lib/presentation/query-stream';

	type Message = { id: string; role: 'user' | 'assistant'; content: string; phase?: 'running' | 'complete' | 'stopped' | 'error'; question?: string; requestSessionId?: string; refinement?: ResearchRefineRequest; data?: QueryAnswerResponse };
	let messages = $state<Message[]>([]);
	let input = $state('');
	let sessionId = $state<string | undefined>();
	let isLoading = $state(false);
	let inputElement = $state<HTMLTextAreaElement | null>(null);
	let bottom = $state<HTMLDivElement>();
	let savedSessions = $state<SavedResearchSummary[]>([]);
	let historyLoading = $state(false);
	let detailLoading = $state(false);
	let historyMutating = $state(false);
	let historyError = $state('');
	let pageError = $state('');
	let nextCursor = $state<string | undefined>();
	let historyOpen = $state(false);
	let historySearch = $state('');
	let openedTitle = $state<string | undefined>();
	let mounted = $state(false);
	let draftAvailable = $state(true);
	let drafts: WorkspaceDrafts | undefined;
	const scrollPositions = new Map<string, number>();
	let progress = $state<QueryProgress>({ stage: 'planning', message: 'Reading your question', completedTools: 0, elapsedMs: 0 });
	let startedAt = $state(0);
	let lastUpdateAt = $state(0);
	let stageStartedAt = $state(0);
	let clock = $state(0);
	let activeRequest: AbortController | undefined;
	let historyRequest: AbortController | undefined;
	let historyRefreshQueued = false;
	let historyVersion = 0;
	const workspaceBusy = $derived(isLoading || detailLoading || historyMutating);
	const elapsedMs = $derived(Math.max(clock - startedAt, progress.elapsedMs + clock - lastUpdateAt));
	const selectedTitle = $derived(savedSessions.find((session) => session.sessionId === sessionId)?.title ?? openedTitle);
	const suggestions = $derived([
		{ label: 'Compare 3-point shooters', text: 'Compare three-point volume and efficiency across NBA players in 2025-26, with at least 200 attempts. Show the scatterplot and qualified ranking.' },
		{ label: 'Kawhi’s pull-up threes', text: 'Show all Kawhi Leonard pull-up three-point makes in 2025-26, with clips and a shot chart.' },
		{ label: 'Curry’s shot map', text: 'Map Stephen Curry’s 2025-26 shots by zone. Show volume and field-goal percentage.' },
		{ label: 'Recent form', text: 'Chart Nikola Jokić’s rebounds over his final ten games of 2025-26. Compare the first five with the last five.' },
		{ label: 'Player comparison', text: 'Compare Luka Dončić and Shai Gilgeous-Alexander’s scoring over their final ten games of 2025-26, with charts.' },
		{ label: 'Defensive matchups', text: 'Who shot the lowest FG% against Scottie Barnes in 2025-26? Rank five players with at least 10 attempts and 25 partial possessions.' },
		{ label: 'League leaders', text: 'Rank the top ten players by three-point percentage in 2025-26, with at least 100 attempts.' },
		...(data.possessionAnalytics ? [
			{ label: 'On / off impact', text: 'Compare Toronto’s offensive, defensive and net ratings with Scottie Barnes on and off the court in 2025-26.' },
			{ label: 'Lineup rankings', text: 'Rank Toronto’s top five lineups by net rating in 2025-26, with at least 100 offensive and defensive possessions.' }
		] : [])
	]);

	onMount(() => {
		try { drafts = createWorkspaceDrafts(sessionStorage, data.user?.email ?? 'local'); } catch { draftAvailable = false; }
		input = drafts?.read('question:new', isQuestionDraft) ?? '';
		mounted = true; void loadHistory(); void refreshUsage();
	});
	afterNavigate(({ type }) => {
		if (!mounted) return;
		const requested = page.url.searchParams.get('research') ?? undefined;
		if (requested === sessionId) return;
		if (requested && /^[0-9a-f-]{36}$/i.test(requested)) void openResearch(requested, type === 'popstate');
		else if (!requested) { persistQuestion(); messages = []; sessionId = undefined; openedTitle = undefined; input = drafts?.read('question:new', isQuestionDraft) ?? ''; pageError = ''; }
		else pageError = 'This research link is invalid. Open a saved question or start new research.';
	});
	beforeNavigate((navigation) => {
		scrollPositions.set(sessionId ?? 'new', window.scrollY);
		drafts?.write(`scroll:${sessionId ?? 'new'}`, window.scrollY);
		const stored = persistQuestion();
		if (isLoading || input.trim() && !stored) {
			if (navigation.willUnload || !window.confirm(isLoading ? 'Leave this research? The current request will stop.' : 'Your draft could not be stored. Leave and discard it?')) navigation.cancel();
		}
	});
	onDestroy(() => { activeRequest?.abort(); historyRequest?.abort(); });
	$effect(() => { if (mounted) { input; sessionId; persistQuestion(); } });
	$effect(() => { input; if (inputElement) resizeComposer(inputElement); });
	$effect(() => {
		const element = inputElement;
		if (!element?.parentElement) return;
		let previousWidth = 0;
		const observer = new ResizeObserver(([entry]) => {
			if (entry.contentRect.width !== previousWidth) { previousWidth = entry.contentRect.width; resizeComposer(element); }
		});
		observer.observe(element.parentElement);
		return () => observer.disconnect();
	});
	$effect(() => {
		if (!isLoading) return;
		clock = Date.now();
		const timer = setInterval(() => { clock = Date.now(); }, 1_000);
		return () => clearInterval(timer);
	});

	/** Keep one assistant message in place as evidence arrives, preserving chart and video interaction. */
	async function sendMessage(content: string, refinement?: ResearchRefineRequest, requestSessionId = sessionId) {
		const question = content.trim();
		if (!browser || !question || workspaceBusy) return;
		const id = crypto.randomUUID();
		messages = [...messages, { id: crypto.randomUUID(), role: 'user', content: question }, { id, role: 'assistant', content: '', phase: 'running', question, requestSessionId, refinement }];
		if (input.trim() === question) input = '';
		pageError = ''; isLoading = true;
		startedAt = lastUpdateAt = stageStartedAt = clock = Date.now();
		progress = { stage: 'planning', message: 'Reading your question', completedTools: 0, elapsedMs: 0 };
		const request = new AbortController(); activeRequest = request;
		await revealLatest(true);
		try {
			let response = await fetch(refinement ? '/api/research/refine' : '/api/query', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(refinement ?? { question, sessionId: requestSessionId }), signal: request.signal });
			if (response.status === 401) { await goto('/login'); return; }
			if (!response.ok) { const error = await response.json() as { error?: string }; throw new Error(error.error ?? 'The request could not finish. Please try again.'); }
			if (refinement) {
				const prepared = await response.json() as QueryAnswerResponse | { question: string; sessionId: string };
				if ('question' in prepared) {
					response = await fetch('/api/query', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(prepared), signal: request.signal });
					if (!response.ok) { const failure = await response.json(); throw new Error(failure.error ?? 'The refinement could not finish.'); }
				} else response = new Response(JSON.stringify(prepared), { headers: { 'content-type': 'application/json' } });
			}
			const data = await consumeQueryStream(response, {
				onprogress: (update) => {
					if (update.stage !== progress.stage || update.message !== progress.message || update.completedTools !== progress.completedTools) stageStartedAt = Date.now();
					progress = update; lastUpdateAt = Date.now();
				},
				onartifacts: (artifacts) => updateMessage(id, (message) => ({ ...message, data: provisionalResult(reconcileArtifactSnapshot(message.data?.artifacts ?? [], artifacts)) }))
			});
			if (request.signal.aborted) throw request.signal.reason ?? new DOMException('Research canceled.', 'AbortError');
			const oldKey = `question:${sessionId ?? 'new'}`;
			sessionId = data.sessionId ?? sessionId;
			persistQuestion();
			if (oldKey !== `question:${sessionId ?? 'new'}`) drafts?.remove(oldKey);
			if (sessionId) replaceState(researchUrl(sessionId), page.state);
			updateMessage(id, (message) => ({ ...message, content: getAssistantMessageContent(true, data), phase: 'complete', data: { ...data, artifacts: reconcileArtifactSnapshot(message.data?.artifacts ?? [], data.artifacts) } }));
			void loadHistory();
		} catch (cause) {
			const stopped = request.signal.aborted;
			updateMessage(id, (message) => ({ ...message, phase: stopped ? 'stopped' : 'error', content: stopped ? 'Research canceled. No final answer was received. Any evidence below arrived before cancellation.' : cause instanceof TypeError ? 'The connection was interrupted. Retry this question, or edit it and send again.' : cause instanceof Error ? cause.message : 'The request could not finish. Please try again.' }));
			if (!refinement && !input.trim()) input = question;
		} finally {
			if (activeRequest === request) { activeRequest = undefined; isLoading = false; }
			void refreshUsage();
			await revealLatest();
			if (document.activeElement === document.body || document.activeElement === inputElement) inputElement?.focus();
		}
	}

	/** Refresh the durable server index after completed research so reloads show the same history. */
	async function loadHistory(append = false) {
		if (historyMutating) { historyRefreshQueued = true; return; }
		if (historyLoading) { if (!append) historyRefreshQueued = true; return; }
		if (append && !nextCursor) return;
		if (!append) historyRefreshQueued = false;
		const version = historyVersion;
		historyLoading = true; historyError = '';
		try {
			const params = new URLSearchParams();
			if (historySearch.trim()) params.set('search', historySearch.trim());
			if (append) params.set('cursor', nextCursor!);
			const payload = await apiJson<SavedResearchList>(`/api/research?${params}`);
			if (version !== historyVersion) return;
			const combined = append ? [...savedSessions, ...payload.sessions] : payload.sessions;
			savedSessions = [...new Map(combined.map((session) => [session.sessionId, session])).values()]; nextCursor = payload.nextCursor;
		} catch { if (version === historyVersion) historyError = 'Saved research is unavailable right now.'; }
		finally { historyLoading = false; if (historyRefreshQueued && !historyMutating) { historyRefreshQueued = false; void loadHistory(); } }
	}
	async function openResearch(id: string, restoreScroll = false) {
		if (isLoading || historyMutating) return;
		persistQuestion(); historyRequest?.abort();
		detailLoading = true; pageError = '';
		const request = new AbortController(); historyRequest = request;
		try {
			const detail = await apiJson<SavedResearchDetail>(`/api/research/${encodeURIComponent(id)}`, { signal: request.signal });
			messages = detail.turns.flatMap((turn): Message[] => [
				{ id: `${turn.turnId}-question`, role: 'user', content: turn.question },
				{ id: turn.turnId, role: 'assistant', content: turn.response.answer, phase: 'complete', data: { ...turn.response, sessionId: id, researchTurnId: turn.turnId, toolResults: [] } }
			]);
			if (request.signal.aborted) return;
			sessionId = id; openedTitle = detail.session.title;
			input = drafts?.read(`question:${id}`, isQuestionDraft) ?? '';
			await tick();
			const restoredTop = scrollPositions.get(id) ?? drafts?.read(`scroll:${id}`, isScrollPosition) ?? 0;
			window.scrollTo({ top: restoreScroll ? restoredTop : 0, behavior: scrollBehavior() });
		} catch (cause) { if (!request.signal.aborted) { pageError = cause instanceof Error ? cause.message : 'This saved research could not open.'; replaceState(researchUrl(sessionId), page.state); } }
		finally { if (historyRequest === request) { detailLoading = false; historyRequest = undefined; } }
	}
	async function renameResearch(id: string, title: string) {
		if (workspaceBusy) throw new Error('Wait for the current request to finish.');
		historyMutating = true; historyVersion++; historyRefreshQueued = true;
		try {
			await apiJson(`/api/research/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
			savedSessions = savedSessions.map((session) => session.sessionId === id ? { ...session, title } : session);
			if (sessionId === id) openedTitle = title;
		} finally { historyMutating = false; void loadHistory(); }
	}
	async function deleteResearch(id: string) {
		if (workspaceBusy) throw new Error('Wait for the current request to finish.');
		historyMutating = true; historyVersion++; historyRefreshQueued = true;
		let deleted = false;
		try {
			await apiJson(`/api/research/${encodeURIComponent(id)}`, { method: 'DELETE' });
			savedSessions = savedSessions.filter((session) => session.sessionId !== id); deleted = true;
		} finally {
			historyMutating = false;
			if (deleted && sessionId === id) { drafts?.remove(`question:${id}`); await newResearch(); }
			void loadHistory();
		}
	}

	/* Presentation and request helpers */
	async function refreshUsage() { try { usage = await apiJson('/api/usage'); } catch { /* History remains usable during a usage refresh failure. */ } }
	async function signOut() {
		if (workspaceBusy) return;
		try { await apiJson('/api/auth/sign-out', { method: 'POST' }); await goto('/login', { invalidateAll: true }); }
		catch { pageError = 'Sign-out could not finish. Please retry.'; }
	}
	async function newResearch() { if (workspaceBusy) return; persistQuestion(); if (!sessionId) { messages = []; openedTitle = undefined; pageError = ''; } await goto(researchUrl(), { noScroll: false, keepFocus: true }); inputElement?.focus(); }
	function researchUrl(id?: string) { const url = new URL(page.url); id ? url.searchParams.set('research', id) : url.searchParams.delete('research'); return `${url.pathname}${url.search}${url.hash}`; }
	function persistQuestion() { if (!drafts) return !input.trim(); const stored = drafts.write(`question:${sessionId ?? 'new'}`, input); draftAvailable = stored; return stored; }
	function scrollBehavior(): ScrollBehavior { return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'; }
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	function searchHistory(value: string) { historySearch = value; historyVersion++; nextCursor = undefined; clearTimeout(searchTimer); searchTimer = setTimeout(() => void loadHistory(), 250); }
	onDestroy(() => clearTimeout(searchTimer));
	function editQuestion(message: Message, fallback: string) {
		const question = message.question ?? fallback;
		if (input.trim() && input !== question && !window.confirm('Replace your current draft with this question?')) return;
		input = question; inputElement?.focus();
	}
	function isScrollPosition(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 10_000_000; }
	function resizeComposer(target: HTMLTextAreaElement) { target.style.height = 'auto'; target.style.height = `${Math.min(target.scrollHeight, 168)}px`; }
	function cancelResearch() { activeRequest?.abort(); }
	function refine(request: ResearchRefineRequest) {
		const { changes } = request;
		const label = [
			changes.season,
			changes.dateFrom !== undefined || changes.dateTo !== undefined ? `${changes.dateFrom || 'Season start'} through ${changes.dateTo || 'season end'}` : '',
			changes.rate === 'PerGame' ? 'Per game' : changes.rate === 'Totals' ? 'Totals' : '',
			changes.minimumAttempts !== undefined ? `Min. ${changes.minimumAttempts} 3PA` : ''
		].filter(Boolean).join(' · ');
		const sourceIndex = messages.findIndex(message => message.data?.researchTurnId === request.turnId);
		const original = sourceIndex > 0 ? messages[sourceIndex - 1].content : 'Refine this research';
		void sendMessage(`${original}\nUpdate scope: ${label}`, request);
	}
	function updateMessage(id: string, update: (message: Message) => Message) { messages = messages.map((message) => message.id === id ? update(message) : message); }
	function provisionalResult(artifacts: QueryAnswerArtifact[]): QueryAnswerResponse { return { status: 'ok', answer: '', artifacts, toolResults: [], citations: [], warnings: [], traceId: 'pending' }; }
	async function apiJson<T = unknown>(url: string, init?: RequestInit): Promise<T> {
		const response = await fetch(url, init);
		if (response.status === 204 && response.ok) return undefined as T;
		if (response.status === 401) { await goto('/login'); throw new Error('Sign in to continue.'); }
		const payload = await response.json() as T & { error?: string };
		if (!response.ok) throw new Error(payload.error ?? 'The request could not finish. Please try again.');
		return payload;
	}
	async function revealLatest(force = false) { const nearBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 180; await tick(); if (force || nearBottom) bottom?.scrollIntoView({ behavior: scrollBehavior(), block: 'end' }); }
	/** Examples remain editable drafts so choosing one never starts an unexpected request. */
	async function prepareExample(question: string) {
		if (workspaceBusy) return;
		if (input.trim() && input !== question && !window.confirm('Replace your current draft with this example?')) return;
		input = question; await tick(); inputElement?.focus({ preventScroll: true });
	}
	function submit(event: SubmitEvent) { event.preventDefault(); void sendMessage(input); }
	function keydown(event: KeyboardEvent) { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void sendMessage(input); } }
	/* End presentation and request helpers */
</script>

<svelte:head><title>Hoop Hub · NBA research</title><meta name="description" content="NBA research with interactive charts, exact shot evidence, matching film, and saved research." /></svelte:head>

{#snippet composer(home = false)}
	<form onsubmit={submit} class:home-composer={home} class="question-composer">
		<label for="research-question" class="sr-only">Your question</label>
		<Textarea id="research-question" bind:ref={inputElement} bind:value={input} onkeydown={keydown} rows={home ? 3 : 1} maxlength={4000} disabled={detailLoading || historyMutating} placeholder={isLoading ? 'Prepare your next question...' : sessionId ? 'Ask a follow-up question...' : 'Ask anything about the NBA...'} class={home ? 'min-h-20 resize-none border-0 bg-transparent p-0 text-base! placeholder:text-muted-foreground shadow-none focus-visible:ring-0 dark:bg-transparent' : 'min-h-11 resize-none border-0 bg-transparent px-3 py-2.5 text-sm! shadow-none focus-visible:ring-0 dark:bg-transparent'} />
		<div class="composer-actions">
			{#if home}<span class="composer-hint">Enter to ask. Shift + Enter for a new line.</span>{/if}
			{#if isLoading}<Button type="button" variant="outline" onclick={cancelResearch} aria-label="Cancel research" class="min-h-11 min-w-11"><IconPlayerStop class="size-4" /><span class="sr-only">Cancel research</span></Button>{:else}<Button type="submit" disabled={detailLoading || historyMutating || !input.trim()} aria-label={home ? 'Ask question' : 'Send question'} class="min-h-11 gap-2 px-4">{#if home}<span>Ask question</span>{/if}<IconArrowUp class="size-4" aria-hidden="true" /></Button>{/if}
		</div>
	</form>
	{#if !draftAvailable && input.trim()}<p role="status" class="mt-2 text-xs text-warning">Your draft could not be stored in this browser. Keep this tab open or copy it before leaving.</p>{/if}
	{#if usage?.limited}<p class="mt-3 text-xs text-muted-foreground" title={`Resets ${new Date(usage.resetsAt).toLocaleString()}`}>{Math.max(0, usage.research.limit - usage.research.used)} of {usage.research.limit} questions left today. Resets at midnight UTC.</p>{/if}
{/snippet}

{#snippet researchHelp()}
	<details class="workspace-help"><summary>Research help</summary><div><p>Start with a player or team, a season and the statistic you need. Explore shooting, shot locations, matchup tables, game trends and available film. Use follow-up suggestions to refine a result.</p><p>{data.possessionAnalytics ? 'Possession analytics includes on/off, lineups and four factors.' : 'Possession analytics is not enabled in this demo.'} Tactical video tagging and reliable event-level attribution to a named defender are still limited.</p><p>Check the source and sample size on each answer. Report an issue below an answer when something looks wrong. Saved research is kept for up to 90 days, within account storage limits; video exports last 24 hours.</p></div></details>
{/snippet}

<div class="workspace-shell mx-auto flex w-full max-w-7xl flex-1 flex-col px-5 sm:px-10" class:conversation-home={!messages.length}>
	<a class="skip-link" href="#research-main">Skip to research</a>
	<header class="workspace-header">
		<a href="/" class="brand-link"><IconBallBasketball class="size-6 text-primary" aria-hidden="true" /><span>Hoop Hub</span></a>
		<nav aria-label="Workspace" class="workspace-nav">
			<Button variant="ghost" onclick={() => historyOpen = true} aria-label="Open saved research" class="min-h-11 min-w-11 px-3"><IconHistory class="size-4" aria-hidden="true" /><span class="hidden sm:inline">Saved research</span></Button>
			{#if messages.length}<Button variant="outline" onclick={() => void newResearch()} disabled={workspaceBusy} aria-label="New research" class="min-h-11 min-w-11 px-3"><IconPlus class="size-4" aria-hidden="true" /><span class="hidden md:inline">New research</span></Button>{/if}
			<Button href="/boards" variant="ghost" class="min-h-11 px-3">Boards</Button>
			<ThemeToggle />
			{#if data.user?.mode === 'invite'}<Button variant="ghost" onclick={() => void signOut()} disabled={workspaceBusy} class="min-h-11 px-3">Sign out</Button>{/if}
		</nav>
	</header>
	<ResearchSidebar sessions={savedSessions} selectedId={sessionId} loading={historyLoading} error={historyError} disabled={workspaceBusy} open={historyOpen} search={historySearch} onsearch={searchHistory} hasMore={Boolean(nextCursor)} onclose={() => historyOpen = false} onselect={(id) => void goto(researchUrl(id), { noScroll: true, keepFocus: true })} onnew={() => void newResearch()} onrename={renameResearch} ondelete={deleteResearch} onreload={() => void loadHistory()} onmore={() => void loadHistory(true)} />
	<div class="workspace-grid flex-1">
		<main id="research-main" tabindex="-1" class="flex min-w-0 flex-col">
			{#if pageError}<p role="status" class="mt-5 border border-warning-border px-3 py-2 text-sm leading-6 text-warning">{pageError}</p>{/if}
			{#if detailLoading}<p role="status" class="py-6 text-sm text-muted-foreground">Opening saved research…</p>{/if}
			{#if !messages.length}
				<ResearchStart {suggestions} disabled={workspaceBusy} onselect={(question) => void prepareExample(question)}>{@render composer(true)}</ResearchStart>
				{@render researchHelp()}
			{:else}
				{#if sessionId}{#key sessionId}<ResearchTitle title={selectedTitle ?? 'NBA research'} disabled={workspaceBusy} onrename={(title) => renameResearch(sessionId!, title)} />{/key}{:else}<h1 class="sr-only">NBA research</h1>{/if}
				<div class="research-conversation space-y-6 py-5">
					{#each messages as message, messageIndex (message.id)}
						{#if message.role === 'user'}
							<details class="question-context"><summary>{researchDisplayTitle(message.content, 150)}</summary><p>{message.content}</p></details>
						{:else}
							{@const phaseLabel = message.phase === 'running' ? 'Research in progress' : message.phase === 'stopped' ? 'Research canceled' : message.phase === 'error' ? 'Research incomplete' : 'Research result'}
							<article class="min-w-0 space-y-3" aria-label={phaseLabel}>
								<h2 class="sr-only">{phaseLabel}</h2>
								{#if message.phase === 'running'}<ResearchProgress {progress} {elapsedMs} lastUpdateAgeMs={Math.max(0, clock - lastUpdateAt)} stageAgeMs={Math.max(0, clock - stageStartedAt)} oncancel={cancelResearch} />{/if}
								{#if message.phase === 'stopped' || message.phase === 'error'}<div class="request-error"><p role="status">{message.content}</p><div><button type="button" disabled={workspaceBusy} onclick={() => void sendMessage(message.question ?? messages[messageIndex - 1]?.content ?? '', message.refinement, message.requestSessionId)}>Retry question</button><button type="button" disabled={workspaceBusy} onclick={() => editQuestion(message, messages[messageIndex - 1]?.content ?? '')}>Edit question</button></div></div>{/if}
								{#if message.data}<ResearchResult result={message.phase === 'complete' && !message.data.answer.trim() ? { ...message.data, answer: getAssistantMessageContent(true, message.data) } : message.data} question={messages[messageIndex - 1]?.role === 'user' ? messages[messageIndex - 1].content : ''} pending={message.phase === 'running'} incomplete={message.phase === 'stopped' || message.phase === 'error'} disabled={workspaceBusy} onretry={() => void sendMessage(message.question ?? messages[messageIndex - 1]?.content ?? '', message.refinement, message.requestSessionId)} onfollowup={(question) => void sendMessage(question)} onrefine={refine} />{/if}
								{#if message.phase === 'complete' && message.data?.sessionId && message.data.researchTurnId}<div class="result-meta"><span>Saved</span><AnswerFeedback sessionId={message.data.sessionId} turnId={message.data.researchTurnId} /></div>{/if}
							</article>
						{/if}
					{/each}
				</div>
				{@render researchHelp()}
				<div bind:this={bottom}></div>
				<footer class="sticky bottom-0 mt-auto border-t border-border bg-background py-3">{@render composer()}</footer>
			{/if}
		</main>
	</div>
</div>

<style>
	.workspace-header { display: flex; position: sticky; top: 0; z-index: 30; min-height: 76px; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--color-border); background: var(--color-background); }
	.brand-link { display: inline-flex; align-items: center; flex-shrink: 0; gap: 10px; font-size: 16px; font-weight: 600; letter-spacing: -.04em; }
	.workspace-nav { display: flex; align-items: center; gap: 4px; }
	.workspace-grid { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; }
	.workspace-grid > main { align-self: stretch; }
	.question-composer { display: flex; align-items: flex-end; gap: 8px; padding: 6px; background: var(--color-card); border: 1px solid var(--color-input); }
	.question-composer:focus-within { border-color: var(--color-focus); outline: 1px solid var(--color-focus); }
	.question-composer > :global(textarea) { flex: 1; min-width: 0; max-height: 192px; }
	.composer-actions { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
	.home-composer { display: flex; flex-direction: column; align-items: stretch; padding: 20px 20px 14px; gap: 12px; border-radius: 24px; background: color-mix(in srgb, var(--color-card) 94%, var(--color-muted)); border-color: color-mix(in srgb, var(--color-border) 85%, var(--color-foreground)); box-shadow: 0 4px 24px color-mix(in srgb, var(--color-foreground) 4%, transparent); transition: border-color 140ms ease, box-shadow 140ms ease; }
	.home-composer > :global(textarea) { min-height: 72px; max-height: 168px; line-height: 1.6; }
	.home-composer .composer-hint { color: var(--color-muted-foreground); font-size: 12px; }
	.home-composer .composer-actions > :global(button) { border-radius: 999px; font-size: 13px; padding-inline: 16px; }
	.conversation-home { max-width: none; font-family: 'Geist Variable', sans-serif; }
	.conversation-home .workspace-header { min-height: 76px; border-bottom: none; }
	.conversation-home .brand-link { font-size: 19px; letter-spacing: -.04em; }
	.conversation-home .workspace-nav :global(button), .conversation-home .workspace-nav :global(a) { border-radius: 10px; font-size: 13px; }
	.conversation-home .workspace-nav { min-width: 0; flex-wrap: wrap; justify-content: flex-end; }
	.conversation-home .workspace-header { padding-block: 8px; }
	.conversation-home .workspace-help { width: min(100%, 720px); align-self: center; margin: 0 0 20px; }
	.conversation-home .workspace-help > summary { width: fit-content; margin-inline: auto; color: var(--color-muted-foreground); }
	.conversation-home .workspace-help[open] { padding: 16px 20px; margin-bottom: 24px; border: 1px solid var(--color-border); border-radius: 16px; }
	.conversation-home .workspace-help[open] > summary { margin-inline: 0; }
	.composer-hint { color: color-mix(in srgb, var(--color-foreground) 70%, var(--color-background)); font-size: 11px; line-height: 1.7; }
	.composer-actions > :global(button) { margin-left: auto; }
	.workspace-help { font-size: 12px; color: var(--color-muted-foreground); margin: 20px 0 36px; max-width: 70ch; }
	.workspace-help summary { min-height: 44px; align-content: center; cursor: pointer; }
	.workspace-help div { display: grid; gap: 10px; padding: 8px 0; line-height: 1.8; }
	.question-context { font-size: 13px; line-height: 1.7; color: var(--color-muted-foreground); border-bottom: 1px solid var(--color-border); padding-bottom: 12px; overflow-wrap: anywhere; }
	.question-context summary { min-height: 32px; align-content: center; color: var(--color-foreground); cursor: pointer; }
	.question-context p { padding-top: 12px; max-width: 70ch; }
	.request-error { border: 1px solid var(--color-warning-border); padding: 14px; color: var(--color-warning); font-size: 14px; line-height: 1.7; }
	.request-error div { display: flex; gap: 16px; margin-top: 8px; }
	.request-error button { min-height: 44px; text-decoration: underline; text-underline-offset: 4px; font-size: 13px; }
	.result-meta { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; color: var(--color-muted-foreground); font-size: 12px; }
	.result-meta > :global(div) { min-width: 0; max-width: 100%; }
	:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; }
	@media (max-width: 640px) { .workspace-header, .conversation-home .workspace-header { min-height: 68px; gap: 6px; } .brand-link { font-size: 14px; gap: 7px; } .conversation-home .brand-link { font-size: 17px; } .workspace-nav { gap: 0; } .home-composer { padding: 18px 16px 12px; border-radius: 20px; } .composer-hint { display: none; } .question-context summary { min-height: 44px; } }
</style>
