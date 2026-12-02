<script lang="ts">
	import { IconPencil, IconTrash, IconX, IconPlus, IconDots, IconSearch } from '$lib/components/icons';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Sheet from '$lib/components/ui/sheet';
	import { tick } from 'svelte';
	import { researchDisplayTitle } from '$lib/presentation/research-title';
	import type { SavedResearchSummary } from '$lib/contracts/research-contract';
	let { sessions, selectedId, loading, error = '', disabled = false, open = false, search = '', onsearch, hasMore = false, onclose, onselect, onnew, onrename, ondelete, onreload, onmore }: {
		sessions: SavedResearchSummary[]; selectedId?: string; loading: boolean; error?: string; disabled?: boolean; open?: boolean; hasMore?: boolean; search?: string; onsearch: (value: string) => void;
		onclose: () => void; onselect: (id: string) => void; onnew: () => void;
		onrename: (id: string, title: string) => Promise<void>; ondelete: (id: string) => Promise<void>; onreload: () => void; onmore: () => void;
	} = $props();
	let editing = $state<string | null>(null);
	let draftTitle = $state('');
	let deleting = $state<string | null>(null);
	let mutation = $state(false);
	let mutationError = $state('');

	async function rename(id: string) {
		if (!draftTitle.trim() || mutation) return;
		mutation = true; mutationError = '';
		try { await onrename(id, draftTitle.trim()); editing = null; }
		catch { mutationError = 'The title could not be saved. Please try again.'; }
		finally { mutation = false; }
	}
	async function remove(id: string) {
		mutation = true; mutationError = '';
		try { await ondelete(id); deleting = null; }
		catch { mutationError = 'The research could not be deleted. Please try again.'; }
		finally { mutation = false; }
	}
	/* Sidebar presentation helpers */
	function dateLabel(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
	function select(id: string) { onselect(id); onclose(); }
	/* End sidebar presentation helpers */
</script>

{#snippet content(prefix: string)}
	<Button variant="outline" onclick={() => { onnew(); onclose(); }} {disabled} class="mb-5 min-h-11 w-full justify-start"><IconPlus class="size-4" />New research</Button>
	{#if sessions.length || search.trim()}
		<label class="history-search"><IconSearch class="size-4" /><span class="sr-only">Search saved research</span><Input type="search" maxlength={100} value={search} oninput={(event) => onsearch(event.currentTarget.value)} placeholder="Search saved research" class="min-h-11 border-0 bg-transparent shadow-none dark:bg-transparent" /></label>
	{/if}
	{#if loading}<p role="status" class="sidebar-status">Searching saved research…</p>{:else if !sessions.length && !error}<p class="sidebar-status">{search.trim() ? 'No saved questions match this search.' : 'No saved research yet. Completed answers will appear here automatically.'}</p>{/if}
	<ul class="session-list" aria-busy={loading}>
		{#each sessions as session (session.sessionId)}
			<li class:current={selectedId === session.sessionId}>
				{#if editing === session.sessionId}
					<form onsubmit={(event) => { event.preventDefault(); void rename(session.sessionId); }} class="rename-form"><label for={`title-${prefix}-${session.sessionId}`} class="sr-only">Research title</label><Input id={`title-${prefix}-${session.sessionId}`} bind:value={draftTitle} maxlength={100} class="min-h-11" /><div><Button type="submit" disabled={mutation || !draftTitle.trim()} class="min-h-11">{mutation ? 'Saving...' : 'Save title'}</Button><Button variant="ghost" onclick={() => editing = null} disabled={mutation} class="min-h-11">Cancel</Button></div></form>
				{:else}
					<div class="session-row"><button type="button" onclick={() => select(session.sessionId)} {disabled} aria-current={selectedId === session.sessionId ? 'page' : undefined} class="session-select" title={session.title}><span>{researchDisplayTitle(session.title)}</span><small>{session.scopeLabel ? `${session.scopeLabel} · ` : ''}{dateLabel(session.updatedAt)} · {session.turnCount} question{session.turnCount === 1 ? '' : 's'}</small></button><details class="session-actions"><summary aria-label={`Actions for ${session.title}`}><IconDots width={16} height={16} /></summary><div><button type="button" disabled={disabled || mutation} onclick={async () => { editing = session.sessionId; draftTitle = session.title; deleting = null; await tick(); document.getElementById(`title-${prefix}-${session.sessionId}`)?.focus(); }}><IconPencil width={14} height={14} />Rename</button><button type="button" disabled={disabled || mutation} onclick={() => { deleting = session.sessionId; editing = null; }}><IconTrash width={14} height={14} />Delete</button></div></details></div>
				{/if}
				{#if deleting === session.sessionId}<div class="delete-confirm"><p>Delete this saved research?</p><div><Button variant="destructive" disabled={mutation} onclick={() => void remove(session.sessionId)} class="min-h-11">{mutation ? 'Deleting...' : 'Delete research'}</Button><Button variant="ghost" disabled={mutation} onclick={() => deleting = null} class="min-h-11">Keep it</Button></div></div>{/if}
			</li>
		{/each}
	</ul>
	{#if hasMore}<button type="button" onclick={onmore} disabled={loading} class="load-more">{loading ? 'Loading…' : 'Load more'}</button>{/if}
	{#if error || mutationError}<p role="status" class="sidebar-error">{error || mutationError}{#if error} <button type="button" onclick={onreload}>Try again</button>{/if}</p>{/if}
{/snippet}

<Sheet.Root {open} onOpenChange={(value) => { if (!value) onclose(); }}>
	<Sheet.Content side="left" showCloseButton={false} class="w-full max-w-sm gap-0 p-0">
		<Sheet.Header class="flex-row items-center justify-between border-b border-border px-5 py-4">
			<div><Sheet.Title>Saved research</Sheet.Title><Sheet.Description class="sr-only">Reopen, rename, or delete your saved research.</Sheet.Description></div>
			<Button variant="ghost" size="icon" onclick={onclose} aria-label="Close saved research" class="min-h-11 min-w-11"><IconX class="size-4" /></Button>
		</Sheet.Header>
		<div class="min-h-0 flex-1 overflow-y-auto p-5">{@render content('history')}</div>
	</Sheet.Content>
</Sheet.Root>

<style>
	.history-search { display: flex; align-items: center; gap: 7px; border-bottom: 1px solid var(--color-border); margin-bottom: 14px; color: var(--color-muted-foreground); }
	.sidebar-status { font-size: 12px; line-height: 1.8; color: var(--color-muted-foreground); margin: 10px 0; }
	.session-list { display: grid; gap: 6px; }
	.session-list li { border: 1px solid transparent; }
	.session-list li.current { border-color: var(--color-selection-border); background: var(--color-selection); }
	.session-row { display: flex; align-items: flex-start; }
	.session-select { flex: 1; min-width: 0; text-align: left; padding: 12px 8px; }
	.session-select > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
	.session-select small { display: block; margin-top: 5px; font-size: 11px; line-height: 1.6; color: var(--color-muted-foreground); }
	.session-actions { flex-shrink: 0; margin-top: 4px; }
	.session-actions summary { display: grid; place-items: center; width: 44px; min-height: 44px; color: var(--color-muted-foreground); cursor: pointer; list-style: none; }
	.session-actions summary::-webkit-details-marker { display: none; }
	.session-actions div { display: grid; padding-bottom: 6px; }
	.session-actions button { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 6px; font-size: 12px; color: var(--color-action); }
	.rename-form, .delete-confirm { padding: 10px; font-size: 12px; }
	.rename-form div, .delete-confirm div { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
	.delete-confirm { border-top: 1px solid var(--color-border); }
	.load-more, .sidebar-error button { min-height: 44px; font-size: 12px; color: var(--color-action); }
	.load-more { margin-top: 12px; text-decoration: underline; text-underline-offset: 4px; }
	.sidebar-error { color: var(--color-warning); font-size: 12px; line-height: 1.8; margin-top: 12px; }
	button { cursor: pointer; } button:disabled { opacity: .4; cursor: default; }
	.session-select:hover, .session-actions summary:hover, .session-actions button:hover { background: var(--color-selection); }
	:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
</style>
