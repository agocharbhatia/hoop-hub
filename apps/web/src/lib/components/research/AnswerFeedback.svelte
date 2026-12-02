<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Textarea } from '$lib/components/ui/textarea';
	let { sessionId, turnId }: { sessionId: string; turnId: string } = $props();
	let open = $state(false);
	let sent = $state(false);
	let busy = $state(false);
	let kind = $state('incorrect_answer');
	let comment = $state('');
	let error = $state('');
	async function submit(event: SubmitEvent) {
		event.preventDefault(); if (busy) return;
		busy = true; error = '';
		try {
			const response = await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, turnId, kind, comment }) });
			if (!response.ok) { const result = await response.json(); throw new Error(result.error ?? 'Unable to send feedback.'); }
			sent = true; open = false; comment = '';
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Unable to send feedback.'; }
		finally { busy = false; }
	}
</script>

<div class="text-sm text-muted-foreground">
	{#if sent}<p role="status">Feedback received. The saved answer is linked to your report.</p>
	{:else}<Button variant="link" class="min-h-11 px-0 text-muted-foreground" onclick={() => open = !open} aria-expanded={open}>Report an issue with this answer</Button>{/if}
	{#if open}
		<form onsubmit={submit} class="mt-3 max-w-lg space-y-4 border-t border-border pt-4">
			<label class="grid gap-2">Issue
				<select bind:value={kind} disabled={busy} class="min-h-11 w-full border border-input bg-background px-3 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50 md:text-sm"><option value="incorrect_answer">Incorrect answer</option><option value="missing_data">Missing data or coverage</option><option value="video_problem">Video or export problem</option><option value="slow_response">Slow response</option><option value="other">Something else</option></select>
			</label>
			<label class="grid gap-2">What happened?<Textarea bind:value={comment} disabled={busy} required maxlength={2000} rows={3} placeholder="Tell us what you expected or which number looks wrong..." class="resize-y text-base md:text-sm" /></label>
			<p class="text-xs leading-5">This report includes the question and saved answer so the beta team can investigate.</p>
			{#if error}<p role="alert" class="text-destructive">{error}</p>{/if}
			<div class="flex flex-wrap items-center gap-2"><Button type="submit" class="min-h-11" disabled={busy || !comment.trim()}>{busy ? 'Sending...' : 'Send feedback'}</Button><Button variant="ghost" class="min-h-11" disabled={busy} onclick={() => open = false}>Cancel</Button></div>
		</form>
	{/if}
</div>
