<script lang="ts">
    import { Deferred, inertia, router } from '@inertiajs/svelte';
    import FocusBar from '@/components/focus/FocusBar.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import { xsrf_headers } from '@/lib/http';
    import type { GitHubUserRepository, Repository, User } from '@/lib/types';

    let {
        repositories,
        github_listing,
        user,
        github_connected: session_connected = true,
    }: {
        repositories: Repository[];
        github_listing?: { repositories: GitHubUserRepository[]; error: string | null; connected: boolean };
        user?: User | null;
        github_connected?: boolean;
    } = $props();

    let overlays = $state<{ open_command: () => void } | null>(null);

    // The GitHub repository list is a deferred prop, so tracked repositories render without waiting on GitHub.
    let github_repositories = $derived(github_listing?.repositories ?? []);
    let github_error = $derived(github_listing?.error ?? null);
    let github_connected = $derived(github_listing?.connected ?? session_connected);

    let search = $state('');
    let opening = $state<string | null>(null);
    let removing = $state<number | null>(null);
    let error = $state('');

    let tracked_slugs = $derived(
        new Set(repositories.map((repo) => `${repo.owner}/${repo.name}`.toLowerCase())),
    );

    let filtered_github = $derived(
        github_repositories.filter((repo) => {
            const needle = search.trim().toLowerCase();
            if (!needle) return true;
            return (
                repo.full_name.toLowerCase().includes(needle) ||
                (repo.description ?? '').toLowerCase().includes(needle)
            );
        }),
    );

    let manual_slug = $derived.by(() => {
        const cleaned = search
            .trim()
            .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
            .replace(/\.git$/i, '')
            .replace(/^\/+|\/+$/g, '');
        const parts = cleaned.split('/').filter(Boolean);
        return parts.length === 2 ? { owner: parts[0], name: parts[1] } : null;
    });

    async function track_and_open(owner: string, name: string, default_branch?: string) {
        const key = `${owner}/${name}`;
        opening = key;
        error = '';
        try {
            const response = await fetch('/api/repositories', {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({ owner, name, default_branch: default_branch ?? null }),
            });
            if (!response.ok) {
                const payload = (await response.json().catch(() => null)) as { message?: string } | null;
                throw new Error(payload?.message ?? `Could not add ${key}.`);
            }
            router.visit(`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
            opening = null;
        }
    }

    function reload_github_listing() {
        router.reload({ only: ['github_listing'] });
    }

    async function remove_repository(id: number | null) {
        if (id === null) return;
        removing = id;
        error = '';
        try {
            const response = await fetch(`/api/repositories/${id}`, {
                method: 'DELETE',
                headers: xsrf_headers(),
            });
            if (!response.ok) throw new Error('Could not remove repository.');
            router.reload({ only: ['repositories'] });
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        } finally {
            removing = null;
        }
    }
</script>

<svelte:head>
    <title>Repositories · Capisce Hub</title>
</svelte:head>

<FocusBar {user} {github_connected} on_command={() => overlays?.open_command()} auto_hide={false}>
    {#snippet title()}
        <a use:inertia href="/" class="brand">Capisce Hub</a>
    {/snippet}
</FocusBar>

<main class="page">
    {#if !user}
        <section class="signin-card">
            <h1>Sign in to Capisce Hub</h1>
            <p class="subtitle">
                Connect your GitHub account to browse your repositories, track comprehension across <code>main</code>,
                and review pull requests.
            </p>
            <a href="/auth/github/redirect" class="primary-btn">Sign in with GitHub</a>
        </section>
    {:else}
        {#if error}
            <p class="error">{error}</p>
        {/if}

        {#if repositories.length > 0}
            <section class="section">
                <h2>Tracked repositories</h2>
                <div class="list">
                    {#each repositories as repo (repo.id)}
                        <div class="row">
                            <a use:inertia={{ prefetch: 'hover' }} href="/{repo.owner}/{repo.name}" class="row-main">
                                <strong>{repo.owner}/{repo.name}</strong>
                                <span class="branch">{repo.default_branch}</span>
                            </a>
                            <button
                                type="button"
                                class="remove-btn"
                                disabled={removing === repo.id}
                                title="Remove from tracked list"
                                onclick={() => void remove_repository(repo.id)}
                            >
                                {removing === repo.id ? 'Removing…' : 'Remove'}
                            </button>
                        </div>
                    {/each}
                </div>
            </section>
        {/if}

        <section class="section">
            <div class="section-header">
                <h2>Your GitHub repositories</h2>
                <input
                    type="search"
                    class="search-input"
                    placeholder="Search repositories or paste owner/repo…"
                    bind:value={search}
                />
            </div>

            {#if manual_slug && !filtered_github.some((r) => r.full_name.toLowerCase() === `${manual_slug.owner}/${manual_slug.name}`.toLowerCase())}
                <div class="manual-banner">
                    <span>Open <code>{manual_slug.owner}/{manual_slug.name}</code> directly</span>
                    <button
                        type="button"
                        class="open-btn"
                        disabled={opening === `${manual_slug.owner}/${manual_slug.name}`}
                        onclick={() => void track_and_open(manual_slug.owner, manual_slug.name)}
                    >
                        {opening === `${manual_slug.owner}/${manual_slug.name}` ? 'Opening…' : 'Open'}
                    </button>
                </div>
            {/if}

            <Deferred data="github_listing">
                {#snippet fallback()}
                    <div class="list">
                        <p class="empty" role="status">Loading your GitHub repositories…</p>
                    </div>
                {/snippet}
                {#snippet rescue({ reloading })}
                    <p class="error">
                        Could not load repositories from GitHub.
                        <button type="button" class="open-btn" disabled={reloading} onclick={reload_github_listing}>
                            {reloading ? 'Retrying…' : 'Retry'}
                        </button>
                    </p>
                {/snippet}
                {#if github_error}
                    <p class="error">Could not load repositories from GitHub: {github_error}</p>
                {/if}
                <div class="list">
                    {#if filtered_github.length === 0}
                        <p class="empty">
                            {github_repositories.length === 0
                                ? 'No GitHub repositories found for this account.'
                                : 'No repositories match that search.'}
                        </p>
                    {:else}
                        {#each filtered_github as repo (repo.full_name)}
                            {@const is_tracked = tracked_slugs.has(repo.full_name.toLowerCase())}
                            <div class="row">
                                <button
                                    type="button"
                                    class="row-pick"
                                    disabled={opening === repo.full_name}
                                    onclick={() => void track_and_open(repo.owner, repo.name, repo.default_branch)}
                                >
                                    <div class="repo-top">
                                        <strong>{repo.full_name}</strong>
                                        {#if repo.private}
                                            <span class="pill private">Private</span>
                                        {/if}
                                        {#if is_tracked}
                                            <span class="pill tracked">Tracked</span>
                                        {/if}
                                        <span class="branch">{repo.default_branch}</span>
                                    </div>
                                    {#if repo.description}
                                        <p class="desc">{repo.description}</p>
                                    {/if}
                                </button>
                                <button
                                    type="button"
                                    class="open-btn"
                                    disabled={opening === repo.full_name}
                                    onclick={() => void track_and_open(repo.owner, repo.name, repo.default_branch)}
                                >
                                    {opening === repo.full_name ? 'Opening…' : 'Open'}
                                </button>
                            </div>
                        {/each}
                    {/if}
                </div>
            </Deferred>
        </section>
    {/if}
</main>

<IdeOverlays bind:this={overlays} />

<style>
    .brand { font-weight: 700; color: var(--text); }
    .page {
        max-width: 860px;
        margin: 0 auto;
        padding: 28px 16px 56px;
    }
    .signin-card {
        max-width: 460px;
        margin: 64px auto 0;
        padding: 32px;
        border: 1px solid var(--border);
        border-radius: 10px;
        background: var(--surface);
        text-align: center;
    }
    .signin-card h1 { margin: 0 0 10px; font-size: 22px; }
    .subtitle { margin: 0 0 22px; color: var(--muted); font-size: 14px; }
    .primary-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 38px;
        padding: 0 18px;
        border-radius: var(--radius);
        background: var(--open);
        color: #fff;
        font-weight: 600;
        font-size: 14px;
    }
    .primary-btn:hover { text-decoration: none; filter: brightness(0.95); }
    .section { margin-bottom: 28px; }
    .section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 12px;
    }
    h2 { margin: 0 0 12px; font-size: 16px; }
    .section-header h2 { margin: 0; }
    .search-input {
        width: 320px;
        max-width: 100%;
        height: 34px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font-size: 13px;
    }
    .manual-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 14px;
        margin-bottom: 12px;
        border: 1px solid #54aeff;
        border-radius: var(--radius);
        background: #ddf4ff;
        font-size: 13px;
    }
    .error { color: var(--danger); font-size: 13px; margin: 0 0 12px; }
    .list {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
        background: var(--surface);
    }
    .empty { padding: 18px 16px; margin: 0; color: var(--muted); font-size: 13px; }
    .row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 10px 14px;
        border-bottom: 1px solid var(--border-muted);
    }
    .row:last-child { border-bottom: none; }
    .row:hover { background: var(--surface-muted); }
    .row-main {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--text);
    }
    .row-main:hover { text-decoration: none; }
    .row-pick {
        flex: 1;
        min-width: 0;
        border: none;
        background: none;
        padding: 0;
        text-align: left;
        color: var(--text);
    }
    .repo-top {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
    }
    .desc {
        margin: 4px 0 0;
        font-size: 12.5px;
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .pill {
        padding: 1px 7px;
        border-radius: 2em;
        font-size: 11px;
        font-weight: 600;
    }
    .pill.private {
        border: 1px solid var(--border);
        color: var(--muted);
        background: var(--surface-muted);
    }
    .pill.tracked {
        background: #dafbe1;
        color: #1a7f37;
    }
    .branch {
        padding: 1px 8px;
        border-radius: 2em;
        background: #ddf4ff;
        color: var(--accent);
        font-family: var(--mono);
        font-size: 11.5px;
    }
    .open-btn {
        flex: none;
        height: 28px;
        padding: 0 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--text);
        font-size: 12px;
        font-weight: 600;
    }
    .open-btn:hover { background: var(--hover); }
    .remove-btn {
        flex: none;
        height: 26px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--muted);
        font-size: 11.5px;
    }
    .remove-btn:hover { color: var(--danger); border-color: var(--danger); }
    /* Focus */
    .brand { color: var(--text); font-weight: 700; letter-spacing: -0.01em; }
    .brand:hover { text-decoration: none; }
    .page { max-width: 820px; }
    .signin-card { border: 0; background: none; text-align: center; }
    .signin-card h1 { font-size: 30px; letter-spacing: -0.03em; }
    .primary-btn { border: 0; border-radius: 10px; background: var(--f-ink); }
    .search-input { border: 0; border-radius: 10px; background: var(--f-panel); }
    .search-input:focus { outline: 2px solid var(--f-ink); outline-offset: -2px; background: #fff; }
    .list { border: 0; }
    .row { border-radius: 12px; border-bottom-color: var(--f-line-soft); }
    .row:hover { background: #fafafa; }
    .open-btn { border: 0; border-radius: 8px; background: var(--f-panel); }
    .open-btn:hover { background: var(--f-panel-2); }
    .branch { border-radius: 6px; background: var(--f-panel); color: var(--muted); }
    .manual-banner { border: 0; border-radius: 12px; background: var(--f-panel); }
</style>
