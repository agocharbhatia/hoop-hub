<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { IconX, IconCheck, IconArrowUpRight } from '$lib/components/icons';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Dialog from '$lib/components/ui/dialog';
	import type { ArtifactViewState } from '$lib/contracts/research-views';
	import type { ResearchBoard, ResearchBoardSummary } from '$lib/contracts/research-board';
	import { researchDisplayTitle } from '$lib/presentation/research-title';
	let { open, sessionId, turnId, artifactIndex, question = '', view = {}, onclose }: { open: boolean; sessionId: string; turnId: string; artifactIndex: number; question?: string; view?: ArtifactViewState; onclose: () => void } = $props();
	let opener: HTMLElement | null = null;
	let boards = $state<ResearchBoardSummary[]>([]);
	let selectedId = $state('');
	let title = $state('');
	let loading = $state(false);
	let saving = $state(false);
	let error = $state('');
	let saved = $state<ResearchBoard | null>(null);
	$effect(() => {
		if (open) untrack(() => { opener = document.activeElement instanceof HTMLElement ? document.activeElement : null; void load(); });
	});

	async function load() {
		loading = true; error = ''; saved = null; title = question ? researchDisplayTitle(question, 64) : 'New research board';
		try { const result = await api<{ boards: ResearchBoardSummary[] }>('/api/boards'); boards = result.boards; selectedId = boards[0]?.id ?? ''; }
		catch (cause) { error = cause instanceof Error ? cause.message : 'Boards could not load.'; }
		finally { loading = false; await tick(); if (open) document.getElementById(`pin-board-${turnId}-${artifactIndex}`)?.focus(); }
	}
	async function pin() {
		if (saving || loading) return;
		saving = true; error = '';
		try {
			if (!selectedId) { const created = await api<ResearchBoard>('/api/boards', { title: title.trim() }); selectedId = created.id; boards = [created, ...boards]; }
			saved = await api<ResearchBoard>(`/api/boards/${selectedId}/items`, { sessionId, turnId, artifactIndex, view });
		} catch (cause) { error = cause instanceof Error ? cause.message : 'This finding could not be pinned.'; }
		finally { saving = false; }
	}

	/* Board request helpers */

	async function api<T>(url: string, body?: unknown): Promise<T> { const response = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined); const result = await response.json(); if (!response.ok) throw new Error(result.error ?? 'The board request could not finish.'); return result as T; }

	/* End board request helpers */
</script>

<Dialog.Root {open} onOpenChange={(next) => { if (!next && !saving) onclose(); }}>
	<Dialog.Content
		class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
		showCloseButton={false}
		onInteractOutside={(event) => { if (saving) event.preventDefault(); }}
		onEscapeKeydown={(event) => { if (saving) event.preventDefault(); }}
		onCloseAutoFocus={(event) => { if (opener?.isConnected) { event.preventDefault(); opener.focus(); } }}
	>
		<Dialog.Header class="pr-12">
			<Dialog.Title>{saved ? 'Finding pinned' : 'Pin to a board'}</Dialog.Title>
			<Dialog.Description>{saved ? 'Your finding is saved with its current filters.' : 'Keep this finding and its current filters in a research board.'}</Dialog.Description>
		</Dialog.Header>
		<Button variant="ghost" size="icon" class="absolute right-2 top-2 min-h-11 min-w-11" onclick={onclose} disabled={saving} aria-label="Close pin dialog"><IconX width={18} height={18} /></Button>
		{#if saved}
			<p role="status" class="flex items-center gap-2 py-2 text-sm"><IconCheck width={18} height={18} class="shrink-0 text-primary" /><span class="min-w-0 break-words">Saved to <strong class="font-medium">{saved.title}</strong></span></p>
			<Button href={`/boards?board=${saved.id}`} class="min-h-11 w-fit">Open board <IconArrowUpRight width={16} height={16} /></Button>
		{:else}
			<form onsubmit={(event) => { event.preventDefault(); void pin(); }} class="space-y-5">
				<label class="grid gap-2 text-sm">Board
					<select id={`pin-board-${turnId}-${artifactIndex}`} aria-label="Choose a research board" bind:value={selectedId} disabled={loading || saving} class="min-h-11 w-full border border-input bg-background px-3 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50 md:text-sm">
						{#each boards as board}<option value={board.id}>{board.title}</option>{/each}
						<option value="">Create a new board</option>
					</select>
				</label>
				{#if !selectedId}<label class="grid gap-2 text-sm">Title<Input aria-label="New board title" bind:value={title} maxlength={100} disabled={saving || loading} class="min-h-11 text-base md:text-sm" /></label>{/if}
				{#if error}<p role="alert" class="text-sm text-destructive">{error}{#if !boards.length}<Button variant="link" class="min-h-11 px-2" onclick={() => void load()}>Retry</Button>{/if}</p>{/if}
				<Dialog.Footer class="gap-2">
					<Button variant="outline" class="min-h-11" onclick={onclose} disabled={saving}>Cancel</Button>
					<Button type="submit" class="min-h-11" disabled={loading || saving || !selectedId && !title.trim()}>{loading ? 'Loading...' : saving ? 'Pinning...' : 'Pin finding'}</Button>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
