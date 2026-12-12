<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import Dock from '@/components/focus/Dock.svelte';
    import FocusBar from '@/components/focus/FocusBar.svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import MenuButton from '@/components/focus/MenuButton.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import RepositorySettingsModal from '@/components/RepositorySettingsModal.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import { group_pull_stacks, type PullListRow } from '@/lib/pr_stacks';
    import { tidy_menu, type MenuEntry } from '@/lib/menu';
    import { viewport } from '@/lib/viewport.svelte';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target } from '@/lib/shortcuts';
    import type { GitHubPullRequest, Repository, User } from '@/lib/types';
    import { UNCONFIGURED_VIEWED_SETTINGS, type ViewedSettings } from '@/lib/viewed_globs';

    let {
        repository,
        viewed_settings = UNCONFIGURED_VIEWED_SETTINGS,
        pulls,
        open_count = null,
        state: pr_state = 'open',
        error,
        user,
        github_connected = true,
    }: {
        repository: Repository;
        viewed_settings?: ViewedSettings;
        pulls: GitHubPullRequest[];
        /** Open pull requests, whichever state tab is showing; null when GitHub couldn't say. */
        open_count?: number | null;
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

    function pull_href(number: number): string {
        return `/${repository.owner}/${repository.name}/pull/${number}`;
    }

    let filter_el = $state<HTMLInputElement | null>(null);
    let overlays = $state<{ open_command: () => void; open_shortcuts: () => void } | null>(null);
    let repo_href = $derived(`/${repository.owner}/${repository.name}`);

    // Cmd/Ctrl+O jumps to Open; Cmd/Ctrl+1-9 open the first nine pull requests on screen; bare 1-4
    // pick a state tab (mirrors the file filters on a PR); / focuses the filter.
    function handle_keydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
            event.preventDefault();
            show_state('open');
            return;
        }
        if (mod && !event.shiftKey && !event.altKey && /^Digit[1-9]$/.test(event.code)) {
            const target = jump_targets[Number(event.code.slice(5)) - 1];
            if (target) {
                event.preventDefault();
                router.visit(pull_href(target.number));
            }
            return;
        }
        if (mod || event.altKey || is_typing_target(event.target)) return;
        if (event.key === '/') {
            event.preventDefault();
            filter_el?.focus();
            filter_el?.select();
            return;
        }
        if (event.shiftKey) return;
        if (event.key < '1' || event.key > '4' || event.key.length !== 1) return;
        const tab = STATES[Number(event.key) - 1];
        if (tab) {
            event.preventDefault();
            show_state(tab.id);
        }
    }

    let settings_open = $state(false);
    let settings_suggest = $state(false);
    let can_edit_settings = $derived(Boolean(user));
    let callout_key = $derived(`capisce:review-faster-dismissed:${repository.owner}/${repository.name}`);
    let callout_dismissed = $state(true);
    let show_callout = $derived(can_edit_settings && !viewed_settings.configured && !callout_dismissed);
    let list_entries = $derived<MenuEntry[]>(
        tidy_menu([
            { label: 'Code', icon: 'files', href: `/${repository.owner}/${repository.name}` },
            can_edit_settings && { label: 'Review settings…', icon: 'gear', run: () => open_settings(false) },
            Boolean(repository.html_url) && { label: 'Open on GitHub', icon: 'ext', href: `${repository.html_url}/pulls`, external: true },
            !viewport.compact && { label: 'Keyboard shortcuts', icon: 'kbd', hint: shortcut_label('mod+/'), run: () => overlays?.open_shortcuts() },
            viewport.compact && { kind: 'sep' },
            viewport.compact && user && { label: 'Your repositories', icon: 'repo', href: '/repositories' },
            viewport.compact && user && { label: 'Sign out', icon: 'signout', run: () => router.post('/logout') },
            viewport.compact && !user && { label: 'Sign in with GitHub', icon: 'user', run: () => (window.location.href = '/auth/github/redirect') },
        ]),
    );

    $effect(() => {
        try {
            callout_dismissed = localStorage.getItem(callout_key) === '1';
        } catch {
            callout_dismissed = false;
        }
    });

    function dismiss_callout() {
        callout_dismissed = true;
        try {
            localStorage.setItem(callout_key, '1');
        } catch {
            // ignore storage errors
        }
    }

    function open_settings(suggest: boolean) {
        settings_suggest = suggest;
        settings_open = true;
    }

    let query = $state('');
    let needle = $derived(query.trim().toLowerCase());

    function matches(pull: GitHubPullRequest): boolean {
        return (
            !needle ||
            pull.title.toLowerCase().includes(needle) ||
            pull.user_login.toLowerCase().includes(needle) ||
            String(pull.number).includes(needle)
        );
    }

    let rows = $derived(group_pull_stacks(pulls));
    let filtered = $derived(
        rows.filter((row) => (row.kind === 'pull' ? matches(row.pull) : row.pulls.some(matches))),
    );

    let expanded_stacks = $state<Record<string, boolean>>({});

    function stack_open(row: Extract<PullListRow, { kind: 'stack' }>): boolean {
        return Boolean(expanded_stacks[row.key]) || Boolean(needle);
    }

    function toggle_stack(key: string) {
        expanded_stacks = { ...expanded_stacks, [key]: !expanded_stacks[key] };
    }

    // What Cmd/Ctrl+1-9 open, in screen order: each pull request row, a collapsed stack (its bottom
    // pull request, whose title it shows), or each member of an open stack.
    let jump_targets = $derived(
        filtered
            .flatMap((row) => {
                if (row.kind === 'pull') return [{ key: `pull-${row.pull.number}`, number: row.pull.number }];
                if (!stack_open(row)) return [{ key: row.key, number: row.pulls[0].number }];
                return row.pulls.map((member) => ({ key: `pull-${member.number}`, number: member.number }));
            })
            .slice(0, 9),
    );
    let jump_index = $derived(new Map(jump_targets.map((target, index) => [target.key, index + 1])));

    function stack_authors(stack: GitHubPullRequest[]): string {
        return [...new Set(stack.map((pull) => pull.user_login))].join(', ');
    }

    function latest_update(stack: GitHubPullRequest[]): string {
        return stack.map((pull) => pull.updated_at).reduce((a, b) => (a > b ? a : b));
    }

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

