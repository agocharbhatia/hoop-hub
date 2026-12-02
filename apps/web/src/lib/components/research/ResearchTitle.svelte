<script lang="ts">
	import { tick } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	let { title, disabled = false, onrename }: { title: string; disabled?: boolean; onrename: (title: string) => Promise<void> } = $props();
	let editing = $state(false), draft = $state(''), busy = $state(false), error = $state('');
	let input = $state<HTMLInputElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (busy || disabled || !draft.trim()) return;
		busy = true; error = '';
		try { await onrename(draft.trim()); await close(); }
		catch (cause) { error = cause instanceof Error ? cause.message : 'The title could not be saved. Try again.'; }
		finally { busy = false; }
	}

	/* Editor focus helpers */
	async function open() { draft = title; error = ''; editing = true; await tick(); input?.focus(); input?.select(); }
	async function close() { editing = false; await tick(); trigger?.focus(); }
	/* End editor focus helpers */
</script>

<div class="border-b border-border py-5">
	{#if editing}
		<form onsubmit={save} aria-label="Rename saved research">
			<fieldset disabled={busy || disabled} class="flex flex-wrap items-end gap-2">
				<label class="grid min-w-0 flex-1 gap-2 text-xs font-medium">Research title
					<Input bind:ref={input} bind:value={draft} maxlength={100} required class="min-h-11 min-w-48 text-base!" onkeydown={(event) => { if (event.key === 'Escape') { event.preventDefault(); void close(); } }} />
				</label>
				<Button type="submit" disabled={!draft.trim()} class="min-h-11">{busy ? 'Saving...' : 'Save title'}</Button>
				<Button variant="ghost" onclick={() => void close()} class="min-h-11">Cancel</Button>
			</fieldset>
			{#if error}<p role="alert" class="mt-3 text-sm text-destructive">{error}</p>{/if}
		</form>
	{:else}
		<div class="flex items-start justify-between gap-4">
			<h1 class="min-w-0 break-words text-lg font-medium leading-relaxed tracking-tight sm:text-xl">{title}</h1>
			<Button bind:ref={trigger} variant="ghost" onclick={() => void open()} {disabled} class="min-h-11 shrink-0">Rename</Button>
		</div>
	{/if}
</div>
