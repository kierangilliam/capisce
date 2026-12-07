<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target } from '@/lib/shortcuts';
    import type { GitHubPullRequest, Repository, User } from '@/lib/types';

    let {
        repository,
        pulls,
        state: pr_state = 'open',
        error,
        user,
        github_connected = true,
    }: {
        repository: Repository;
        pulls: GitHubPullRequest[];
        state?: string;
        error: string | null;
        user?: User | null;
        github_connected?: boolean;
    } = $props();

    const STATES = [
        { id: 'open', label: 'Open', combo: 'mod+o' },
        { id: 'merged', label: 'Merged', combo: '2' },
        { id: 'closed', label: 'Closed', combo: '3' },
        { id: 'all', label: 'All', combo: '4' },
    ] as const;

    function state_href(id: string): string {
        return `/${repository.owner}/${repository.name}/pulls${id === 'open' ? '' : `?state=${id}`}`;
    }

    function show_state(id: string) {
        if (id !== pr_state) router.visit(state_href(id));
    }

    // Cmd/Ctrl+O jumps to Open; bare 1-4 pick a state tab (mirrors the file filters on a PR).
    function handle_keydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
            event.preventDefault();
            show_state('open');
            return;
        }
        if (mod || event.altKey || event.shiftKey || is_typing_target(event.target)) return;
        if (event.key < '1' || event.key > '4' || event.key.length !== 1) return;
        const tab = STATES[Number(event.key) - 1];
        if (tab) {
            event.preventDefault();
            show_state(tab.id);
        }
    }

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

    function state_label(pull: GitHubPullRequest): string {
        if (pull.merged) return 'Merged';
        if (pull.draft) return 'Draft';
        return pull.state === 'open' ? 'Open' : 'Closed';
    }
</script>

<svelte:window onkeydown={handle_keydown} />

<svelte:head>
    <title>Pull requests · {repository.owner}/{repository.name} · Capisce Hub</title>
</svelte:head>

<header class="topbar">
    <a use:inertia href="/{repository.owner}/{repository.name}" class="repo-link">
        {repository.owner}/{repository.name}
    </a>
    <code class="branch-pill">{repository.default_branch}</code>
    <span class="spacer"></span>
    <a use:inertia={{ prefetch: 'hover' }} href="/{repository.owner}/{repository.name}" class="topbar-btn">
        IDE
    </a>
    <span class="topbar-btn active">Pull requests ({pulls.length})</span>
    {#if user}
        {#if !github_connected}
            <a href="/auth/github/redirect" class="topbar-btn primary">Reconnect GitHub</a>
        {/if}
        <button type="button" class="topbar-btn" onclick={() => router.post('/logout')}>Sign out</button>
    {:else}
        <a href="/auth/github/redirect" class="topbar-btn primary">Sign in</a>
    {/if}
</header>

<main class="page">
    <div class="header-row">
        <div class="state-tabs" role="tablist" aria-label="Pull request state">
            {#each STATES as tab, index (tab.id)}
                <a
                    use:inertia
                    href={state_href(tab.id)}
                    role="tab"
                    aria-selected={pr_state === tab.id}
                    class="state-tab"
                    class:active={pr_state === tab.id}
                    title="{tab.label} ({tab.id === 'open' ? `${shortcut_label(tab.combo)} or 1` : index + 1})"
                >
                    {tab.label}
                    <ShortcutHint combo={tab.combo} />
                </a>
            {/each}
        </div>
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
            {pulls.length === 0 ? `No ${pr_state === 'all' ? '' : `${pr_state} `}pull requests.` : 'No pull requests match that filter.'}
        </p>
    {:else}
        <ul class="pr-list">
            {#each filtered as pull (pull.number)}
                {@const badge = state_label(pull)}
                <li class="pr-row">
                    <div class="pr-main">
                        <span class="state-badge {badge.toLowerCase()}">{badge}</span>
                        <a
                            use:inertia={{ prefetch: 'hover' }}
                            href="/{repository.owner}/{repository.name}/pull/{pull.number}"
                            class="pr-title"
                        >
                            {pull.title}
                        </a>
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

<IdeOverlays owner={repository.owner} name={repository.name} />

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
    .state-tabs {
        display: inline-flex;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface-muted);
    }
    .state-tab {
        position: relative;
        display: inline-flex;
        align-items: center;
        height: 30px;
        padding: 0 12px;
        border-right: 1px solid var(--border);
        font-size: 12.5px;
        font-weight: 500;
        color: var(--muted);
        text-decoration: none;
    }
    .state-tab:first-child { border-radius: var(--radius) 0 0 var(--radius); }
    .state-tab:last-child { border-right: none; border-radius: 0 var(--radius) var(--radius) 0; }
    .state-tab:hover { background: var(--hover); color: var(--text); text-decoration: none; }
    .state-tab.active {
        background: var(--surface);
        color: var(--text);
        font-weight: 600;
    }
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
    .state-badge {
        padding: 1px 7px;
        border-radius: 2em;
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
    }
    .state-badge.open { background: #dafbe1; color: #1a7f37; }
    .state-badge.merged { background: #fbefff; color: #8250df; }
    .state-badge.closed { background: #ffebe9; color: var(--danger); }
    .state-badge.draft { background: var(--surface-muted); color: var(--muted); border: 1px solid var(--border); }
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
    .pr-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        font-size: 12px;
        color: var(--muted);
    }
</style>
