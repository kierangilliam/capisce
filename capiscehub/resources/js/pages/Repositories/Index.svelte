<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import { xsrf_headers } from '@/lib/http';
    import type { Repository, User } from '@/lib/types';

    let { repositories, user }: { repositories: Repository[]; user?: User | null } = $props();
    let slug = $state('');
    let branch = $state('main');
    let saving = $state(false);
    let error = $state('');

    async function add_repository(event: SubmitEvent) {
        event.preventDefault();
        const parts = slug.trim().split('/').filter(Boolean);
        if (parts.length !== 2) {
            error = 'Enter a repository as owner/name.';
            return;
        }
        saving = true;
        error = '';
        try {
            const response = await fetch('/api/repositories', {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({ owner: parts[0], name: parts[1], default_branch: branch.trim() || 'main' }),
            });
            if (!response.ok) throw new Error('Could not add repository.');
            slug = '';
            router.reload();
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        } finally {
            saving = false;
        }
    }
</script>

<svelte:head>
    <title>Repositories · Capisce</title>
</svelte:head>

<header class="topbar">
    <a use:inertia href="/" class="brand">Capisce</a>
    <span class="spacer"></span>
    {#if user}
        <span class="user">{user.github_login ?? user.name}</span>
    {:else}
        <a href="/auth/github/redirect">Sign in with GitHub</a>
    {/if}
</header>

<main class="page">
    <h1>Repositories</h1>
    <form class="add-form" onsubmit={add_repository}>
        <input type="text" placeholder="owner/repo" bind:value={slug} />
        <input type="text" placeholder="main" bind:value={branch} class="branch-input" />
        <button type="submit" disabled={saving || !slug.trim()}>
            {saving ? 'Adding…' : 'Add repository'}
        </button>
    </form>
    {#if error}
        <p class="error">{error}</p>
    {/if}
    <div class="list">
        {#if repositories.length === 0}
            <p class="empty">No repositories yet. Add one above to explore its main branch.</p>
        {:else}
            {#each repositories as repo (repo.id)}
                <a use:inertia href="/{repo.owner}/{repo.name}" class="row">
                    <strong>{repo.owner}/{repo.name}</strong>
                    <span class="branch">{repo.default_branch}</span>
                </a>
            {/each}
        {/if}
    </div>
</main>

<style>
    .topbar {
        display: flex;
        align-items: center;
        gap: 12px;
        height: var(--topbar-height);
        padding: 0 16px;
        border-bottom: 1px solid var(--border);
    }
    .brand {
        font-weight: 700;
        color: var(--text);
    }
    .spacer { flex: 1; }
    .user { color: var(--muted); font-size: 13px; }
    .page {
        max-width: 820px;
        margin: 0 auto;
        padding: 24px 16px;
    }
    h1 { margin: 0 0 16px; font-size: 20px; }
    .add-form {
        display: flex;
        gap: 8px;
        margin-bottom: 16px;
    }
    .add-form input {
        flex: 1;
        height: 34px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
    }
    .add-form .branch-input {
        flex: 0 0 120px;
    }
    .add-form button {
        height: 34px;
        padding: 0 14px;
        border: none;
        border-radius: var(--radius);
        background: var(--open);
        color: #fff;
        font-weight: 600;
    }
    .error { color: var(--danger); font-size: 13px; }
    .list {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
    }
    .empty { padding: 16px; margin: 0; color: var(--muted); }
    .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        color: var(--text);
        border-bottom: 1px solid var(--border-muted);
    }
    .row:last-child { border-bottom: none; }
    .row:hover { background: var(--surface-muted); text-decoration: none; }
    .branch {
        padding: 1px 8px;
        border-radius: 2em;
        background: #ddf4ff;
        color: var(--accent);
        font-family: var(--mono);
        font-size: 12px;
    }
</style>
