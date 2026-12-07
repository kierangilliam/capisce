<script lang="ts">
    import { tick } from 'svelte';
    import { inertia, router } from '@inertiajs/svelte';
    import FileTree from '@/components/FileTree.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import { diff_texts, parse_patch, type DiffLine } from '@/lib/diff';
    import type { TreeFileItem } from '@/lib/file_tree';
    import { highlight_line } from '@/lib/highlight';
    import { xsrf_headers } from '@/lib/http';
    import { load_rust_parser, rust_to_python } from '@/lib/mapper/rust_to_python';
    import { render_markdown } from '@/lib/markdown';
    import { close_tab, open_tab, pin_tab, tab_labels, type OpenTabOptions, type TabState } from '@/lib/tabs';
    import type { BlobResponse, GitHubPullDetail, GitHubPullFile, Repository, User } from '@/lib/types';

    let {
        repository,
        pull,
        files,
        auto_viewed_paths,
        viewed_paths = [],
        pull_node_id = null,
        user,
        github_connected = true,
    }: {
        repository: Repository;
        pull: GitHubPullDetail;
        files: GitHubPullFile[];
        auto_viewed_paths: string[];
        viewed_paths?: string[];
        pull_node_id?: string | null;
        user?: User | null;
        github_connected?: boolean;
    } = $props();

    const OVERVIEW_TAB = '__overview__';

    const PR_FILTERS = [
        { id: 'all', label: 'All' },
        { id: 'unviewed', label: 'Unviewed' },
        { id: 'viewed', label: 'Viewed' },
        { id: 'flagged', label: 'Flagged' },
    ] as const;

    type SavedPrView = {
        ide_mode?: boolean;
        active?: string;
        scroll_top?: number;
    };

    let ide_mode = $state(true);
    let sidebar_open = $state(true);
    let search = $state('');
    let status_filter = $state<'all' | 'unviewed' | 'viewed' | 'flagged'>('all');
    let tab_state = $state<TabState>({ tabs: [OVERVIEW_TAB], active: OVERVIEW_TAB });
    let viewed = $state<Record<string, boolean>>({});
    let flagged = $state<Record<string, boolean>>({});
    let initialized_for = $state<number | null>(null);
    let active_scroll_file = $state<string | undefined>(undefined);
    let restoring_scroll = $state(false);
    let all_files_el = $state<HTMLDivElement | null>(null);
    let diff_scroll_el = $state<HTMLDivElement | null>(null);
    let show_raw_diff = $state(false);
    let pseudo_diffs = $state<Record<string, DiffLine[]>>({});
    let pseudo_loading = $state<Record<string, boolean>>({});
    const in_flight_pseudo = new Set<string>();

    async function fetch_blob_raw(git_ref: string, path: string): Promise<string> {
        const response = await fetch(
            `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/blob?git_ref=${encodeURIComponent(git_ref)}&path=${encodeURIComponent(path)}`,
        );
        if (!response.ok) return '';
        const data = (await response.json()) as BlobResponse;
        return data.raw;
    }

    async function load_pseudocode_diff(file: GitHubPullFile) {
        if (!file.filename.endsWith('.rs')) return;
        if (pseudo_diffs[file.filename] || in_flight_pseudo.has(file.filename)) return;
        in_flight_pseudo.add(file.filename);
        pseudo_loading = { ...pseudo_loading, [file.filename]: true };
        try {
            const [base_raw, head_raw] = await Promise.all([
                file.status === 'added'
                    ? Promise.resolve('')
                    : fetch_blob_raw(pull.base_sha, file.previous_filename ?? file.filename),
                file.status === 'removed'
                    ? Promise.resolve('')
                    : fetch_blob_raw(pull.head_sha, file.filename),
            ]);
            await load_rust_parser();
            const old_py = base_raw ? rust_to_python(base_raw) : '';
            const new_py = head_raw ? rust_to_python(head_raw) : '';
            const lines = diff_texts(file.filename, old_py, new_py);
            pseudo_diffs = { ...pseudo_diffs, [file.filename]: lines };
        } catch {
            // fall back to raw GitHub patch if parser or fetch fails
        } finally {
            in_flight_pseudo.delete(file.filename);
            pseudo_loading = { ...pseudo_loading, [file.filename]: false };
        }
    }

    function diff_lines_for(file: GitHubPullFile): DiffLine[] {
        if (!show_raw_diff && file.filename.endsWith('.rs') && pseudo_diffs[file.filename]) {
            return pseudo_diffs[file.filename] ?? [];
        }
        return file.patch ? parse_patch(file.patch) : [];
    }

    $effect(() => {
        if (show_raw_diff) return;
        if (ide_mode) {
            if (active_file?.filename.endsWith('.rs')) {
                void load_pseudocode_diff(active_file);
            }
        } else {
            for (const file of filtered_files) {
                if (file.filename.endsWith('.rs') && !viewed[file.filename]) {
                    void load_pseudocode_diff(file);
                }
            }
        }
    });

    let flag_storage_key = $derived(`capisce:pr-flags:${repository.owner}/${repository.name}#${pull.number}`);
    let viewed_storage_key = $derived(
        `capisce:pr-viewed:${repository.owner}/${repository.name}#${pull.number}:${pull.head_sha}`,
    );
    let view_storage_key = $derived(`capisce:pr-view:${repository.owner}/${repository.name}#${pull.number}`);
    let all_paths = $derived(files.map((file) => file.filename));

    function save_view_state(scroll_top?: number) {
        if (typeof sessionStorage === 'undefined') return;
        const current_scroll =
            scroll_top ?? (ide_mode ? diff_scroll_el?.scrollTop : all_files_el?.scrollTop) ?? 0;
        const payload: SavedPrView = {
            ide_mode,
            active: ide_mode ? tab_state.active : active_scroll_file,
            scroll_top: current_scroll,
        };
        try {
            sessionStorage.setItem(view_storage_key, JSON.stringify(payload));
        } catch {
            // ignore storage errors
        }
    }

    function update_active_scroll_file() {
        if (!all_files_el) return;
        const container_top = all_files_el.getBoundingClientRect().top;
        let current: string | undefined;
        for (const file of filtered_files) {
            const card = document.getElementById(`diff-${file.filename}`);
            if (!card) continue;
            if (card.getBoundingClientRect().top - container_top <= 48) {
                current = file.filename;
            } else {
                break;
            }
        }
        active_scroll_file = current;
        save_view_state(all_files_el.scrollTop);
    }

    $effect(() => {
        if (initialized_for !== pull.number) {
            const initial: Record<string, boolean> = {};
            if (!user && typeof localStorage !== 'undefined') {
                try {
                    const raw = localStorage.getItem(viewed_storage_key);
                    if (raw) {
                        Object.assign(initial, JSON.parse(raw) as Record<string, boolean>);
                    }
                } catch {
                    // ignore storage errors
                }
            }
            for (const path of auto_viewed_paths) {
                initial[path] = true;
            }
            for (const path of viewed_paths) {
                initial[path] = true;
            }
            viewed = initial;

            let saved: SavedPrView | null = null;
            if (typeof sessionStorage !== 'undefined') {
                try {
                    const raw = sessionStorage.getItem(view_storage_key);
                    saved = raw ? (JSON.parse(raw) as SavedPrView) : null;
                } catch {
                    saved = null;
                }
            }

            if (typeof saved?.ide_mode === 'boolean') {
                ide_mode = saved.ide_mode;
            }
            if (saved?.active && saved.active !== OVERVIEW_TAB && files.some((f) => f.filename === saved.active)) {
                tab_state = { tabs: [OVERVIEW_TAB, saved.active], active: saved.active };
                active_scroll_file = saved.active;
            } else {
                tab_state = { tabs: [OVERVIEW_TAB], active: OVERVIEW_TAB };
                active_scroll_file = undefined;
            }

            if (typeof localStorage !== 'undefined') {
                try {
                    const raw = localStorage.getItem(flag_storage_key);
                    flagged = raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
                } catch {
                    flagged = {};
                }
            }
            initialized_for = pull.number;

            const target_scroll = saved?.scroll_top ?? 0;
            const target_file = saved?.active;
            if (target_scroll > 0 || (!ide_mode && target_file)) {
                restoring_scroll = true;
                void tick().then(() => {
                    const el = ide_mode ? diff_scroll_el : all_files_el;
                    if (el && target_scroll > 0) {
                        el.scrollTop = target_scroll;
                    } else if (!ide_mode && target_file) {
                        document.getElementById(`diff-${target_file}`)?.scrollIntoView({ behavior: 'instant', block: 'start' });
                    }
                    restoring_scroll = false;
                });
            }
        }
    });

    function toggle_flag(path: string) {
        const next = { ...flagged, [path]: !flagged[path] };
        if (!next[path]) delete next[path];
        flagged = next;
        if (typeof localStorage !== 'undefined') {
            try {
                localStorage.setItem(flag_storage_key, JSON.stringify(next));
            } catch {
                // ignore storage quota errors
            }
        }
    }

    let filtered_files = $derived.by(() => {
        const needle = search.trim().toLowerCase();
        return files.filter((file) => {
            const is_viewed = Boolean(viewed[file.filename]);
            const is_flagged = Boolean(flagged[file.filename]);
            if (status_filter === 'unviewed' && is_viewed) return false;
            if (status_filter === 'viewed' && !is_viewed) return false;
            if (status_filter === 'flagged' && !is_flagged) return false;
            if (!needle) return true;
            return file.filename.toLowerCase().includes(needle);
        });
    });

    let tree_items = $derived<TreeFileItem[]>(
        filtered_files.map((file) => ({
            path: file.filename,
            viewed: Boolean(viewed[file.filename]),
            flagged: Boolean(flagged[file.filename]),
            status: file.status,
            additions: file.additions,
            deletions: file.deletions,
        })),
    );

    let viewed_count = $derived(files.filter((file) => Boolean(viewed[file.filename])).length);
    let file_tabs = $derived(tab_state.tabs.filter((tab) => tab !== OVERVIEW_TAB));
    let labels = $derived(tab_labels(file_tabs));
    let active_file = $derived(
        tab_state.active && tab_state.active !== OVERVIEW_TAB
            ? files.find((file) => file.filename === tab_state.active) ?? null
            : null,
    );
    let rendered_body = $derived(
        pull.body
            ? render_markdown(pull.body, {
                  owner: repository.owner,
                  name: repository.name,
                  git_ref: pull.head_sha,
                  file_path: 'README.md',
              })
            : '',
    );

    function select_file(filename: string, options: OpenTabOptions = {}) {
        if (ide_mode) {
            tab_state = open_tab(tab_state, filename, options);
            save_view_state(0);
        } else {
            active_scroll_file = filename;
            const target = document.getElementById(`diff-${filename}`);
            target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            save_view_state();
        }
    }

    function toggle_ide_mode() {
        ide_mode = !ide_mode;
        save_view_state(0);
    }

    function pin_file(filename: string) {
        select_file(filename, { pin: true });
    }

    function select_tab_index(index: number) {
        const target = tab_state.tabs[index];
        if (target) tab_state = open_tab(tab_state, target);
    }

    function persist_viewed_remote(paths: string[], mark_viewed: boolean) {
        if (typeof localStorage !== 'undefined') {
            try {
                localStorage.setItem(viewed_storage_key, JSON.stringify(viewed));
            } catch {
                // ignore storage errors
            }
        }
        if (!user || paths.length === 0) return;
        void fetch(
            `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${pull.number}/viewed`,
            {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({
                    paths,
                    viewed: mark_viewed,
                    head_sha: pull.head_sha,
                    pull_node_id,
                }),
            },
        );
    }

    function toggle_viewed(filename: string) {
        const mark_viewed = !viewed[filename];
        viewed = { ...viewed, [filename]: mark_viewed };
        persist_viewed_remote([filename], mark_viewed);
    }

    function toggle_folder_viewed(paths: string[], mark_viewed: boolean) {
        const next = { ...viewed };
        for (const path of paths) {
            next[path] = mark_viewed;
        }
        viewed = next;
        persist_viewed_remote(paths, mark_viewed);
    }
