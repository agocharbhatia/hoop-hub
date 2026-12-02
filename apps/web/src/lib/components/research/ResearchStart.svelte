<script lang="ts">
	import type { Snippet } from 'svelte';
	import { IconArrowUpRight } from '$lib/components/icons';
	let { suggestions, onselect, children, disabled = false }: {
		suggestions: { label: string; text: string }[];
		onselect: (question: string) => void;
		children: Snippet;
		disabled?: boolean;
	} = $props();
	const descriptions: Record<string, string> = {
		'Volume & efficiency': 'Compare three-point shooters across the league.',
		'Film + shot chart': 'Find Kawhi Leonard’s pull-up threes and available clips.',
		'Shooting profile': 'Explore where Stephen Curry takes and makes shots.'
	};
</script>

<section class="research-start" aria-labelledby="start-heading">
	<div class="start-intro">
		<h1 id="start-heading">Research the game.</h1>
		<p>Ask an NBA question. Get sourced stats, interactive charts, and available film.</p>
	</div>
	<div class="start-workbench">
		<div class="start-question">{@render children()}</div>
		<section class="start-examples" aria-labelledby="examples-heading">
			<h2 id="examples-heading">Need a starting point?</h2>
			<p class="examples-help">Choose a question to edit before asking.</p>
			<div class="example-list">
				{#each suggestions.slice(0, 3) as suggestion}
					<button type="button" {disabled} onclick={() => onselect(suggestion.text)} class="example-question">
						<span><strong>{suggestion.label}</strong><span>{descriptions[suggestion.label] ?? suggestion.text}</span></span>
						<IconArrowUpRight class="size-4 shrink-0" aria-hidden="true" />
					</button>
				{/each}
			</div>
			<details class="more-examples">
				<summary>More questions</summary>
				<div class="example-list">
					{#each suggestions.slice(3) as suggestion}
						<button type="button" {disabled} onclick={() => onselect(suggestion.text)} class="example-question">
							<span><strong>{suggestion.label}</strong><span>{suggestion.text}</span></span>
							<IconArrowUpRight class="size-4 shrink-0" aria-hidden="true" />
						</button>
					{/each}
				</div>
			</details>
		</section>
	</div>
</section>

<style>
	.research-start { padding: clamp(40px, 7vh, 76px) 0 24px; }
	.start-intro { max-width: 760px; margin-bottom: 38px; }
	h1 { font-size: clamp(30px, 3.2vw, 44px); font-weight: 600; letter-spacing: -.065em; line-height: 1.2; text-wrap: balance; }
	.start-intro > p { max-width: 57ch; margin-top: 18px; color: var(--color-muted-foreground); font-size: 15px; line-height: 1.8; }
	.start-workbench { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(280px, 1fr); gap: 48px; align-items: start; }
	.start-question { min-width: 0; }
	.start-examples { min-width: 0; border-left: 1px solid var(--color-border); padding-left: 32px; }
	h2 { font-size: 13px; font-weight: 600; line-height: 1.6; }
	.examples-help { color: var(--color-muted-foreground); font-size: 12px; line-height: 1.7; margin-top: 5px; }
	.example-list { display: grid; margin-top: 14px; }
	.example-question { width: 100%; display: flex; justify-content: space-between; gap: 16px; padding: 16px 0; text-align: left; cursor: pointer; border-bottom: 1px solid var(--color-border); }
	.example-question:disabled { opacity: .5; cursor: default; }
	.example-question > span { min-width: 0; }
	.example-question strong { display: block; font-size: 13px; font-weight: 500; color: var(--color-foreground); line-height: 1.7; }
	.example-question span span { display: block; margin-top: 5px; font-size: 12px; line-height: 1.75; color: var(--color-muted-foreground); }
	.example-question :global(svg) { color: var(--color-muted-foreground); margin-top: 3px; transition: transform 140ms ease; }
	.example-question:hover strong, .example-question:hover :global(svg) { color: var(--color-action); }
	.example-question:active { background: var(--color-accent); }
	.more-examples { font-size: 12px; margin-top: 9px; }
	.more-examples > summary { min-height: 44px; align-content: center; width: fit-content; color: var(--color-muted-foreground); cursor: pointer; }
	.more-examples .example-list { margin-top: 0; }
	:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 4px; }
	@media (prefers-reduced-motion: reduce) { .example-question :global(svg) { transition: none; } }
	@media (max-width: 850px) {
		.research-start { padding-top: 36px; }
		.start-intro { margin-bottom: 28px; }
		.start-workbench { grid-template-columns: minmax(0, 1fr); gap: 36px; }
		.start-examples { padding-left: 0; padding-top: 24px; border-left: none; border-top: 1px solid var(--color-border); }
		h1 { font-size: clamp(28px, 7vw, 38px); }
	}
</style>