<FocusBar
    back={{ href: repo_href, label: 'Code' }}
    {user}
    {github_connected}
    menu={list_entries}
    on_command={() => overlays?.open_command()}
>
    {#snippet title()}
        <span>Pull requests</span>
        {#if open_count !== null}<span class="count">{open_count}</span>{/if}
    {/snippet}
    {#snippet sub()}
        <span>{repository.owner}/{repository.name}</span>
    {/snippet}
</FocusBar>

<main class="page">
    {#if show_callout}
        <aside class="callout" aria-label="Review faster">
            <div class="callout-text">
                <strong>Review faster: skip the noise.</strong>
                <p>
                    Auto-mark lockfiles, snapshots, tests and deleted files as viewed on every pull request here, so
                    the files left to review are the ones that need a human read. They stay one click away.
                </p>
            </div>
            <div class="callout-actions">
                <button type="button" class="topbar-btn primary" onclick={() => open_settings(true)}>Set up</button>
                <button type="button" class="callout-dismiss" aria-label="Dismiss" title="Dismiss" onclick={dismiss_callout}>
                    ×
                </button>
            </div>
        </aside>
    {/if}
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
        <span class="filter-wrap">
            <input
                bind:this={filter_el}
                type="search"
                class="filter"
                placeholder="Filter by title, author, or #…"
                title="Filter (/)"
                bind:value={query}
                onkeydown={(event) => {
                    if (event.key === 'Escape' && !query) filter_el?.blur();
                }}
            />
            <ShortcutHint combo="/" />
        </span>
    </div>

    {#if error}
        <p class="error">Could not load pull requests from GitHub: {error}</p>
    {:else if filtered.length === 0}
        <p class="empty">
            {pulls.length === 0 ? `No ${pr_state === 'all' ? '' : `${pr_state} `}pull requests.` : 'No pull requests match that filter.'}
        </p>
    {:else}
        <ul class="pr-list">
            {#each filtered as row (row.kind === 'pull' ? row.pull.number : row.key)}
                {#if row.kind === 'pull'}
                    <li class="pr-row">{@render pull_row(row.pull)}</li>
                {:else}
                    {@const open = stack_open(row)}
                    {@const slot = jump_index.get(row.key)}
                    <li class="pr-row stack-row" class:open>
                        <button
                            type="button"
                            class="stack-summary"
                            aria-expanded={open}
                            onclick={() => toggle_stack(row.key)}
                        >
                            <span class="badge-anchor">
                                <span class="state-badge stack">Stack · {row.pulls.length}</span>
                                {#if slot}<ShortcutHint combo="mod+{slot}" />{/if}
                            </span>
                            <span class="pr-title">{row.pulls[0].title}</span>
                            <span class="pr-spacer"></span>
                            <span class="stack-toggle">
                                {open ? 'Hide' : 'Show'} pull requests
                                <span class="stack-caret" class:open aria-hidden="true">›</span>
                            </span>
                        </button>
                        <div class="pr-meta">
                            <span class="stack-chain">
                                {#each row.pulls as member, index (member.number)}
                                    {#if index > 0}<span class="chain-arrow">→</span>{/if}
                                    <a
                                        use:inertia={{ prefetch: 'hover' }}
                                        href="/{repository.owner}/{repository.name}/pull/{member.number}"
                                        title={member.title}
                                    >
                                        #{member.number}
                                    </a>
                                {/each}
                            </span>
                            <span>onto <code>{row.base_ref}</code></span>
                            <span>by {stack_authors(row.pulls)}</span>
                            <span>updated {format_date(latest_update(row.pulls))}</span>
                        </div>
                        {#if open}
                            <ul class="stack-members">
                                {#each row.pulls as member (member.number)}
                                    <li class="pr-row member" class:dimmed={!matches(member)}>
                                        {@render pull_row(member)}
                                    </li>
                                {/each}
                            </ul>
                        {/if}
                    </li>
                {/if}
            {/each}
        </ul>
    {/if}
</main>

{#snippet pull_row(pull: GitHubPullRequest)}
    {@const badge = state_label(pull)}
    {@const slot = jump_index.get(`pull-${pull.number}`)}
    <div class="pr-main">
        <span class="badge-anchor">
            <span class="state-badge {badge.toLowerCase()}">{badge}</span>
            {#if slot}<ShortcutHint combo="mod+{slot}" />{/if}
        </span>
        <a
            use:inertia={{ prefetch: 'hover' }}
            href={pull_href(pull.number)}
            class="pr-title"
            title={slot ? `Open (${shortcut_label(`mod+${slot}`)})` : undefined}
        >
            {pull.title}
        </a>
        <span class="pr-spacer"></span>
        <a href={pull.html_url} target="_blank" rel="noreferrer" class="gh-link" title="Open on GitHub">
            GitHub ↗
        </a>
    </div>
    <div class="pr-meta">
        <span>#{pull.number}</span>
        <span>opened by {pull.user_login}</span>
        <span><code>{pull.head_ref}</code> → <code>{pull.base_ref}</code></span>
        <span>updated {format_date(pull.updated_at)}</span>
    </div>
{/snippet}

<IdeOverlays bind:this={overlays} owner={repository.owner} name={repository.name} />

{#if viewport.compact}
    <Dock label="Pull requests">
        <a use:inertia href={repo_href} class="f-dock-btn" aria-label="Code"><Icon name="files" size={24} /></a>
        <button type="button" class="f-dock-btn" aria-label="Filter pull requests" onclick={() => filter_el?.focus()}>
            <Icon name="search" size={24} />
        </button>
        <span class="f-dock-spacer"></span>
        <MenuButton entries={list_entries} label="More" variant="touch" header={{ title: 'Pull requests', sub: `${repository.owner}/${repository.name}`, icon: 'pr' }} />
    </Dock>
{/if}

<RepositorySettingsModal
    {repository}
    settings={viewed_settings}
    bind:open={settings_open}
    suggest={settings_suggest}
    on_saved={() => router.reload()}
/>

<style>
    .count {
        padding: 1px 8px;
        border-radius: 99px;
        background: var(--f-panel);
        color: var(--muted);
        font-size: 12px;
        font-weight: 600;
    }
    .topbar-btn.primary {
        display: inline-flex;
        align-items: center;
        height: 32px;
        padding: 0 14px;
        border: 0;
        border-radius: 9px;
        background: var(--f-ink);
        color: #fff;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    .callout {
        display: flex;
        align-items: flex-start;
        gap: 16px;
        margin-bottom: 16px;
        padding: 12px 14px;
        border: 1px solid #54aeff66;
        border-radius: var(--radius);
        background: #ddf4ff66;
    }
    .callout-text { flex: 1; font-size: 13px; }
    .callout-text p { margin: 2px 0 0; color: var(--muted); }
    .callout-actions { display: flex; align-items: center; gap: 6px; }
    .callout-dismiss {
        width: 24px;
        height: 24px;
        border: none;
        border-radius: var(--radius);
        background: none;
        color: var(--muted);
        font-size: 16px;
        cursor: pointer;
    }
    .callout-dismiss:hover { background: var(--hover); color: var(--text); }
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
    .filter-wrap { position: relative; display: inline-flex; }
    .badge-anchor { position: relative; display: inline-flex; }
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
    .state-badge.stack { background: #ddf4ff; color: var(--accent); }
    .stack-summary {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        margin: 0 0 4px;
        padding: 0;
        border: none;
        background: none;
        font: inherit;
        text-align: left;
        cursor: pointer;
    }
    .stack-summary:hover .pr-title { text-decoration: underline; }
    .stack-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--muted);
        white-space: nowrap;
    }
    .stack-summary:hover .stack-toggle { color: var(--text); }
    .stack-caret {
        display: inline-block;
        font-size: 14px;
        line-height: 1;
        transition: transform 0.12s ease;
    }
    .stack-caret.open { transform: rotate(90deg); }
    .stack-chain { display: inline-flex; align-items: center; gap: 4px; }
    .chain-arrow { color: var(--muted); }
    .stack-members {
        list-style: none;
        margin: 10px 0 0;
        padding: 0 0 0 14px;
        border-left: 2px solid var(--border);
    }
    .pr-row.member {
        padding: 8px 0 8px 4px;
        background: transparent;
    }
    .pr-row.member:hover { background: transparent; }
    .pr-row.member.dimmed { opacity: 0.5; }
    .pr-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        font-size: 12px;
        color: var(--muted);
    }

    /* Focus: a segmented state switch, a soft search field, roomy borderless rows. */
    .page { max-width: 860px; padding: 28px 24px 120px; }
    .state-tabs { padding: 2px; border: 0; border-radius: 10px; background: var(--f-panel); }
    .state-tab { height: 30px; border: 0 !important; border-radius: 8px !important; }
    .state-tab:hover { background: none; }
    .state-tab.active { background: #fff; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12); }
    .filter { height: 36px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--f-panel); }
    .filter:focus { outline: 2px solid var(--f-ink); outline-offset: -2px; background: #fff; }
    .pr-list { border: 0; border-radius: 0; overflow: visible; }
    .pr-row { padding: 14px 12px; border-bottom-color: var(--f-line-soft); border-radius: 12px; }
    .pr-row:hover { background: #fafafa; }
    .pr-title { font-size: 15px; letter-spacing: -0.005em; }
    .state-badge { padding: 2px 8px; }
    .state-badge.stack { background: var(--f-panel); color: var(--text); }
    .callout { border: 0; border-radius: 14px; background: var(--f-panel); }

    @media (max-width: 720px) {
        .page { padding: 12px 12px var(--dock-space, 48px); }
        .header-row { flex-wrap: wrap; }
        .state-tabs { order: 2; flex: 1 1 100%; overflow-x: auto; }
        .state-tab { flex: 1; justify-content: center; }
        .filter-wrap { flex: 1 1 100%; min-width: 0; }
        .filter { flex: 1; width: auto; min-width: 0; height: 42px; font-size: 16px; }
        .pr-row { padding: 14px 6px; }
        .gh-link { display: none; }
        .pr-meta { gap: 4px 10px; }
    }
</style>
