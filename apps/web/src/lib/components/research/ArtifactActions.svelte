<script lang="ts">
	import { IconDownload, IconPhoto, IconPin } from '$lib/components/icons';
	import { Button } from '$lib/components/ui/button';
	import type { QueryAnswerArtifact } from '$lib/contracts/answer-response';
	import type { ArtifactExportContext } from '$lib/presentation/artifact-export';
	import { downloadArtifactCsv, downloadArtifactPng } from '$lib/presentation/artifact-export';
	import PinArtifactDialog from './PinArtifactDialog.svelte';
	let { artifact, context = {}, sessionId, turnId, artifactIndex, disabled = false }: { artifact: QueryAnswerArtifact; context?: ArtifactExportContext; sessionId?: string; turnId?: string; artifactIndex: number; disabled?: boolean } = $props();
	let pinOpen = $state(false), exporting = $state(false), error = $state('');
	async function png() { if (exporting) return; exporting = true; error = ''; try { await downloadArtifactPng(artifact, context); } catch (cause) { error = cause instanceof Error ? cause.message : 'Image export could not finish.'; } finally { exporting = false; } }
	function csv() { error = ''; try { downloadArtifactCsv(artifact, context); } catch { error = 'Data export could not finish.'; } }
</script>


<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Finding actions">
	{#if sessionId && turnId}
		<Button variant="secondary" size="sm" class="min-h-10" onclick={(event) => { event.currentTarget.focus({ preventScroll: true }); pinOpen = true; }} {disabled} aria-label="Pin finding to a board">
			<IconPin class="size-4" aria-hidden="true" />Pin to board
		</Button>
	{/if}
	<Button variant="ghost" size="sm" class="min-h-10 text-muted-foreground" onclick={csv} {disabled} aria-label="Export finding as CSV">
		<IconDownload class="size-4" aria-hidden="true" />CSV
	</Button>
	<Button variant="ghost" size="sm" class="min-h-10 text-muted-foreground" onclick={() => void png()} disabled={exporting || disabled} aria-busy={exporting} aria-label="Export finding as PNG">
		<IconPhoto class="size-4" aria-hidden="true" />{exporting ? 'Preparing image...' : 'Image'}
	</Button>
</div>
{#if error}<p class="py-2 text-sm leading-6 text-warning" role="alert">{error}</p>{/if}
{#if sessionId && turnId}<PinArtifactDialog open={pinOpen} {sessionId} {turnId} {artifactIndex} view={context.view} question={context.question} onclose={() => pinOpen = false} />{/if}
