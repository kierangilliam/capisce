<script lang="ts">
    import { inertia } from '@inertiajs/svelte';
    import type { GitHubPullRequest, Repository, User } from '@/lib/types';

    let {
        repository,
        pulls,
        error,
        user,
    }: {
        repository: Repository;
        pulls: GitHubPullRequest[];
        error: string | null;
        user?: User | null;
    } = $props();

    let query = $state('');
    let filtered = $derived(
        pulls.filter((pull) => {
            const needle = query.trim().toLowerCase();
            if (!needle) return true;
            return (
                pull.title.toLowerCase().includes(needle) ||
                pull.user_login.toLowerCase().includes(needle) ||
                String(pull.number).includes(needle)
            );
        }),
    );

    function format_date(iso: string): string {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return iso;
        return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    }
</script>

<svelte:head>
    <title>Pull requests · {repository.owner}/{repository.name} · Capisce Hub</title>
</svelte:head>

<header class="topbar">
    <a use:inertia href="/{repository.owner}/{repository.name}" class="repo-link">
        {repository.owner}/{repository.name}
    </a>
    <code class="branch-pill">{repository.default_branch}</code>
    <span class="spacer"></span>
    <a use:inertia href="/{repository.owner}/{repository.name}" class="topbar-btn">
        IDE
    </a>
    <span class="topbar-btn active">Pull requests ({pulls.length})</span>
    {#if !user}
        <a href="/auth/github/redirect" class="topbar-btn primary">Sign in</a>
    {/if}
</header>

<main class="page">
    <div class="header-row">
        <h1>Open pull requests</h1>
        <input
            type="search"
            class="filter"
            placeholder="Filter by title, author, or #…"
            bind:value={query}
        />
    </div>

    {#if error}
        <p class="error">Could not load pull requests from GitHub: {error}</p>
    {:else if filtered.length === 0}
        <p class="empty">
            {pulls.length === 0 ? 'No open pull requests.' : 'No pull requests match that filter.'}
        </p>
    {:else}
        <ul class="pr-list">
            {#each filtered as pull (pull.number)}
                <li class="pr-row">
                    <div class="pr-main">
                        <a
                            use:inertia
                            href="/{repository.owner}/{repository.name}/pull/{pull.number}"
                            class="pr-title"
                        >
                            {pull.title}
                        </a>
                        {#if pull.draft}
                            <span class="draft-badge">Draft</span>
                        {/if}
                        <span class="pr-spacer"></span>
                        <a
                            href={pull.html_url}
                            target="_blank"
                            rel="noreferrer"
                            class="gh-link"
                            title="Open on GitHub"
                        >
                            GitHub ↗
                        </a>
                    </div>
                    <div class="pr-meta">
                        <span>#{pull.number}</span>
                        <span>opened by {pull.user_login}</span>
                        <span><code>{pull.head_ref}</code> → <code>{pull.base_ref}</code></span>
                        <span>updated {format_date(pull.updated_at)}</span>
                    </div>
                </li>
            {/each}
        </ul>
    {/if}
</main>

<style>
    .topbar {
        display: flex;
        align-items: center;
        gap: 10px;
        height: var(--topbar-height);
        padding: 0 16px;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
    }
    .repo-link { font-weight: 600; color: var(--text); }
    .branch-pill {
        padding: 1px 8px;
        border-radius: 2em;
        background: #ddf4ff;
        color: var(--accent);
    }
    .spacer { flex: 1; }
    .topbar-btn {
        display: inline-flex;
        align-items: center;
        height: 28px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface-muted);
        color: var(--text);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
    }
    .topbar-btn:hover { background: var(--hover); text-decoration: none; }
    .topbar-btn.active {
        background: #ddf4ff;
        border-color: #54aeff;
        color: var(--accent);
    }
    .topbar-btn.primary {
        border-color: transparent;
        background: var(--open);
        color: #fff;
    }
    .page {
        max-width: 920px;
        margin: 0 auto;
        padding: 24px 16px 48px;
    }
    .header-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 16px;
    }
    h1 { margin: 0; font-size: 20px; }
    .filter {
        width: 260px;
        height: 32px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
    }
    .error { color: var(--danger); }
    .empty { color: var(--muted); }
    .pr-list {
        list-style: none;
        margin: 0;
        padding: 0;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
    }
    .pr-row {
        padding: 12px 16px;
        border-bottom: 1px solid var(--border-muted);
        background: var(--surface);
    }
    .pr-row:last-child { border-bottom: none; }
    .pr-row:hover { background: var(--surface-muted); }
    .pr-main {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 4px;
    }
    .pr-title {
        font-weight: 600;
        font-size: 14px;
        color: var(--text);
    }
    .pr-spacer { flex: 1; }
    .gh-link {
        font-size: 12px;
        color: var(--muted);
        white-space: nowrap;
    }
    .draft-badge {
        padding: 1px 7px;
        border: 1px solid var(--border);
        border-radius: 2em;
        font-size: 11px;
        color: var(--muted);
        background: var(--surface-muted);
    }
    .pr-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        font-size: 12px;
        color: var(--muted);
    }
</style>
