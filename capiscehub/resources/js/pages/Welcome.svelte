<script lang="ts">
    import { inertia } from '@inertiajs/svelte';
    import type { User } from '@/lib/types';

    let { name, status, user }: { name: string; status?: string | null; user?: User | null } = $props();
</script>

<svelte:head>
    <title>{name}</title>
</svelte:head>

<main class="landing">
    <div class="card">
        <h1>{name}</h1>
        <p class="subtitle">
            Review pull requests and track comprehension across <code>main</code> with custom <code>.capisce/</code>
            transforms and private agent comments.
        </p>
        {#if status}
            <p class="status">{status}</p>
        {/if}
        <div class="actions">
            {#if user}
                <a use:inertia href="/repositories" class="primary">Open repositories</a>
            {:else}
                <a href="/auth/github/redirect" class="primary">Sign in with GitHub</a>
            {/if}
        </div>
    </div>
</main>

<style>
    .landing {
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        background: var(--surface-muted);
    }
    .card {
        max-width: 480px;
        width: 100%;
        padding: 32px;
        border: 1px solid var(--border);
        border-radius: 12px;
        background: var(--surface);
    }
    h1 {
        margin: 0 0 8px;
        font-size: 24px;
    }
    .subtitle {
        margin: 0 0 20px;
        color: var(--muted);
    }
    .status {
        margin: 0 0 16px;
        padding: 8px 12px;
        border-radius: var(--radius);
        background: #fff8c5;
        color: var(--attention);
        font-size: 13px;
    }
    .actions {
        display: flex;
        gap: 12px;
    }
    .primary {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 36px;
        padding: 0 16px;
        border-radius: var(--radius);
        background: var(--open);
        color: #fff;
        font-weight: 600;
    }
    .primary:hover {
        text-decoration: none;
        filter: brightness(0.95);
    }
</style>
