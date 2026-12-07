<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import type { User } from '@/lib/types';

    let {
        status,
        message,
        user,
        github_connected = true,
    }: {
        status: number;
        message?: string;
        user?: User | null;
        github_connected?: boolean;
    } = $props();
</script>

<svelte:head>
    <title>{status}</title>
</svelte:head>

<main class="error-page">
    <h1>{status}</h1>
    <p>{message ?? 'Something went wrong.'}</p>
    <a href="/">Go home</a>
    {#if user}
        {#if !github_connected}
            <a href="/auth/github/redirect">Reconnect GitHub</a>
        {/if}
        <button type="button" onclick={() => router.post('/logout')}>Sign out</button>
    {/if}
</main>

<style>
    .error-page {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        color: var(--muted);
    }
    h1 {
        margin: 0;
        color: var(--text);
        font-size: 40px;
    }
</style>
