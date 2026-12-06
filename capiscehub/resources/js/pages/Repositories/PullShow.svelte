<script lang="ts">
    import { inertia } from '@inertiajs/svelte';
    import { parse_patch } from '@/lib/diff';
    import { highlight_line } from '@/lib/highlight';
    import { render_markdown } from '@/lib/markdown';
    import { close_tab, open_tab, tab_labels, type TabState } from '@/lib/tabs';
    import type { GitHubPullDetail, GitHubPullFile, Repository, User } from '@/lib/types';

    let {
        repository,
        pull,
        files,
        auto_viewed_paths,
        user,
    }: {
        repository: Repository;
        pull: GitHubPullDetail;
        files: GitHubPullFile[];
        auto_viewed_paths: string[];
        user?: User | null;
    } = $props();

    const OVERVIEW_TAB = '__overview__';

    let ide_mode = $state(true);
    let search = $state('');
    let tab_state = $state<TabState>({ tabs: [OVERVIEW_TAB], active: OVERVIEW_TAB });
    let viewed = $state<Record<string, boolean>>({});
    let initialized_for = $state<number | null>(null);

    $effect(() => {
        if (initialized_for !== pull.number) {
            const initial: Record<string, boolean> = {};
            for (const path of auto_viewed_paths) {
                initial[path] = true;
            }
            viewed = initial;
            tab_state = { tabs: [OVERVIEW_TAB], active: OVERVIEW_TAB };
            initialized_for = pull.number;
        }
    });

    let filtered_files = $derived(
        files.filter((file) => file.filename.toLowerCase().includes(search.trim().toLowerCase())),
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

    function select_file(filename: string) {
        if (ide_mode) {
            tab_state = open_tab(tab_state, filename);
        } else {
            const target = document.getElementById(`diff-${filename}`);
            target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }

    function toggle_viewed(filename: string) {
        viewed = { ...viewed, [filename]: !viewed[filename] };
    }

    function status_letter(status: string): string {
        if (status === 'added') return 'A';
        if (status === 'removed') return 'D';
        if (status === 'renamed') return 'R';
        return 'M';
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
        onclick={() => (ide_mode = !ide_mode)}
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
    <a use:inertia href="/{repository.owner}/{repository.name}/pulls" class="topbar-btn">
        Pull requests
    </a>
    <a href={pull.html_url} target="_blank" rel="noreferrer" class="topbar-btn">
        GitHub ↗
    </a>
    {#if !user}
        <a href="/auth/github/redirect" class="topbar-btn primary">Sign in</a>
    {/if}
</header>

<div class="workbench">
    <aside class="sidebar">
        <div class="sidebar-search">
            <input type="search" placeholder="Filter changed files…" bind:value={search} />
        </div>
        <ul class="file-list" role="tree">
            <li role="treeitem" aria-selected={ide_mode && tab_state.active === OVERVIEW_TAB}>
                <div class="row-wrap" class:active={ide_mode && tab_state.active === OVERVIEW_TAB}>
                    <button
                        type="button"
                        class="row-btn"
                        onclick={() => (tab_state = open_tab(tab_state, OVERVIEW_TAB))}
                    >
                        <span class="status-pill overview">PR</span>
                        <span class="name">Overview</span>
                    </button>
                </div>
            </li>
            {#each filtered_files as file (file.filename)}
                {@const is_viewed = Boolean(viewed[file.filename])}
                <li role="treeitem" aria-selected={ide_mode && tab_state.active === file.filename}>
                    <div
                        class="row-wrap"
                        class:active={ide_mode && tab_state.active === file.filename}
                        class:viewed={is_viewed}
                    >
                        <button
                            type="button"
                            class="row-btn"
                            title={file.filename}
                            onclick={() => select_file(file.filename)}
                        >
                            <span class="status-pill {file.status}">{status_letter(file.status)}</span>
                            <span class="name">{file.filename}</span>
                            <span class="mini-stat">
                                {#if file.additions > 0}<span class="stat-add">+{file.additions}</span>{/if}
                                {#if file.deletions > 0}<span class="stat-del">−{file.deletions}</span>{/if}
                            </span>
                        </button>
                        <input
                            type="checkbox"
                            class="row-check"
                            class:marked={is_viewed}
                            checked={is_viewed}
                            title="Mark file as viewed"
                            onchange={() => toggle_viewed(file.filename)}
                        />
                    </div>
                </li>
            {/each}
        </ul>
    </aside>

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
                        onclick={() => (tab_state = open_tab(tab_state, path))}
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
                    <span class="file-path">
                        {#if active_file.previous_filename}
                            {active_file.previous_filename} →
                        {/if}
                        {active_file.filename}
                    </span>
                    <span class="spacer"></span>
                    <span class="stat-add">+{active_file.additions}</span>
                    <span class="stat-del">−{active_file.deletions}</span>
                </div>
                <div class="diff-scroll">
                    {#if active_file.patch}
                        <table class="diff-table">
                            <tbody>
                                {#each parse_patch(active_file.patch) as line, index (index)}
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
            <div class="all-files-scroll">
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
                            <span class="file-path">{file.filename}</span>
                            <span class="spacer"></span>
                            <span class="stat-add">+{file.additions}</span>
                            <span class="stat-del">−{file.deletions}</span>
                        </div>
                        {#if !is_viewed}
                            {#if file.patch}
                                <table class="diff-table">
                                    <tbody>
                                        {#each parse_patch(file.patch) as line, index (index)}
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
    .pr-badge.draft {
        background: var(--surface-muted);
        color: var(--muted);
    }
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
    .sidebar {
        overflow: auto;
        border-right: 1px solid var(--border);
        background: var(--surface-muted);
    }
    .sidebar-search {
        padding: 12px;
        position: sticky;
        top: 0;
        background: var(--surface-muted);
        z-index: 1;
    }
    .sidebar-search input {
        width: 100%;
        height: 30px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
    }
    .file-list { list-style: none; margin: 0; padding: 4px 8px 16px; }
    .row-wrap {
        position: relative;
        display: flex;
        align-items: center;
        border-radius: var(--radius);
    }
    .row-wrap:hover { background: var(--hover); }
    .row-wrap.active { background: var(--hover); box-shadow: inset 3px 0 0 var(--accent); }
    .row-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 30px;
        padding: 0 28px 0 8px;
        border: none;
        background: none;
        text-align: left;
        font-size: 12px;
        color: var(--text);
    }
    .row-wrap.viewed .row-btn { color: var(--muted); opacity: 0.72; }
    .status-pill {
        flex: none;
        width: 18px;
        height: 16px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 3px;
        font: 700 10px/1 var(--mono);
        background: #ddf4ff;
        color: var(--accent);
    }
    .status-pill.added { background: #dafbe1; color: #1a7f37; }
    .status-pill.removed { background: #ffebe9; color: var(--danger); }
    .status-pill.renamed { background: #fff8c5; color: #9a6700; }
    .status-pill.overview { background: var(--border-muted); color: var(--text); }
    .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--mono);
    }
    .mini-stat {
        flex: none;
        display: inline-flex;
        gap: 4px;
        font: 11px var(--mono);
    }
    .row-check {
        position: absolute;
        right: 8px;
        margin: 0;
        opacity: 0;
        cursor: pointer;
    }
    .row-wrap:hover .row-check,
    .row-check.marked { opacity: 1; }
    .row-wrap:hover .mini-stat { opacity: 0; }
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
    .tab-folder { font-size: 11px; color: var(--muted); font-weight: 400; }
    .tab-close { border: none; background: none; color: var(--muted); padding: 0 2px; }
    .file-header {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        flex: none;
        font-size: 12px;
    }
    .viewed-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 26px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }
    .viewed-btn.checked { background: #ddf4ff; border-color: #54aeff; }
    .file-path { font-family: var(--mono); color: var(--text); }
    .diff-scroll,
    .overview-scroll,
    .all-files-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
    }
    .overview-scroll { padding: 28px 36px 48px; }
    .all-files-scroll { padding: 16px 20px 48px; display: flex; flex-direction: column; gap: 16px; }
    .overview { max-width: 820px; }
    .overview.compact {
        max-width: none;
        padding: 16px 20px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
    }
    .overview h1 { margin: 0 0 8px; font-size: 22px; }
    .overview-meta { margin: 0 0 20px; font-size: 13px; color: var(--muted); }
    .empty-body { color: var(--muted); font-style: italic; }
    .file-card {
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
    .code-cell {
        padding: 0 12px 0 4px;
        white-space: pre-wrap;
        word-break: break-word;
    }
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
