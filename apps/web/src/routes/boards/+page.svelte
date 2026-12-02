<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { createWorkspaceDrafts, type WorkspaceDrafts } from '$lib/client/workspace-drafts';
	import { IconBallBasketball, IconArrowLeft, IconArrowUp, IconArrowDown, IconPlus, IconTrash, IconFileText, IconDownload, IconArrowUpRight } from '$lib/components/icons';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import * as Dialog from '$lib/components/ui/dialog';
	import ThemeToggle from '$lib/components/ThemeToggle.svelte';
	import ResearchArtifact from '$lib/components/research/ResearchArtifact.svelte';
	import { download } from '$lib/presentation/artifact-export';
	import { researchBoardMarkdown } from '$lib/presentation/research-board-export';
	import type { ResearchBoard, ResearchBoardSummary, ResearchBoardItem } from '$lib/contracts/research-board';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
	let board = $state<ResearchBoard | null>(untrack(() => data.board));
	let boards = $state<ResearchBoardSummary[]>(untrack(() => data.boards));
	let newTitle = $state(''), title = $state(untrack(() => data.board?.title ?? '')), note = $state(''), error = $state('');
	let busy = $state(false), newOpen = $state(false), noteOpen = $state(false), deleteOpen = $state(false);
	let draftNotes = $state<Record<string, string>>({});
	let draftReady = $state(false), draftStored = $state(true), saveStatus = $state('');
	let removing = $state<string | null>(null);
	let drafts: WorkspaceDrafts | undefined;
	let committingNavigation = false;
	let createTrigger: HTMLElement | null = null;
	type BoardDraft = { title: string; note: string; newTitle: string; notes: Record<string, string> };
	const hasDraft = $derived(Boolean(note.trim() || newTitle.trim() || board && title !== board.title || board?.items.some(item => draftNotes[item.id] !== undefined && draftNotes[item.id] !== item.note)));
	onMount(() => { try { drafts = createWorkspaceDrafts(sessionStorage, data.user?.email ?? 'local'); } catch { draftStored = false; } draftReady = true; });
	beforeNavigate((navigation) => {
		if (committingNavigation) return;
		const stored = persistDraft();
		if (busy || hasDraft && !stored) {
			if (navigation.willUnload || !window.confirm(busy ? 'An update is still saving. Leave this board?' : 'Your changes could not be stored in this browser. Leave and discard them?')) navigation.cancel();
		}
	});
	$effect(() => {
		const incoming = data, ready = draftReady;
		untrack(() => {
			board = incoming.board; boards = incoming.boards; title = board?.title ?? ''; draftNotes = {}; note = ''; newTitle = ''; deleteOpen = false; removing = null; saveStatus = '';
			if (ready) {
				const recovered = drafts?.read(`board:${board?.id ?? 'index'}`, isBoardDraft);
				if (recovered) { title = recovered.title; note = recovered.note; newTitle = recovered.newTitle; draftNotes = Object.fromEntries(Object.entries(recovered.notes).filter(([id]) => board?.items.some(item => item.id === id))); noteOpen = Boolean(note); newOpen = Boolean(newTitle); }
			}
		});
	});
	$effect(() => { if (draftReady) { title; note; newTitle; JSON.stringify(draftNotes); board?.id; persistDraft(); } });

	async function create() { if (!newTitle.trim()) return; await mutate(async () => { const result = await api<ResearchBoard>('/api/boards', 'POST', { title: newTitle.trim() }); newOpen = false; newTitle = ''; saveStatus = ''; persistDraft(); await navigateBoard(`/boards?board=${result.id}`); }); }
	async function rename() { if (!board || !title.trim() || title.trim() === board.title) return; await mutate(async () => { const renamed = await api<ResearchBoard>(`/api/boards/${board!.id}`, 'PATCH', { title: title.trim() }); accept(renamed); title = renamed.title; }); }
	async function addNote() { if (!board || !note.trim()) return; await mutate(async () => { accept(await api<ResearchBoard>(`/api/boards/${board!.id}/items`, 'POST', { note })); note = ''; noteOpen = false; }); }
	async function saveNote(item: ResearchBoardItem) { if (!board) return; const submitted = draftNotes[item.id] ?? item.note; await mutate(async () => { accept(await api<ResearchBoard>(`/api/boards/${board!.id}/items/${item.id}`, 'PATCH', { note: submitted })); if (draftNotes[item.id] === submitted) delete draftNotes[item.id]; }); }
	async function remove(item: ResearchBoardItem) { if (!board || removing !== item.id) return; await mutate(async () => { accept(await api<ResearchBoard>(`/api/boards/${board!.id}/items/${item.id}`, 'DELETE')); delete draftNotes[item.id]; removing = null; }); }
	async function reorder(index: number, offset: number) { if (!board || index + offset < 0 || index + offset >= board.items.length) return; const ids = board.items.map(item => item.id); [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]]; await mutate(async () => accept(await api<ResearchBoard>(`/api/boards/${board!.id}`, 'PATCH', { itemIds: ids }))); }
	async function removeBoard() { if (!board) return; await mutate(async () => { await api(`/api/boards/${board!.id}`, 'DELETE'); drafts?.remove(`board:${board!.id}`); note = ''; title = board!.title; draftNotes = {}; await navigateBoard('/boards'); }); }

	/** A portable brief includes personal interpretation and the exact scope/source of each pinned snapshot. */
	function exportBrief() {
		if (!board) return;
		download(new Blob([researchBoardMarkdown(board)], { type: 'text/markdown;charset=utf-8' }), `hoop-hub-${board.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60)}.md`);
	}

	/* Board request and display helpers */

	function accept(next: ResearchBoard) { const keepTitle = board && title !== board.title; board = next; if (!keepTitle) title = next.title; boards = boards.map(summary => summary.id === next.id ? { id: next.id, title: next.title, createdAt: next.createdAt, updatedAt: next.updatedAt, itemCount: next.itemCount } : summary); }
	async function navigateBoard(url: string) { committingNavigation = true; try { await goto(url, { invalidateAll: true }); } finally { committingNavigation = false; } }
	async function mutate(work: () => Promise<void>) { if (busy) return; busy = true; error = ''; saveStatus = 'Saving…'; try { await work(); saveStatus = 'Saved'; } catch (cause) { error = cause instanceof TypeError ? 'Could not connect. Your draft is kept in this tab; try saving again.' : cause instanceof Error ? cause.message : 'The board could not be updated. Your draft is kept; try saving again.'; saveStatus = 'Changes could not be saved'; } finally { busy = false; persistDraft(); } }
	async function api<T = unknown>(url: string, method: string, body?: unknown): Promise<T> { const response = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }); const result = await response.json(); if (!response.ok) throw new Error(result.error ?? 'The board request failed.'); return result as T; }
	function date(value: string) { return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }

	function persistDraft() {
		if (!draftReady || !drafts) return !hasDraft;
		const key = `board:${board?.id ?? 'index'}`;
		if (!hasDraft) { drafts.remove(key); return true; }
		draftStored = drafts.write(key, { title, note, newTitle, notes: draftNotes });
		return draftStored;
	}
	function isBoardDraft(value: unknown): value is BoardDraft {
		if (!value || typeof value !== 'object') return false;
		const draft = value as BoardDraft;
		return typeof draft.title === 'string' && draft.title.length <= 100 && typeof draft.newTitle === 'string' && draft.newTitle.length <= 100 && typeof draft.note === 'string' && draft.note.length <= 5000 && Boolean(draft.notes) && typeof draft.notes === 'object' && !Array.isArray(draft.notes) && Object.keys(draft.notes).length <= 40 && Object.values(draft.notes).every(value => typeof value === 'string' && value.length <= 5000);
	}

	/* End board request and display helpers */