</script>

<svelte:head>
    <title>#{pull.number} {pull.title} · {repository.owner}/{repository.name} · Capisce Hub</title>
</svelte:head>

<header class="topbar">
    <button
        type="button"
        class="mode-toggle"
        class:active={ide_mode}
        title="Toggle IDE / All files mode (⌘I)"
        onclick={toggle_ide_mode}
    >
        {ide_mode ? 'IDE' : 'All files'}
    </button>
    <a use:inertia href="/{repository.owner}/{repository.name}" class="repo-link">
        {repository.owner}/{repository.name}
    </a>
    <span class="pr-badge" class:draft={pull.draft}>
        #{pull.number} · {pull.draft ? 'Draft' : pull.state}
    </span>
    <span class="branch-flow">
        <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code>
    </span>
    <span class="spacer"></span>
    <span class="stats">
        <span class="stat-add">+{pull.additions}</span>
        <span class="stat-del">−{pull.deletions}</span>
        <span class="stat-viewed">{viewed_count}/{files.length} viewed</span>
    </span>
    <a use:inertia={{ prefetch: 'hover' }} href="/{repository.owner}/{repository.name}/pulls" class="topbar-btn">
        Pull requests
    </a>
    <a href={pull.html_url} target="_blank" rel="noreferrer" class="topbar-btn">
        GitHub ↗
    </a>
    {#if user}
        {#if !github_connected}
            <a href="/auth/github/redirect" class="topbar-btn primary">Reconnect GitHub</a>
        {/if}
        <button type="button" class="topbar-btn" onclick={() => router.post('/logout')}>Sign out</button>
    {:else}
        <a href="/auth/github/redirect" class="topbar-btn primary">Sign in</a>
    {/if}
</header>

<div class="workbench" class:collapsed={!sidebar_open}>
    {#if sidebar_open}
        <aside class="sidebar">
            <div class="sidebar-header">
                <input type="search" placeholder="Filter changed files…" bind:value={search} />
                <div class="filter-pills" role="group" aria-label="Filter changed files">
                    {#each PR_FILTERS as option, index (option.id)}
                        <button
                            type="button"
                            class="filter-pill"
                            class:active={status_filter === option.id}
                            title="{option.label} ({index + 1})"
                            onclick={() => (status_filter = option.id)}
                        >
                            {option.label}
                        </button>
                    {/each}
                </div>
            </div>
            <div class="tree-scroll">
                <div
                    class="overview-row"
                    class:active={ide_mode && tab_state.active === OVERVIEW_TAB}
                >
                    <button
                        type="button"
                        class="overview-btn"
                        onclick={() => (tab_state = open_tab(tab_state, OVERVIEW_TAB))}
                    >
                        <span class="pr-pill">PR</span>
                        <span>Overview</span>
                    </button>
                </div>
                <FileTree
                    items={tree_items}
                    active={ide_mode ? tab_state.active : active_scroll_file}
                    can_track={true}
                    default_expand_all={true}
                    force_expand={Boolean(search.trim()) || status_filter !== 'all'}
                    on_select={(path) => select_file(path)}
                    on_pin={pin_file}
                    on_toggle_viewed={toggle_viewed}
                    on_toggle_folder_viewed={toggle_folder_viewed}
                    on_toggle_flag={toggle_flag}
                />
            </div>
        </aside>
    {/if}

    <section class="editor-area">
        {#if ide_mode}
            <div class="tabbar" role="tablist">
                {#each tab_state.tabs as path (path)}
                    {@const is_overview = path === OVERVIEW_TAB}
                    {@const label = is_overview ? { name: `PR #${pull.number}` } : (labels.get(path) ?? { name: path })}
                    <div
                        role="tab"
                        tabindex="0"
                        aria-selected={tab_state.active === path}
                        class="tab"
                        class:active={tab_state.active === path}
                        class:preview={!is_overview && tab_state.preview === path}
                        onclick={() => (tab_state = open_tab(tab_state, path))}
                        ondblclick={() => !is_overview && (tab_state = pin_tab(tab_state, path))}
                        onkeydown={(event) => event.key === 'Enter' && (tab_state = open_tab(tab_state, path))}
                    >
                        <span>{label.name}</span>
                        {#if !is_overview && label.folder}<span class="tab-folder">{label.folder}</span>{/if}
                        {#if !is_overview}
                            <button
                                type="button"
                                class="tab-close"
                                aria-label="Close {label.name}"
                                onclick={(event) => {
                                    event.stopPropagation();
                                    tab_state = close_tab(tab_state, path);
                                }}
                            >
                                ×
                            </button>
                        {/if}
                    </div>
                {/each}
            </div>

            {#if active_file}
                {@const is_viewed = Boolean(viewed[active_file.filename])}
                <div class="file-header">
                    <label class="viewed-btn" class:checked={is_viewed}>
                        <input
                            type="checkbox"
                            checked={is_viewed}
                            onchange={() => toggle_viewed(active_file.filename)}
                        />
                        Viewed
                    </label>
                    <button
                        type="button"
                        class="flag-header-btn"
                        class:flagged={Boolean(flagged[active_file.filename])}
                        onclick={() => toggle_flag(active_file.filename)}
                    >
                        ⚑ {flagged[active_file.filename] ? 'Flagged' : 'Flag'}
                    </button>
                    <span class="file-path">
                        {#if active_file.previous_filename}
                            {active_file.previous_filename} →
                        {/if}
                        {active_file.filename}
                    </span>
                    <span class="spacer"></span>
                    {#if active_file.filename.endsWith('.rs')}
                        <button
                            type="button"
                            class="flag-header-btn"
                            class:checked={!show_raw_diff}
                            onclick={() => (show_raw_diff = !show_raw_diff)}
                        >
                            {show_raw_diff ? 'Show Pseudocode' : pseudo_loading[active_file.filename] ? 'Pseudocode…' : 'Show Raw'}
                        </button>
                    {/if}
                    <span class="stat-add">+{active_file.additions}</span>
                    <span class="stat-del">−{active_file.deletions}</span>
                </div>
                <div
                    class="diff-scroll"
                    class:restoring={restoring_scroll}
                    bind:this={diff_scroll_el}
                    onscroll={() => save_view_state(diff_scroll_el?.scrollTop)}
                >
                    {#if active_file.patch || pseudo_diffs[active_file.filename]}
                        <table class="diff-table">
                            <tbody>
                                {#each diff_lines_for(active_file) as line, index (index)}
                                    <tr class="diff-row {line.kind}">
                                        <td class="gutter">{line.old_line ?? ''}</td>
                                        <td class="gutter">{line.new_line ?? ''}</td>
                                        <td class="sigil">
                                            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
                                        </td>
                                        <td class="code-cell">
                                            {#if line.kind === 'hunk'}
                                                {line.text}
                                            {:else}
                                                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                                                {@html highlight_line(line.text) || '&nbsp;'}
                                            {/if}
                                        </td>
                                    </tr>
                                {/each}
                            </tbody>
                        </table>
                    {:else}
                        <p class="empty">Binary file or diff too large to display inline.</p>
                    {/if}
                </div>
            {:else}
                <div class="overview-scroll">
                    <article class="overview">
                        <h1>{pull.title}</h1>
                        <p class="overview-meta">
                            Opened by <strong>{pull.user_login}</strong> ·
                            <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code> ·
                            {pull.changed_files} changed {pull.changed_files === 1 ? 'file' : 'files'}
                        </p>
                        {#if rendered_body}
                            <div class="markdown-body">
                                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                                {@html rendered_body}
                            </div>
                        {:else}
                            <p class="empty-body">No description provided.</p>
                        {/if}
                    </article>
                </div>
            {/if}
        {:else}
            <div
                class="all-files-scroll"
                class:restoring={restoring_scroll}
                bind:this={all_files_el}
                onscroll={update_active_scroll_file}
            >
                <article class="overview compact">
                    <h1>{pull.title}</h1>
                    <p class="overview-meta">
                        Opened by <strong>{pull.user_login}</strong> ·
                        <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code>
                    </p>
                    {#if rendered_body}
                        <div class="markdown-body">
                            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                            {@html rendered_body}
                        </div>
                    {/if}
                </article>
                {#each filtered_files as file (file.filename)}
                    {@const is_viewed = Boolean(viewed[file.filename])}
                    <div class="file-card" id="diff-{file.filename}">
                        <div class="file-header">
                            <label class="viewed-btn" class:checked={is_viewed}>
                                <input
                                    type="checkbox"
                                    checked={is_viewed}
                                    onchange={() => toggle_viewed(file.filename)}
                                />
                                Viewed
                            </label>
                            <button
                                type="button"
                                class="flag-header-btn"
                                class:flagged={Boolean(flagged[file.filename])}
                                onclick={() => toggle_flag(file.filename)}
                            >
                                ⚑
                            </button>
                            <span class="file-path">{file.filename}</span>
                            <span class="spacer"></span>
                            {#if file.filename.endsWith('.rs')}
                                <button
                                    type="button"
                                    class="flag-header-btn"
                                    onclick={() => (show_raw_diff = !show_raw_diff)}
                                >
                                    {show_raw_diff ? 'Show Pseudocode' : pseudo_loading[file.filename] ? 'Pseudocode…' : 'Show Raw'}
                                </button>
                            {/if}
                            <span class="stat-add">+{file.additions}</span>
                            <span class="stat-del">−{file.deletions}</span>
                        </div>
                        {#if !is_viewed}
                            {#if file.patch || pseudo_diffs[file.filename]}
                                <table class="diff-table">
                                    <tbody>
                                        {#each diff_lines_for(file) as line, index (index)}
                                            <tr class="diff-row {line.kind}">
                                                <td class="gutter">{line.old_line ?? ''}</td>
                                                <td class="gutter">{line.new_line ?? ''}</td>
                                                <td class="sigil">
                                                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
                                                </td>
                                                <td class="code-cell">
                                                    {#if line.kind === 'hunk'}
                                                        {line.text}
                                                    {:else}
                                                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                                                        {@html highlight_line(line.text) || '&nbsp;'}
                                                    {/if}
                                                </td>
                                            </tr>
                                        {/each}
                                    </tbody>
                                </table>
                            {:else}
                                <p class="empty">Binary file or diff too large to display inline.</p>
                            {/if}
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
    </section>
</div>

<IdeOverlays
    owner={repository.owner}
    name={repository.name}
    files={all_paths}
    filters={[...PR_FILTERS]}
    can_toggle_ide={true}
    on_select_file={(path) => select_file(path, { pin: true, pin_current: true })}
    on_select_tab_index={select_tab_index}
    on_select_filter={(id) => (status_filter = id as typeof status_filter)}
    on_toggle_sidebar={() => (sidebar_open = !sidebar_open)}
    on_toggle_ide={toggle_ide_mode}
>
    {#snippet overview()}
        <article class="overview">
            <h1 class="peek-pr-title">#{pull.number} {pull.title}</h1>
            <p class="overview-meta">
                Opened by <strong>{pull.user_login}</strong> ·
                <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code> ·
                <span class="stat-add">+{pull.additions}</span>
                <span class="stat-del">−{pull.deletions}</span>
            </p>
            {#if rendered_body}
                <div class="markdown-body">
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                    {@html rendered_body}
                </div>
            {:else}
                <p class="empty-body">No description provided.</p>
            {/if}
        </article>
    {/snippet}
</IdeOverlays>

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
    .mode-toggle {
        height: 28px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface-muted);
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
    }
    .mode-toggle.active {
        background: #ddf4ff;
        border-color: #54aeff;
        color: var(--accent);
    }
    .repo-link { font-weight: 600; color: var(--text); white-space: nowrap; }
    .pr-badge {
        padding: 1px 8px;
        border-radius: 2em;
        background: #dafbe1;
        color: #1a7f37;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
    }
    .pr-badge.draft { background: var(--surface-muted); color: var(--muted); }
    .branch-flow {
        font-size: 12px;
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .spacer { flex: 1; }
    .stats {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        font-family: var(--mono);
        white-space: nowrap;
    }
    .stat-add { color: #1a7f37; font-weight: 600; }
    .stat-del { color: var(--danger); font-weight: 600; }
    .stat-viewed { color: var(--muted); font-family: var(--sans); }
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
    .topbar-btn.primary { border-color: transparent; background: var(--open); color: #fff; }
    .workbench {
        display: grid;
        grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
        height: calc(100vh - var(--topbar-height));
        overflow: hidden;
    }
    .workbench.collapsed { grid-template-columns: minmax(0, 1fr); }
    .sidebar {
        display: flex;
        flex-direction: column;
        min-height: 0;
        border-right: 1px solid var(--border);
        background: var(--surface-muted);
    }
    .sidebar-header {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        border-bottom: 1px solid var(--border-muted);
        flex: none;
    }
    .sidebar-header input {
        width: 100%;
        height: 28px;
        padding: 0 9px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font-size: 12.5px;
    }
    .filter-pills { display: flex; gap: 4px; }
    .filter-pill {
        flex: 1;
        height: 23px;
        padding: 0 5px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--muted);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
    }
    .filter-pill.active {
        background: #dbeafe;
        border-color: #93c5fd;
        color: #1e3a8a;
        font-weight: 600;
    }
    .tree-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
    }
    .overview-row {
        height: 26px;
        display: flex;
        align-items: center;
    }
    .overview-row:hover { background: var(--hover); }
    .overview-row.active {
        background: #dbeafe;
        box-shadow: inset 0 1px 0 #93c5fd, inset 0 -1px 0 #93c5fd;
    }
    .overview-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 26px;
        padding: 0 10px;
        border: none;
        background: none;
        text-align: left;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--text);
        cursor: pointer;
    }
    .pr-pill {
        width: 18px;
        height: 15px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 3px;
        background: var(--border-muted);
        font: 700 10px/1 var(--mono);
        color: var(--text);
    }
    .editor-area {
        display: flex;
        flex-direction: column;
        min-width: 0;
        overflow: hidden;
    }
    .tabbar {
        display: flex;
        overflow-x: auto;
        height: 38px;
        background: var(--surface-muted);
        border-bottom: 1px solid var(--border);
        flex: none;
    }
    .tab {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px;
        border-right: 1px solid var(--border-muted);
        font-size: 13px;
        color: var(--muted);
        cursor: pointer;
        white-space: nowrap;
    }
    .tab.active {
        background: var(--surface);
        color: var(--text);
        font-weight: 600;
        box-shadow: inset 0 2px 0 var(--accent);
    }
    .tab.preview {
        font-style: italic;
    }
    .tab-folder { font-size: 11px; color: var(--muted); font-weight: 400; }
    .tab-close { border: none; background: none; color: var(--muted); padding: 0 2px; }
    .file-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        flex: none;
        font-size: 12px;
    }
    .viewed-btn,
    .flag-header-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
        cursor: pointer;
    }
    .viewed-btn.checked { background: #ddf4ff; border-color: #54aeff; color: var(--accent); }
    .flag-header-btn.flagged { background: #fef3c7; border-color: #f59e0b; color: #b45309; }
    .file-path { font-family: var(--mono); color: var(--text); }
    .diff-scroll,
    .overview-scroll,
    .all-files-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
    }
    .overview-scroll { padding: 28px 36px 48px; }
    .all-files-scroll { display: block; padding: 16px 20px 48px; }
    .restoring { visibility: hidden; }
    .overview { max-width: 820px; }
    .overview.compact {
        max-width: none;
        padding: 16px 20px;
        margin-bottom: 16px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
    }
    .overview h1 { margin: 0 0 8px; font-size: 22px; }
    .peek-pr-title { font-size: 18px !important; }
    .overview-meta { margin: 0 0 20px; font-size: 13px; color: var(--muted); }
    .empty-body { color: var(--muted); font-style: italic; }
    .file-card {
        margin-bottom: 16px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
        background: var(--surface);
    }
    .diff-table {
        width: 100%;
        border-collapse: collapse;
        font: 12px/20px var(--mono);
    }
    .diff-row.add { background: #e6ffec; }
    .diff-row.del { background: #ffebe9; }
    .diff-row.hunk { background: #ddf4ff; color: var(--muted); }
    .gutter {
        width: 44px;
        padding: 0 8px;
        text-align: right;
        color: var(--muted);
        user-select: none;
        vertical-align: top;
    }
    .sigil {
        width: 18px;
        text-align: center;
        color: var(--muted);
        user-select: none;
        vertical-align: top;
    }
    .diff-row.add .sigil { color: #1a7f37; }
    .diff-row.del .sigil { color: var(--danger); }
    .code-cell { padding: 0 12px 0 4px; white-space: pre-wrap; word-break: break-word; }
    .empty { padding: 20px; margin: 0; color: var(--muted); }
    .markdown-body { font-size: 14.5px; line-height: 1.6; color: var(--text); }
    .markdown-body :global(pre) {
        overflow-x: auto;
        padding: 12px;
        border: 1px solid var(--border-muted);
        border-radius: var(--radius);
        background: var(--surface-muted);
        font: 12.5px/1.5 var(--mono);
    }
    .markdown-body :global(code) {
        padding: 0.15em 0.35em;
        border-radius: 4px;
        background: var(--surface-muted);
        font-family: var(--mono);
        font-size: 0.88em;
    }
    .markdown-body :global(pre code) { padding: 0; background: transparent; }
</style>
