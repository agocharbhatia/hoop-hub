<script lang="ts">
	import { onMount } from 'svelte';
	import SunLine from 'remixicon-svelte/icons/sun-line';
	import MoonLine from 'remixicon-svelte/icons/moon-line';
	import { Button } from '$lib/components/ui/button';
	let dark = $state(false);
	onMount(() => {
		const sync = () => { dark = document.documentElement.dataset.theme === 'dark'; };
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
		return () => observer.disconnect();
	});

	/** A browser preference is enough; changing theme never alters saved research. */
	function toggleTheme() {
		dark = !dark;
		const theme = dark ? 'dark' : 'light';
		document.documentElement.dataset.theme = theme;
		document.documentElement.classList.toggle('dark', dark);
		document.documentElement.classList.toggle('light', !dark);
		try { localStorage.setItem('hoop-hub-theme', theme); } catch { /* Keep the current tab usable when storage is unavailable. */ }
	}
</script>

<Button variant="ghost" size="icon" class="min-h-11 min-w-11" onclick={toggleTheme} aria-label={dark ? 'Use light theme' : 'Use dark theme'} title={dark ? 'Use light theme' : 'Use dark theme'}>
	{#if dark}<SunLine class="size-4" aria-hidden="true" />{:else}<MoonLine class="size-4" aria-hidden="true" />{/if}
</Button>
