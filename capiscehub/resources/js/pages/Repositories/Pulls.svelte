<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import Dock from '@/components/focus/Dock.svelte';
    import FocusBar from '@/components/focus/FocusBar.svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import MenuButton from '@/components/focus/MenuButton.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import PullPreview from '@/components/PullPreview.svelte';
    import RepositorySettingsModal from '@/components/RepositorySettingsModal.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import ViewedDonut from '@/components/ViewedDonut.svelte';
    import { create_load_queue } from '@/lib/load_queue';
    import { pull_api_base } from '@/lib/merge_state';
    import { row_status, viewed_storage_key, type PullReviewProgress, type PullRowStatus } from '@/lib/pull_progress';
    import { group_pull_stacks, group_rows_by_day, row_updated_at, type PullListRow } from '@/lib/pr_stacks';
    import { tidy_menu, type MenuEntry } from '@/lib/menu';
    import { viewport } from '@/lib/viewport.svelte';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target, match_browser_safe_digit } from '@/lib/shortcuts';
    import type { GitHubPullRequest, Repository, User } from '@/lib/types';
    import { UNCONFIGURED_VIEWED_SETTINGS, type ViewedSettings } from '@/lib/viewed_globs';
    import { sign_in_href } from '@/lib/sign_in';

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

    // Cmd/Ctrl+O jumps to Open; Alt+1-9 (or Cmd/Ctrl+1-9 in an app window) open the first nine
    // pull requests on screen; bare 1-4 pick a state tab (mirrors the file filters on a PR);
    // / focuses the filter; j/k move through the list, Enter opens (Cmd/Ctrl+Enter or Shift+Enter
    // in a new tab), l/h open and close a stack.
    function handle_keydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        const typing = is_typing_target(event.target);
        if (event.key === 'Enter' && !event.altKey && focused && !typing && !is_control(event.target)) {
            event.preventDefault();
            open_target(focused, mod || event.shiftKey);
            return;
        }
        if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
            event.preventDefault();
            show_state('open');
            return;
        }
        const jump_digit = match_browser_safe_digit(event, typing);
        if (jump_digit !== null) {
            const target = jump_targets[jump_digit - 1];
            if (target) {
                event.preventDefault();
                router.visit(pull_href(target.number));
            }
            return;
        }
        if (mod || event.altKey || typing) return;
        if (event.key === '/') {
            event.preventDefault();
            filter_el?.focus();
            filter_el?.select();
            return;
        }
        if (event.shiftKey) return;
        if (event.key === 'j' || event.key === 'k') {
            event.preventDefault();
            move_focus(event.key === 'j' ? 1 : -1);
            return;
        }
        if (focused && (event.key === 'l' || event.key === 'h')) {
            const opening = event.key === 'l';
            if (focused.stack_key && opening !== Boolean(expanded_stacks[focused.stack_key])) {
                event.preventDefault();
                const stack_key = focused.stack_key;
                toggle_stack(stack_key);
                focus_key(opening ? `pull-${focused.number}` : stack_key, true);
            }
            return;
        }
        if (event.key === 'Escape' && focused_key) {
            focused_key = null;
            return;
        }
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
            viewport.compact && !user && { label: 'Sign in with GitHub', icon: 'user', run: () => (window.location.href = sign_in_href()) },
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

    let days = $derived(group_rows_by_day(filtered));

    type NavTarget = { key: string; number: number; pull: GitHubPullRequest; stack_key?: string };

    // What j/k walk and Cmd/Ctrl+1-9 open, in screen order: each pull request row, a collapsed stack
    // (its bottom pull request, whose title it shows), or each member of an open stack.
    let nav_targets = $derived(
        days.flatMap((day) =>
            day.rows.flatMap((row): NavTarget[] => {
                if (row.kind === 'pull') return [{ key: `pull-${row.pull.number}`, number: row.pull.number, pull: row.pull }];
                if (!stack_open(row)) {
                    return [{ key: row.key, number: row.pulls[0].number, pull: row.pulls[0], stack_key: row.key }];
                }
                return row.pulls.map((member) => ({
                    key: `pull-${member.number}`,
                    number: member.number,
                    pull: member,
                    stack_key: row.key,
                }));
            }),
        ),
    );
    let jump_targets = $derived(nav_targets.slice(0, 9));
    let jump_index = $derived(new Map(jump_targets.map((target, index) => [target.key, index + 1])));

    let focused_key = $state<string | null>(null);
    let focused = $derived(nav_targets.find((target) => target.key === focused_key) ?? null);
    let list_el = $state<HTMLElement | null>(null);

    // Hover focus alone shouldn't decide where keyboard navigation starts: the first j/k
    // begins at the top (or bottom) of the list, wherever the cursor happens to rest.
    let keyboard_navigated = false;

    function focus_key(key: string, scroll: boolean) {
        focused_key = key;
        if (!scroll) return;
        keyboard_navigated = true;
        requestAnimationFrame(() => {
            list_el?.querySelector(`[data-nav-key="${key}"]`)?.scrollIntoView({ block: 'nearest' });
        });
    }

    function move_focus(step: 1 | -1) {
        if (nav_targets.length === 0) return;
        const count = nav_targets.length;
        const index = focused && keyboard_navigated ? nav_targets.indexOf(focused) : -1;
        const next = index === -1 ? (step === 1 ? 0 : count - 1) : (index + step + count) % count;
        focus_key(nav_targets[next].key, true);
    }

    function open_target(target: NavTarget, new_tab: boolean) {
        if (new_tab) window.open(pull_href(target.number), '_blank', 'noopener');
        else router.visit(pull_href(target.number));
    }

    // Scrolling under a still cursor fires pointer events too; only a real move takes the focus.
    let last_pointer = { x: -1, y: -1 };
    function hover_focus(event: PointerEvent, key: string) {
        if (event.clientX === last_pointer.x && event.clientY === last_pointer.y) return;
        last_pointer = { x: event.clientX, y: event.clientY };
        if (key !== focused_key && nav_targets.some((target) => target.key === key)) focus_key(key, false);
    }

    function is_control(target: EventTarget | null): boolean {
        return target instanceof HTMLElement && Boolean(target.closest('a, button'));
    }

    // Each open pull request's viewed files and conflicts, fetched a few at a time in screen order.
    let progress = $state<Record<number, PullReviewProgress>>({});
    const progress_queue = create_load_queue({ concurrency: 4 });

    function wants_progress(pull: GitHubPullRequest): boolean {
        return pull.state === 'open' && !pull.merged;
    }

    // Every open pull request on screen, a collapsed stack's members included (its row sums them up).
    let progress_wanted = $derived(
        days.flatMap((day) => day.rows.flatMap((row) => (row.kind === 'pull' ? [row.pull] : row.pulls))).filter(wants_progress),
    );

    $effect(() => {
        progress_wanted.forEach((pull, index) => {
            const number = pull.number;
            if (progress[number]) return;
            progress_queue.want(String(number), index, async () => {
                const response = await fetch(`${pull_api_base(repository, number)}/review-progress`, {
                    headers: { accept: 'application/json' },
                });
                if (response.ok) progress[number] = (await response.json()) as PullReviewProgress;
            });
        });
    });

    function read_stored_viewed(number: number, head_sha: string): Record<string, boolean> {
        if (user) return {};
        try {
            const raw = localStorage.getItem(viewed_storage_key(repository.owner, repository.name, number, head_sha));
            return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
        } catch {
            return {};
        }
    }

    function status_of(number: number): PullRowStatus | null {
        const loaded = progress[number];
        return loaded ? row_status(loaded, read_stored_viewed(number, loaded.head_sha)) : null;
    }

    // A stack's files and viewed files summed over its open members, once they've all loaded.
    function stack_status(stack: GitHubPullRequest[]): PullRowStatus | null {
        const statuses = stack.filter(wants_progress).map((pull) => status_of(pull.number));
        if (statuses.length === 0 || statuses.some((status) => !status)) return null;
        return (statuses as PullRowStatus[]).reduce((sum, status) => ({
            viewed: sum.viewed + status.viewed,
            total: sum.total + status.total,
            conflicts: sum.conflicts || status.conflicts,
        }));
    }

    function stack_authors(stack: GitHubPullRequest[]): string {
        return [...new Set(stack.map((pull) => pull.user_login))].join(', ');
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
                    if ((event.key === 'Enter' || event.key === 'ArrowDown') && nav_targets.length > 0) {
                        event.preventDefault();
                        filter_el?.blur();
                        focus_key(nav_targets[0].key, true);
                    }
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
        <div class="layout">
            <ol class="days" bind:this={list_el}>
                {#each days as day (day.key)}
                    <li class="day">
                        <span class="day-label">{day.label}</span>
                        <ul class="pr-list">
                            {#each day.rows as row (row.kind === 'pull' ? row.pull.number : row.key)}
                                {#if row.kind === 'pull'}
                                    {@const key = `pull-${row.pull.number}`}
                                    <li
                                        class="pr-row"
                                        class:focused={focused_key === key}
                                        data-nav-key={key}
                                        onpointermove={(event) => hover_focus(event, key)}
                                    >
                                        {@render pull_row(row.pull)}
                                    </li>
                                {:else}
                                    {@const open = stack_open(row)}
                                    {@const slot = jump_index.get(row.key)}
                                    {@const tracked = row.pulls.some(wants_progress)}
                                    {@const status = tracked ? stack_status(row.pulls) : null}
                                    <li
                                        class="pr-row stack-row"
                                        class:open
                                        class:focused={focused_key === row.key}
                                        data-nav-key={row.key}
                                        onpointermove={(event) => hover_focus(event, row.key)}
                                    >
                                        <button
                                            type="button"
                                            class="stack-summary"
                                            aria-expanded={open}
                                            title="{open ? 'Hide' : 'Show'} the stack's pull requests ({open ? 'h' : 'l'})"
                                            onclick={() => toggle_stack(row.key)}
                                        >
                                            <span class="badge-anchor">
                                                <span class="state-badge stack" aria-label="Stack of {row.pulls.length} pull requests">
                                                    <svg class="stack-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                                                        <path
                                                            fill="currentColor"
                                                            d="M7.55.3a1 1 0 0 1 .9 0l6.5 3.25a.5.5 0 0 1 0 .9L8.45 7.7a1 1 0 0 1-.9 0L1.05 4.45a.5.5 0 0 1 0-.9Zm-6.5 7.15 1.6-.8 4.9 2.45a1 1 0 0 0 .9 0l4.9-2.45 1.6.8a.5.5 0 0 1 0 .9l-6.5 3.25a1 1 0 0 1-.9 0l-6.5-3.25a.5.5 0 0 1 0-.9Zm0 3.5 1.6-.8 4.9 2.45a1 1 0 0 0 .9 0l4.9-2.45 1.6.8a.5.5 0 0 1 0 .9l-6.5 3.25a1 1 0 0 1-.9 0l-6.5-3.25a.5.5 0 0 1 0-.9Z"
                                                        />
                                                    </svg>
                                                    {row.pulls.length}
                                                </span>
                                                {#if slot}<ShortcutHint combo="safe+{slot}" />{/if}
                                            </span>
                                            <span class="pr-title">{row.pulls[0].title}</span>
                                            <span class="pr-spacer"></span>
                                            {#if !open && status?.conflicts}
                                                <span class="conflicts" title="Pull requests in this stack conflict with their base">
                                                    Conflicts
                                                </span>
                                            {/if}
                                            {#if !open && tracked}<ViewedDonut {status} />{/if}
                                            <span class="stack-caret" class:open aria-hidden="true">›</span>
                                        </button>
                                        <div class="pr-meta">
                                            <span class="stack-chain">
                                                {#each row.pulls as member, index (member.number)}
                                                    {#if index > 0}<span class="chain-arrow">→</span>{/if}
                                                    <a
                                                        use:inertia={{ prefetch: 'hover' }}
                                                        href={pull_href(member.number)}
                                                        title={member.title}
                                                    >
                                                        #{member.number}
                                                    </a>
                                                {/each}
                                            </span>
                                            <span>onto <code>{row.base_ref}</code></span>
                                            <span>by {stack_authors(row.pulls)}</span>
                                            <span>updated {format_date(row_updated_at(row))}</span>
                                        </div>
                                        {#if open}
                                            <ul class="stack-members">
                                                {#each row.pulls as member (member.number)}
                                                    {@const key = `pull-${member.number}`}
                                                    <li
                                                        class="pr-row member"
                                                        class:dimmed={!matches(member)}
                                                        class:focused={focused_key === key}
                                                        data-nav-key={key}
                                                        onpointermove={(event) => hover_focus(event, key)}
                                                    >
                                                        {@render pull_row(member)}
                                                    </li>
                                                {/each}
                                            </ul>
                                        {/if}
                                    </li>
                                {/if}
                            {/each}
                        </ul>
                    </li>
                {/each}
            </ol>
            <div class="preview-pane">
                <PullPreview owner={repository.owner} name={repository.name} pull={focused?.pull ?? null} />
            </div>
        </div>
    {/if}
</main>

{#snippet pull_row(pull: GitHubPullRequest)}
    {@const badge = state_label(pull)}
    {@const slot = jump_index.get(`pull-${pull.number}`)}
    {@const status = wants_progress(pull) ? status_of(pull.number) : null}
    <div class="pr-main">
        <span class="badge-anchor">
            <span class="state-badge {badge.toLowerCase()}">{badge}</span>
            {#if slot}<ShortcutHint combo="safe+{slot}" />{/if}
        </span>
        <a
            use:inertia={{ prefetch: 'hover' }}
            href={pull_href(pull.number)}
            class="pr-title"
            title={slot ? `Open (${shortcut_label(`safe+${slot}`)})` : undefined}
        >
            {pull.title}
        </a>
        <span class="pr-spacer"></span>
        {#if status?.conflicts}
            <span class="conflicts" title="This branch has conflicts with {pull.base_ref} that must be resolved">
                Conflicts
            </span>
        {/if}
        {#if wants_progress(pull)}<ViewedDonut {status} />{/if}
        <a
            href={pull.html_url}
            target="_blank"
            rel="noreferrer"
            class="gh-link"
            title="Open on GitHub"
            aria-label="Open #{pull.number} on GitHub"
        >
            <Icon name="github" size={16} />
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
        max-width: 1360px;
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
    .layout { display: block; }
    .preview-pane { display: none; }
    @media (min-width: 1100px) {
        .layout {
            display: grid;
            grid-template-columns: minmax(0, 1fr) minmax(320px, 420px);
            align-items: start;
            gap: 20px;
        }
        .preview-pane {
            position: sticky;
            top: calc(var(--topbar-height) + 16px);
            display: flex;
            max-height: calc(100vh - var(--topbar-height) - 32px);
        }
    }
    .days {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    .day {
        display: grid;
        grid-template-columns: 52px minmax(0, 1fr);
    }
    .day-label {
        position: sticky;
        top: var(--topbar-height);
        align-self: start;
        padding: 15px 10px 0 0;
        font-size: 11px;
        font-weight: 600;
        color: var(--muted);
        text-align: right;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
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
    .pr-row:hover,
    .pr-row.focused { background: var(--surface-muted); }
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
    /* Conflicts only show on the row under the pointer or the keyboard focus; the chip keeps its
       space when hidden so the title doesn't reflow as it appears. */
    .conflicts {
        visibility: hidden;
        padding: 2px 8px;
        border-radius: 2em;
        background: #ffebe9;
        color: var(--danger);
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
    }
    .pr-row:hover > .pr-main .conflicts,
    .pr-row.focused > .pr-main .conflicts,
    .stack-row:hover > .stack-summary .conflicts,
    .stack-row.focused > .stack-summary .conflicts { visibility: visible; }
    .gh-link {
        display: inline-grid;
        place-items: center;
        flex: none;
        width: 26px;
        height: 26px;
        border-radius: 7px;
        color: var(--f-faint);
    }
    .gh-link:hover { background: var(--f-panel-2); color: var(--f-ink); }
    .state-badge.stack {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: #dafbe1;
        color: #1a7f37;
        font-variant-numeric: tabular-nums;
    }
    .stack-icon { flex: none; }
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
    .stack-summary:hover .stack-caret { color: var(--text); }
    .stack-caret {
        display: inline-block;
        color: var(--muted);
        font-size: 16px;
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
    .pr-row.member.focused { background: var(--f-panel); }
    .pr-row.member.dimmed { opacity: 0.5; }
    .pr-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        font-size: 12px;
        color: var(--muted);
    }

    /* Focus: a segmented state switch, a soft search field, roomy borderless rows. */
    .page { max-width: 1320px; padding: 28px 24px 120px; }
    .state-tabs { padding: 2px; border: 0; border-radius: 10px; background: var(--f-panel); }
    .state-tab { height: 30px; border: 0 !important; border-radius: 8px !important; }
    .state-tab:hover { background: none; }
    .state-tab.active { background: #fff; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12); }
    .filter { height: 36px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--f-panel); }
    .filter:focus { outline: 2px solid var(--f-ink); outline-offset: -2px; background: #fff; }
    .pr-list { border: 0; border-radius: 0; overflow: visible; }
    .pr-row { padding: 14px 12px; border-bottom-color: var(--f-line-soft); border-radius: 12px; }
    .pr-row:hover { background: #fafafa; }
    .pr-row.focused { background: var(--f-panel); }
    .day + .day { margin-top: 6px; border-top: 1px solid var(--f-line-soft); }
    .pr-title { font-size: 15px; letter-spacing: -0.005em; }
    .state-badge { padding: 2px 8px; }
    .state-badge.stack { background: var(--f-green-soft); color: var(--f-green); }
    .callout { border: 0; border-radius: 14px; background: var(--f-panel); }

    @media (max-width: 720px) {
        .page { padding: 12px 12px var(--dock-space, 48px); }
        .header-row { flex-wrap: wrap; }
        .state-tabs { order: 2; flex: 1 1 100%; overflow-x: auto; }
        .state-tab { flex: 1; justify-content: center; }
        .day { display: block; }
        .day-label { position: static; display: block; padding: 12px 0 4px 6px; text-align: left; }
        .filter-wrap { flex: 1 1 100%; min-width: 0; }
        .filter { flex: 1; width: auto; min-width: 0; height: 42px; font-size: 16px; }
        .pr-row { padding: 14px 6px; }
        .gh-link { display: none; }
        .pr-meta { gap: 4px 10px; }
    }
</style>
