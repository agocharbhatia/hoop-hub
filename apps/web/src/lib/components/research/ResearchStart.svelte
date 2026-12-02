<script lang="ts">
	import type { Snippet } from 'svelte';
	import { IconArrowUpRight } from '$lib/components/icons';
	let { suggestions, onselect, children, disabled = false }: {
		suggestions: { label: string; text: string }[];
		onselect: (question: string) => void;
		children: Snippet;
		disabled?: boolean;
	} = $props();
</script>

<section class="research-start" aria-labelledby="start-heading">
	<div class="start-intro">
		<h1 id="start-heading">Let’s talk basketball.</h1>
		<p>Ask about a player, a team, or a game.</p>
	</div>
	<div class="start-question">{@render children()}</div>
	<section class="start-examples" aria-labelledby="examples-heading">
		<h2 id="examples-heading" class="sr-only">Suggested questions</h2>
		<div class="example-list">
			{#each suggestions.slice(0, 3) as suggestion}
				<button type="button" {disabled} onclick={() => onselect(suggestion.text)} class="example-question" title={suggestion.text}>{suggestion.label}</button>
			{/each}
		</div>
		<details class="more-examples">
			<summary>More questions</summary>
			<div class="expanded-examples">
				{#each suggestions.slice(3) as suggestion}
					<button type="button" {disabled} onclick={() => onselect(suggestion.text)} class="expanded-question">
						<span><strong>{suggestion.label}</strong><span>{suggestion.text}</span></span>
						<IconArrowUpRight class="size-4 shrink-0" aria-hidden="true" />
					</button>
				{/each}
			</div>
		</details>
	</section>
</section>

<style>
	.research-start { width: min(100%, 720px); flex: 1; display: flex; flex-direction: column; justify-content: center; align-self: center; margin-inline: auto; padding: 64px 0 96px; }
	.start-intro { text-align: center; margin-bottom: 28px; }
	h1 { font-size: clamp(29px, 3vw, 38px); font-weight: 550; letter-spacing: -.045em; line-height: 1.2; text-wrap: balance; }
	.start-intro > p { margin-top: 12px; color: var(--color-muted-foreground); font-size: 15px; line-height: 1.6; }
	.start-question { width: 100%; min-width: 0; }
	.start-examples { margin-top: 18px; }
	.example-list { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; }
	.example-question { min-height: 44px; padding: 10px 16px; border: 1px solid var(--color-border); border-radius: 999px; font-size: 13px; line-height: 1.5; color: var(--color-muted-foreground); cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
	.example-question:hover { color: var(--color-foreground); background: var(--color-accent); border-color: var(--color-input); }
	.example-question:active { background: var(--color-selection); }
	button:disabled { opacity: .5; cursor: default; }
	.more-examples { margin-top: 6px; font-size: 12px; }
	.more-examples > summary { min-height: 44px; width: fit-content; margin-inline: auto; align-content: center; color: var(--color-muted-foreground); cursor: pointer; }
	.expanded-examples { display: grid; gap: 4px; margin-top: 8px; }
	.expanded-question { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 14px 16px; text-align: left; border-radius: 12px; cursor: pointer; }
	.expanded-question:hover { background: var(--color-accent); }
	.expanded-question strong { display: block; font-size: 13px; font-weight: 550; line-height: 1.7; }
	.expanded-question span span { display: block; margin-top: 4px; font-size: 13px; line-height: 1.7; color: var(--color-muted-foreground); }
	.expanded-question :global(svg) { color: var(--color-muted-foreground); }
	:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 4px; }
	@media (max-width: 640px) {
		.research-start { padding: 36px 0 56px; }
		.start-intro { margin-bottom: 24px; }
		.start-intro > p { font-size: 14px; }
		.start-examples { margin-top: 16px; }
		.example-list { gap: 8px; }
		.example-question { padding-inline: 12px; font-size: 12px; }
	}
</style>
