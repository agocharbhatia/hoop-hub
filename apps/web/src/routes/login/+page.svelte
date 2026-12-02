<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { IconArrowRight, IconBallBasketball } from '$lib/components/icons';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Badge } from '$lib/components/ui/badge';
	import ThemeToggle from '$lib/components/ThemeToggle.svelte';
	let email = $state('');
	let password = $state('');
	let token = $state('');
	let busy = $state(false);
	let error = $state('');
	$effect(() => {
		// Fragments never reach server access logs or referrer headers.
		token = new URLSearchParams(page.url.hash.slice(1)).get('invite') ?? '';
	});
	async function submit(event: SubmitEvent) {
		event.preventDefault(); if (busy) return;
		busy = true; error = '';
		try {
			const response = await fetch(token ? '/api/auth/redeem' : '/api/auth/sign-in', {
				method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(token ? { token, password } : { email, password })
			});
			const data = await response.json();
			if (!response.ok) throw new Error(data.error ?? 'Unable to sign in.');
			password = ''; token = ''; await goto('/', { invalidateAll: true, replaceState: true });
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Unable to sign in. Try again.'; }
		finally { busy = false; }
	}
</script>

<svelte:head><title>{token ? 'Welcome' : 'Sign in'} · Hoop Hub</title><meta name="robots" content="noindex,nofollow" /></svelte:head>
<div class="absolute right-4 top-4"><ThemeToggle /></div>
<main class="mx-auto flex w-full max-w-5xl flex-1 items-center px-6 py-14 sm:py-24">
	<div class="grid w-full gap-12 md:grid-cols-2 md:gap-20">
		<section>
			<a href="/" class="mb-12 flex items-center gap-2.5 text-lg font-semibold"><IconBallBasketball class="size-7 text-action" aria-hidden="true" />Hoop Hub <Badge variant="secondary">Beta</Badge></a>
			<p class="text-xs text-muted-foreground">Your NBA research workspace</p>
			<h1 class="mt-4 text-4xl font-medium leading-tight tracking-tight">From a question<br />to the evidence.</h1>
			<p class="mt-5 max-w-sm text-sm leading-7 text-muted-foreground">Explore stats, inspect shots and watch the matching film. Keep your research and follow up whenever an answer sparks another question.</p>
		</section>
		<section class="self-center border border-border bg-card p-6 sm:p-8">
			<h2 class="text-xl font-medium tracking-tight">{token ? 'Make yourself at home' : 'Welcome back'}</h2>
			<p class="mt-2 text-sm leading-6 text-muted-foreground">{token ? 'Choose a password to activate your invitation.' : 'Sign in to your private research workspace.'}</p>
			<form onsubmit={submit} aria-busy={busy} class="mt-7 space-y-5">
				{#if !token}<div><label for="email" class="mb-2 block text-xs font-medium">Email</label><Input id="email" type="email" autocomplete="username" bind:value={email} maxlength={254} required disabled={busy} class="h-11 text-sm" /></div>{/if}
				<div><label for="password" class="mb-2 block text-xs font-medium">{token ? 'Create a password' : 'Password'}</label><Input id="password" type="password" autocomplete={token ? 'new-password' : 'current-password'} bind:value={password} minlength={token ? 15 : undefined} maxlength={128} required disabled={busy} class="h-11 text-sm" />{#if token}<p class="mt-2 text-xs leading-5 text-muted-foreground">At least 15 characters. Try a memorable passphrase.</p>{/if}</div>
				{#if error}<p role="alert" class="text-sm leading-6 text-destructive">{error}</p>{/if}
				<Button type="submit" disabled={busy} class="min-h-11 w-full text-sm">{busy ? 'One moment…' : token ? 'Start researching' : 'Sign in'}<IconArrowRight class="size-4" aria-hidden="true" /></Button>
			</form>
			{#if token}<Button variant="link" disabled={busy} onclick={() => { token = ''; password = ''; error = ''; }} class="mt-4 min-h-11 px-0 text-xs text-action">Already activated? Sign in</Button>{/if}
			<p class="mt-6 text-xs leading-6 text-muted-foreground">Access is by invitation. For an expired invite or a password reset, ask the person who invited you for a new link.</p>
		</section>
	</div>
</main>