</script>

<svelte:head><title>{board ? `${board.title} · ` : ''}Research boards · Hoop Hub</title><meta name="description" content="Collect NBA findings, charts, clips and research notes." /></svelte:head>

<div class="mx-auto w-full max-w-7xl px-5 pb-16 sm:px-10">
	<a class="skip-link" href="#board-main">Skip to board</a>
	<header class="flex min-h-[76px] items-center justify-between gap-4 border-b border-border">
		<a class="inline-flex items-center gap-2 text-sm font-semibold" href="/"><IconBallBasketball width={23} height={23} class="text-primary" />Hoop Hub</a>
		<nav class="flex items-center gap-1" aria-label="Primary navigation">
			<Button href="/" variant="ghost" class="min-h-11 px-2 sm:px-3">Research</Button>
			<Button href="/boards" variant="secondary" aria-current="page" class="min-h-11 px-2 sm:px-3">Boards</Button>
			<ThemeToggle />
		</nav>
	</header>
	<main id="board-main" tabindex="-1" class="min-w-0 pt-8 sm:pt-10">
		{#if busy || hasDraft || saveStatus}<p class="mb-4 text-sm leading-6 text-muted-foreground" role="status">{busy ? 'Saving...' : hasDraft ? draftStored ? 'Unsaved changes. Draft kept in this tab. Save before exporting.' : 'Unsaved changes. Browser draft storage is unavailable.' : saveStatus}</p>{/if}
		{#if error}<p class="mb-5 border border-destructive/30 p-3 text-sm leading-6 text-destructive" role="alert">{error}</p>{/if}
		{#if board}
			<h1 class="sr-only">{board.title}</h1>
			<div class="board-heading">
				<div class="min-w-0 flex-1">
					<p class="mb-3 text-xs leading-5 text-muted-foreground">{board.itemCount} {board.itemCount === 1 ? 'finding' : 'findings'}. Updated {date(board.updatedAt)}</p>
					<form onsubmit={(event) => { event.preventDefault(); void rename(); }} class="space-y-2">
						<label for="board-heading" class="text-sm text-muted-foreground">Board title</label>
						<div class="flex flex-wrap items-center gap-2"><Input id="board-heading" aria-label="Research board title" bind:value={title} maxlength={100} disabled={busy} class="min-h-11 min-w-0 flex-1 text-lg sm:text-xl" />{#if title !== board.title}<Button type="submit" class="min-h-11" disabled={busy || !title.trim()}>Save title</Button>{/if}</div>
					</form>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<Button variant="outline" class="min-h-11" onclick={() => noteOpen = !noteOpen} disabled={busy} aria-expanded={noteOpen}><IconFileText width={16} height={16} />Add note</Button>
					<Button variant="outline" class="min-h-11" onclick={exportBrief} disabled={!board.items.length || hasDraft || busy}><IconDownload width={16} height={16} />Export brief</Button>
					<Button variant="ghost" size="icon" class="min-h-11 min-w-11 text-muted-foreground" aria-label="Delete research board" onclick={() => deleteOpen = !deleteOpen} disabled={busy}><IconTrash width={16} height={16} /></Button>
				</div>
			</div>
			{#if deleteOpen}<div class="delete-confirm" role="group" aria-label="Confirm board deletion"><p>Delete this board and its pinned copies?</p><Button variant="destructive" class="min-h-11" onclick={() => void removeBoard()} disabled={busy}>Delete board</Button><Button variant="outline" class="min-h-11" onclick={() => deleteOpen = false} disabled={busy}>Keep board</Button></div>{/if}
			{#if noteOpen}
				<form class="note-composer" onsubmit={(event) => { event.preventDefault(); void addNote(); }}>
					<label for="board-note" class="text-sm">Research note</label>
					<Textarea id="board-note" disabled={busy} aria-label="New research note" bind:value={note} maxlength={5000} rows={4} placeholder="Your hypothesis, finding, or next question..." class="resize-y text-base md:text-sm" />
					<div class="flex justify-end gap-2"><Button variant="ghost" class="min-h-11" onclick={() => noteOpen = false} disabled={busy}>Cancel</Button><Button type="submit" class="min-h-11" disabled={busy || !note.trim()}>Save note</Button></div>
				</form>
			{/if}
			<div class="findings">
				{#each board.items as item, index (item.id)}
					<article class="finding" aria-label={item.artifact ? `Pinned finding ${index + 1}` : `Research note ${index + 1}`}>
						<header class="finding-header"><p class="min-w-0 flex-1 text-sm leading-6">{item.question || 'Research note'}</p><div class="flex shrink-0 items-center gap-1"><Button variant="ghost" size="icon" class="min-h-11 min-w-11" aria-label="Move finding up" disabled={busy || index === 0} onclick={() => void reorder(index, -1)}><IconArrowUp width={16} height={16} /></Button><Button variant="ghost" size="icon" class="min-h-11 min-w-11" aria-label="Move finding down" disabled={busy || index === board!.items.length - 1} onclick={() => void reorder(index, 1)}><IconArrowDown width={16} height={16} /></Button><Button variant="ghost" size="icon" class="min-h-11 min-w-11 text-muted-foreground" aria-label="Remove finding from board" disabled={busy} onclick={() => removing = item.id}><IconTrash width={16} height={16} /></Button></div></header>
						{#if removing === item.id}<div class="delete-confirm" role="group" aria-label="Confirm finding removal"><p>Remove this {item.artifact ? 'finding' : 'note'} and its annotation? This cannot be undone.</p><Button variant="destructive" class="min-h-11" disabled={busy} onclick={() => void remove(item)}>Remove permanently</Button><Button variant="outline" class="min-h-11" onclick={() => removing = null} disabled={busy}>Keep it</Button></div>{/if}
						{#if item.artifact}<ResearchArtifact artifact={item.artifact} {index} question={item.question} initialView={item.view} context={{ question: item.question, citations: item.citations, scope: item.scope, savedAt: item.createdAt }} />{/if}
						<div class="mt-4 space-y-2"><label class="sr-only" for={`note-${item.id}`}>Note for finding {index + 1}</label><Textarea id={`note-${item.id}`} disabled={busy} aria-label={`Note for finding ${index + 1}`} value={draftNotes[item.id] ?? item.note} oninput={(event) => draftNotes[item.id] = event.currentTarget.value} maxlength={5000} rows={item.artifact ? 2 : 4} placeholder="Add your interpretation..." class="resize-y text-base md:text-sm" />{#if draftNotes[item.id] !== undefined && draftNotes[item.id] !== item.note}<Button class="min-h-11" disabled={busy} onclick={() => void saveNote(item)}>Save note</Button>{/if}</div>
						<footer class="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs leading-5 text-muted-foreground"><span>Snapshot saved {date(item.createdAt)}</span>{#if item.source}<Button variant="link" href={`/?research=${item.source.sessionId}`} class="min-h-11 px-0">Open research <IconArrowUpRight width={14} height={14} /></Button>{/if}</footer>
					</article>
				{:else}<div class="empty-board"><h2 class="text-lg font-medium">Nothing pinned yet</h2><p class="max-w-xl text-sm leading-6 text-muted-foreground">Open a saved answer to pin a chart or comparison, or add a note here.</p><Button href="/" variant="outline" class="min-h-11 w-fit">Open research <IconArrowUpRight width={16} height={16} /></Button></div>{/each}
			</div>
		{:else}
			<div class="mb-8 flex flex-wrap items-start justify-between gap-5">
				<div><h1 class="text-2xl font-semibold tracking-tight sm:text-3xl">Research boards</h1><p class="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">{boards.length ? 'Open a board to review its findings and notes.' : 'Keep charts, comparisons, film and notes from several questions together.'}</p></div>
				<Button class="min-h-11" onclick={(event) => { createTrigger = event.currentTarget; newOpen = true; }} aria-label="Create research board" aria-expanded={newOpen}><IconPlus width={16} height={16} />Create a board</Button>
			</div>
			{#if boards.length}<nav aria-label="Research boards" class="board-index">{#each boards as entry}<a href={`/boards?board=${entry.id}`}><span class="min-w-0 flex-1 break-words font-medium">{entry.title}</span><small class="text-xs text-muted-foreground">{entry.itemCount} {entry.itemCount === 1 ? 'finding' : 'findings'}</small><IconArrowUpRight width={16} height={16} class="shrink-0 text-muted-foreground" /></a>{/each}</nav>{/if}
		{/if}
	</main>
</div>

<Dialog.Root bind:open={newOpen}>
	<Dialog.Content
		showCloseButton={false}
		onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
		onEscapeKeydown={(event) => { if (busy) event.preventDefault(); }}
		onOpenAutoFocus={(event) => { event.preventDefault(); document.getElementById('new-board-title')?.focus(); }}
		onCloseAutoFocus={(event) => { if (createTrigger?.isConnected) { event.preventDefault(); createTrigger.focus(); } }}
	>
		<Dialog.Header><Dialog.Title>Create research board</Dialog.Title><Dialog.Description>Give this collection of findings and notes a name.</Dialog.Description></Dialog.Header>
		<form onsubmit={(event) => { event.preventDefault(); void create(); }} class="space-y-5">
			<label class="grid gap-2 text-sm" for="new-board-title">Board title<Input id="new-board-title" aria-label="Board title" bind:value={newTitle} maxlength={100} required disabled={busy} class="min-h-11 text-base md:text-sm" /></label>
			{#if error}<p role="alert" class="text-sm text-destructive">{error}</p>{/if}
			<Dialog.Footer class="gap-2"><Button variant="outline" class="min-h-11" onclick={() => newOpen = false} disabled={busy}>Cancel</Button><Button type="submit" class="min-h-11" disabled={busy || !newTitle.trim()}>{busy ? 'Creating...' : 'Create'}</Button></Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<style>
	.board-heading { display: flex; flex-wrap: wrap; align-items: end; gap: 24px; margin-bottom: 32px; }
	.board-heading > div:first-child { flex-basis: 420px; }
	.findings { display: grid; gap: 32px; }
	.finding { min-width: 0; border-bottom: 1px solid var(--color-border); padding-bottom: 28px; }
	.finding-header { display: flex; align-items: start; gap: 16px; margin-bottom: 20px; }
	.note-composer { display: grid; gap: 10px; margin-bottom: 28px; padding-bottom: 24px; border-bottom: 1px solid var(--color-border); }
	.delete-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 20px; border: 1px solid var(--color-destructive); padding: 16px; font-size: 13px; line-height: 1.6; }
	.board-index { display: grid; }
	.board-index a { display: flex; align-items: center; gap: 20px; min-height: 76px; border-bottom: 1px solid var(--color-border); padding: 20px 0; font-size: 14px; }
	.board-index a:hover { color: var(--color-primary); }
	.empty-board { display: grid; justify-items: start; gap: 14px; padding: 20px 0; }
	@media (max-width: 640px) { .finding-header { flex-wrap: wrap; gap: 8px; } .finding-header > p { flex-basis: 100%; } .finding-header > div { margin-inline-start: auto; } .board-index a { gap: 12px; } }
</style>
