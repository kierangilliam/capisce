<script lang="ts">
    import { Deferred, inertia, router } from '@inertiajs/svelte';
    import CodeViewer from '@/components/CodeViewer.svelte';
    import FileTree from '@/components/FileTree.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import type { TreeFileItem } from '@/lib/file_tree';
    import { xsrf_headers } from '@/lib/http';
    import { build_blob_url, parse_line_hash, type LineRange } from '@/lib/line_links';
    import { close_tab, open_tab, pin_tab, tab_labels, type OpenTabOptions, type TabState } from '@/lib/tabs';
    import type { BlobResponse, Comment, ComprehensionSummary, FileComprehension, Repository, User } from '@/lib/types';

    let {
        repository,
        branch,
        content,
        read_marks,
        initial_path = null,
        user,
        github_connected: session_connected = true,
    }: {
        repository: Repository;
        branch: string;
        content: { github_connected: boolean; head_sha: string | null; file_tree: ComprehensionSummary; viewed_globs: string[] };
        read_marks?: { path: string; item_key: string; content_hash: string }[];
        initial_path?: string | null;
        user?: User | null;
        github_connected?: boolean;
    } = $props();

    let github_connected = $derived(content.github_connected && session_connected);
    let head_sha = $derived(content.head_sha);
    let viewed_globs = $derived(content.viewed_globs);
    let read_state_ready = $derived(read_marks !== undefined);
    let comprehension = $derived.by((): ComprehensionSummary => {
        const marks = new Map((read_marks ?? []).filter((mark) => !mark.item_key).map((mark) => [mark.path, mark]));
        const files = content.file_tree.files.map((file) => {
            const mark = marks.get(file.path);
            return {
                ...file,
                read: file.auto_viewed || Boolean(mark && (!file.content_hash || mark.content_hash === file.content_hash)),
                changed_since_read: !file.auto_viewed && Boolean(mark && file.content_hash && mark.content_hash !== file.content_hash),
            };
        });
        const read_files = files.filter((file) => !file.auto_viewed && file.read).length;
        const total_files = content.file_tree.total_files;
        return {
            ...content.file_tree,
            files,
            read_files,
            changed_since_read: files.filter((file) => file.changed_since_read).length,
            percent: total_files ? Math.floor((read_files * 100) / total_files) : 100,
        };
    });

    let sidebar_open = $state(true);
    let settings_open = $state(false);
    let settings_branch = $state('');
    let settings_globs = $state('');
    let settings_saving = $state(false);
    let settings_error = $state<string | null>(null);
    let search = $state('');
    let status_filter = $state<'all' | 'unread' | 'viewed' | 'flagged' | 'changed'>('all');
    let flagged = $state<Record<string, boolean>>({});
    let tab_state = $state<TabState>({ tabs: [], active: undefined });
    let selected_lines = $state<LineRange | null>(null);
    let blobs = $state<Record<string, BlobResponse>>({});
    let loading_path = $state<string | null>(null);
    let blob_error = $state<string | null>(null);
    let comments = $state<Comment[]>([]);
    const in_flight_blobs = new Set<string>();

    let flag_storage_key = $derived(`capisce:flags:${repository.owner}/${repository.name}`);
    let view_storage_key = $derived(`capisce:repo-view:${repository.owner}/${repository.name}:${branch}`);
    let can_track = $derived(Boolean(user && repository.id !== null));
    let all_paths = $derived(comprehension.files.map((file) => file.path));

    $effect(() => {
        if (typeof localStorage === 'undefined') return;
        try {
            const raw = localStorage.getItem(flag_storage_key);
            flagged = raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
        } catch {
            flagged = {};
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

    let filtered_items = $derived.by((): TreeFileItem[] => {
        const needle = search.trim().toLowerCase();
        return comprehension.files
            .filter((file) => {
                const is_flagged = Boolean(flagged[file.path]);
                if (status_filter === 'flagged' && !is_flagged) return false;
                if (can_track && status_filter === 'unread' && file.read) return false;
                if (can_track && status_filter === 'viewed' && !file.read) return false;
                if (can_track && status_filter === 'changed' && !file.changed_since_read) return false;
                if (!needle) return true;
                return file.path.toLowerCase().includes(needle);
            })
            .map((file) => ({
                path: file.path,
                viewed: file.read,
                auto_viewed: file.auto_viewed,
                changed: file.changed_since_read,
                flagged: Boolean(flagged[file.path]),
            }));
    });

    let filter_options = $derived.by((): { id: 'all' | 'unread' | 'viewed' | 'flagged' | 'changed'; label: string }[] => [
        { id: 'all', label: 'All' },
        ...(can_track && read_state_ready
            ? [
                  { id: 'unread' as const, label: 'Unread' },
                  { id: 'viewed' as const, label: 'Viewed' },
              ]
            : []),
        { id: 'flagged', label: 'Flagged' },
        ...(can_track && read_state_ready && comprehension.changed_since_read > 0
            ? [{ id: 'changed' as const, label: 'Changed' }]
            : []),
    ]);

    let labels = $derived(tab_labels(tab_state.tabs));
    let active_file = $derived.by((): FileComprehension | undefined => {
        if (!tab_state.active) return undefined;
        return (
            comprehension.files.find((file) => file.path === tab_state.active) ?? {
                path: tab_state.active,
                content_hash: null,
                auto_viewed: false,
                read: false,
                changed_since_read: false,
            }
        );
    });
    let active_comments = $derived(comments.filter((comment) => comment.path === tab_state.active));
    let asset_context = $derived(
        active_file
            ? {
                  owner: repository.owner,
                  name: repository.name,
                  git_ref: head_sha ?? branch,
                  file_path: active_file.path,
              }
            : undefined,
    );

    function sync_browser_url(path: string, range: LineRange | null) {
        if (typeof window === 'undefined') return;
        const url = build_blob_url(repository.owner, repository.name, branch, path, range);
        if (`${window.location.pathname}${window.location.hash}` !== url) {
            window.history.replaceState(window.history.state, '', url);
        }
    }

    function pick_default_file(files: FileComprehension[]): FileComprehension | undefined {
        const markdown_readme = files.find((file) => /^readme\.(md|mkdn|mdown|markdown|mdx)$/i.test(file.path));
        if (markdown_readme) return markdown_readme;
        const any_readme = files.find((file) => /^readme(\.[^/]+)?$/i.test(file.path));
        if (any_readme) return any_readme;
        return files.find((file) => !file.auto_viewed) ?? files[0];
    }

    $effect(() => {
        if (typeof window === 'undefined') return;
        const sync_from_hash = () => {
            selected_lines = parse_line_hash(window.location.hash);
        };
        window.addEventListener('hashchange', sync_from_hash);
        return () => window.removeEventListener('hashchange', sync_from_hash);
    });

    $effect(() => {
        if (!tab_state.active && (initial_path || comprehension.files.length > 0)) {
            const hash_lines = typeof window !== 'undefined' ? parse_line_hash(window.location.hash) : null;
            if (initial_path) {
                selected_lines = hash_lines;
                select_file(initial_path, { preserve_lines: true });
                return;
            }
            let saved_path: string | undefined;
            if (typeof sessionStorage !== 'undefined') {
                try {
                    saved_path = sessionStorage.getItem(view_storage_key) ?? undefined;
                } catch {
                    saved_path = undefined;
                }
            }
            const restored = saved_path
                ? comprehension.files.find((file) => file.path === saved_path)
                : undefined;
            const initial = restored ?? pick_default_file(comprehension.files);
            if (initial) {
                selected_lines = hash_lines;
                select_file(initial.path, { preserve_lines: true, update_url: false });
            }
        }
    });

    $effect(() => {
        if (can_track) {
            void load_comments();
        }
    });

    async function load_comments() {
        if (!repository.id) return;
        const response = await fetch(`/api/repositories/${repository.id}/comments?branch=${encodeURIComponent(branch)}`);
        if (response.ok) comments = (await response.json()) as Comment[];
    }

    async function load_blob(path: string, silent = false) {
        if (blobs[path] || in_flight_blobs.has(path)) return;
        in_flight_blobs.add(path);
        if (!silent) {
            loading_path = path;
            blob_error = null;
        }
        try {
            const git_ref = head_sha ?? branch;
            const response = await fetch(
                `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/blob?git_ref=${encodeURIComponent(git_ref)}&path=${encodeURIComponent(path)}`,
            );
            if (!response.ok) throw new Error(`Could not load ${path}.`);
            const data = (await response.json()) as BlobResponse;
            blobs = { ...blobs, [path]: data };
        } catch (caught) {
            if (!silent) {
                blob_error = caught instanceof Error ? caught.message : String(caught);
            }
        } finally {
            in_flight_blobs.delete(path);
            if (!silent && loading_path === path) {
                loading_path = null;
            }
        }
    }

    function select_file(
        path: string,
        options: OpenTabOptions & { preserve_lines?: boolean; update_url?: boolean } = {},
    ) {
        const switching_file = tab_state.active !== path;
        tab_state = open_tab(tab_state, path, options);
        if (switching_file && !options.preserve_lines) {
            selected_lines = null;
        }
        if (options.update_url !== false) {
            sync_browser_url(path, selected_lines);
        }
        if (typeof sessionStorage !== 'undefined') {
            try {
                sessionStorage.setItem(view_storage_key, path);
            } catch {
                // ignore storage errors
            }
        }
        void load_blob(path);
    }

    function handle_select_lines(range: LineRange | null) {
        selected_lines = range;
        if (tab_state.active) {
            sync_browser_url(tab_state.active, range);
        }
    }

    function handle_close_tab(path: string) {
        const was_active = tab_state.active === path;
        tab_state = close_tab(tab_state, path);
        if (was_active) {
            selected_lines = null;
            if (tab_state.active) {
                sync_browser_url(tab_state.active, null);
                void load_blob(tab_state.active);
            } else if (typeof window !== 'undefined') {
                window.history.replaceState(
                    window.history.state,
                    '',
                    `/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`,
                );
            }
        }
    }

    function pin_file(path: string) {
        select_file(path, { pin: true });
    }

    function select_tab_index(index: number) {
        const path = tab_state.tabs[index];
        if (path) select_file(path);
    }

    async function mark_read_paths(paths: string[]) {
        if (!can_track || !read_state_ready || !repository.id || paths.length === 0) return;
        const hash_by_path = new Map(
            comprehension.files.map((file) => [file.path, file.content_hash ?? head_sha ?? '']),
        );
        await Promise.all(
            paths
                .map((path) => ({ path, content_hash: hash_by_path.get(path) ?? head_sha ?? '' }))
                .filter((entry) => entry.content_hash.length > 0)
                .map((entry) =>
                    fetch(`/api/repositories/${repository.id}/reads`, {
                        method: 'POST',
                        headers: xsrf_headers({ 'content-type': 'application/json' }),
                        body: JSON.stringify({
                            branch,
                            path: entry.path,
                            content_hash: entry.content_hash,
                            source: 'manual',
                        }),
                    }),
                ),
        );
        router.reload({ only: ['read_marks'] });
    }

    async function toggle_read_path(path: string) {
        const file = comprehension.files.find((entry) => entry.path === path);
        if (!file || file.auto_viewed) return;
        await mark_read_paths([path]);
    }

    async function add_comment(line: number, body: string, parent_id?: number) {
        if (!can_track || !repository.id || !tab_state.active) return;
        const response = await fetch(`/api/repositories/${repository.id}/comments`, {
            method: 'POST',
            headers: xsrf_headers({ 'content-type': 'application/json' }),
            body: JSON.stringify({
                branch,
                path: tab_state.active,
                line,
                commit_sha: head_sha ?? branch,
                parent_id: parent_id ?? null,
                body,
            }),
        });
        if (response.ok) {
            const created = (await response.json()) as Comment;
            comments = [...comments, created];
        }
    }

    async function resolve_comment(comment_id: number) {
        const response = await fetch(`/api/comments/${comment_id}/resolve`, {
            method: 'POST',
            headers: xsrf_headers(),
        });
        if (response.ok) {
            const updated = (await response.json()) as Comment;
            comments = comments.map((entry) => (entry.id === updated.id ? updated : entry));
        }
    }

    function open_settings() {
        settings_branch = repository.default_branch;
        settings_globs = viewed_globs.join('\n');
        settings_error = null;
        settings_open = true;
    }

    async function save_settings(event: SubmitEvent) {
        event.preventDefault();
        if (!repository.id || settings_saving) return;
        settings_saving = true;
        settings_error = null;
        try {
            const globs = settings_globs
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean);
            const response = await fetch(`/api/repositories/${repository.id}/settings`, {
                method: 'PUT',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({
                    default_branch: settings_branch.trim() || repository.default_branch,
                    viewed_globs: globs,
                }),
            });
            if (!response.ok) throw new Error('Could not save repository settings.');
            settings_open = false;
            router.reload();
        } catch (caught) {
            settings_error = caught instanceof Error ? caught.message : String(caught);
        } finally {
            settings_saving = false;
        }
    }
</script>

<svelte:head>
    <title>{repository.owner}/{repository.name} · Capisce Hub</title>
</svelte:head>

<header class="topbar">
    <a use:inertia href={user ? '/repositories' : '/'} class="repo-link">{repository.owner}/{repository.name}</a>
    <code class="branch-pill">{branch}</code>
    <span class="spacer"></span>
    {#if can_track}
        <Deferred data="read_marks">
            {#snippet fallback()}<span class="comprehension" role="status">Loading read state…</span>{/snippet}
            {#snippet rescue()}
                <button type="button" class="topbar-btn" onclick={() => router.reload({ only: ['read_marks'] })}>Retry read state</button>
            {/snippet}
            <span class="comprehension">
                <strong>{comprehension.percent}%</strong> comprehended ({comprehension.read_files}/{comprehension.total_files})
                {#if comprehension.changed_since_read > 0}
                    · <span class="changed">{comprehension.changed_since_read} changed</span>
                {/if}
            </span>
        </Deferred>
    {/if}
    <a use:inertia={{ prefetch: 'hover' }} href="/{repository.owner}/{repository.name}/pulls" class="topbar-btn">
        Pull requests
    </a>
    {#if can_track}
        <button type="button" class="topbar-btn" onclick={open_settings}>Settings</button>
    {/if}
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
                <input type="search" placeholder="Filter files…" bind:value={search} />
                <div class="filter-pills" role="group" aria-label="Filter files">
                    {#each filter_options as option, index (option.id)}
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
                <FileTree
                    items={filtered_items}
                    active={tab_state.active}
                    can_track={can_track && read_state_ready}
                    force_expand={Boolean(search.trim()) || status_filter !== 'all'}
                    on_select={(path) => select_file(path)}
                    on_pin={pin_file}
                    on_prefetch={(path) => void load_blob(path, true)}
                    on_toggle_viewed={(path) => void toggle_read_path(path)}
                    on_toggle_folder_viewed={(paths) => void mark_read_paths(paths)}
                    on_toggle_flag={toggle_flag}
                />
            </div>
        </aside>
    {/if}

    <section class="editor-area">
        <div class="tabbar" role="tablist">
            {#each tab_state.tabs as path (path)}
                {@const label = labels.get(path) ?? { name: path }}
                <div
                    role="tab"
                    tabindex="0"
                    aria-selected={tab_state.active === path}
                    class="tab"
                    class:active={tab_state.active === path}
                    class:preview={tab_state.preview === path}
                    onclick={() => select_file(path)}
                    ondblclick={() => (tab_state = pin_tab(tab_state, path))}
                    onkeydown={(event) => event.key === 'Enter' && select_file(path)}
                >
                    <span>{label.name}</span>
                    {#if label.folder}<span class="tab-folder">{label.folder}</span>{/if}
                    <button
                        type="button"
                        class="tab-close"
                        aria-label="Close {label.name}"
                        onclick={(event) => {
                            event.stopPropagation();
                            handle_close_tab(path);
                        }}
                    >
                        ×
                    </button>
                </div>
            {/each}
        </div>

        {#if active_file}
            <div class="file-header">
                {#if can_track}
                    <label class="viewed-btn" class:checked={active_file.read}>
                        <input
                            type="checkbox"
                            checked={active_file.read}
                            disabled={!read_state_ready || active_file.auto_viewed}
                            onchange={() => void toggle_read_path(active_file.path)}
                        />
                        {read_state_ready ? 'Viewed' : 'Loading read state…'}
                    </label>
                {/if}
                <button
                    type="button"
                    class="flag-header-btn"
                    class:flagged={Boolean(flagged[active_file.path])}
                    onclick={() => toggle_flag(active_file.path)}
                >
                    ⚑ {flagged[active_file.path] ? 'Flagged' : 'Flag'}
                </button>
                <span class="file-path">{active_file.path}</span>
            </div>
            <CodeViewer
                blob={blobs[active_file.path] ?? null}
                loading={loading_path === active_file.path}
                error={blob_error}
                comments={active_comments}
                can_comment={can_track}
                {asset_context}
                {selected_lines}
                on_select_lines={handle_select_lines}
                on_add_comment={add_comment}
                on_resolve_comment={resolve_comment}
            />
        {:else}
            <p class="empty">Select a file from the sidebar or press <code>⌘P</code> to open one.</p>
        {/if}
    </section>
</div>

<IdeOverlays
    owner={repository.owner}
    name={repository.name}
    files={all_paths}
    filters={filter_options}
    on_select_file={(path) => select_file(path, { pin: true, pin_current: true })}
    on_select_tab_index={select_tab_index}
    on_select_filter={(id) => (status_filter = id as typeof status_filter)}
    on_toggle_sidebar={() => (sidebar_open = !sidebar_open)}
>
    {#snippet overview()}
        <div class="peek-repo">
            <h2>{repository.owner}/{repository.name}</h2>
            {#if repository.description}
                <p class="peek-desc">{repository.description}</p>
            {/if}
            <p class="peek-meta">Default branch: <code>{branch}</code></p>
            {#if can_track}
                <p class="peek-meta">
                    Comprehension: <strong>{read_state_ready ? `${comprehension.percent}%` : 'Loading…'}</strong>
                    ({comprehension.read_files}/{comprehension.total_files} files)
                </p>
            {/if}
            <div class="peek-links">
                <a use:inertia href="/{repository.owner}/{repository.name}/pulls" class="topbar-btn">Pull requests</a>
                {#if repository.html_url}
                    <a href={repository.html_url} target="_blank" rel="noreferrer" class="topbar-btn">GitHub ↗</a>
                {/if}
            </div>
        </div>
    {/snippet}
</IdeOverlays>

{#if settings_open}
    <div class="settings-backdrop" role="presentation" onclick={() => (settings_open = false)}>
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
        <div class="settings-modal" role="dialog" aria-modal="true" tabindex="-1" onclick={(e) => e.stopPropagation()}>
            <div class="settings-header">
                <strong>Repository settings</strong>
                <button type="button" class="settings-close" onclick={() => (settings_open = false)}>×</button>
            </div>
            <form class="settings-form" onsubmit={save_settings}>
                <label class="settings-field">
                    <span>Default branch</span>
                    <input type="text" bind:value={settings_branch} required />
                </label>
                <label class="settings-field">
                    <span>Viewed by default (one glob per line)</span>
                    <textarea rows="6" bind:value={settings_globs} placeholder="*.lock&#10;Cargo.lock&#10;database/migrations/**"></textarea>
                </label>
                {#if settings_error}
                    <p class="settings-error">{settings_error}</p>
                {/if}
                <div class="settings-actions">
                    <button type="button" class="topbar-btn" onclick={() => (settings_open = false)}>Cancel</button>
                    <button type="submit" class="topbar-btn primary" disabled={settings_saving}>
                        {settings_saving ? 'Saving…' : 'Save'}
                    </button>
                </div>
            </form>
        </div>
    </div>
{/if}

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
    .comprehension { font-size: 12px; color: var(--muted); }
    .comprehension strong { color: var(--text); }
    .changed { color: var(--attention); font-weight: 600; }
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
    .workbench.collapsed {
        grid-template-columns: minmax(0, 1fr);
    }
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
    .filter-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
    }
    .filter-pill {
        flex: 1;
        min-width: fit-content;
        height: 23px;
        padding: 0 6px;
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
    .file-path { font-family: var(--mono); font-size: 12px; color: var(--text); }
    .empty { padding: 32px; color: var(--muted); }
    .peek-repo h2 { margin: 0 0 8px; font-size: 17px; }
    .peek-desc { margin: 0 0 14px; font-size: 13.5px; color: var(--muted); }
    .peek-meta { margin: 0 0 8px; font-size: 13px; color: var(--muted); }
    .peek-links { display: flex; gap: 8px; margin-top: 16px; }
    .settings-backdrop {
        position: fixed;
        inset: 0;
        z-index: 60;
        background: rgba(15, 23, 42, 0.28);
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding-top: 12vh;
    }
    .settings-modal {
        width: min(480px, calc(100vw - 32px));
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 10px;
        box-shadow: 0 20px 50px rgba(15, 23, 42, 0.24);
        overflow: hidden;
    }
    .settings-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-bottom: 1px solid var(--border);
        font-size: 14px;
    }
    .settings-close {
        border: none;
        background: none;
        font-size: 18px;
        color: var(--muted);
        cursor: pointer;
    }
    .settings-form {
        display: flex;
        flex-direction: column;
        gap: 14px;
        padding: 16px;
    }
    .settings-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--text);
    }
    .settings-field input,
    .settings-field textarea {
        padding: 8px 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font: 12.5px/1.45 var(--mono);
        color: var(--text);
    }
    .settings-error {
        margin: 0;
        font-size: 12.5px;
        color: var(--danger);
    }
    .settings-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
</style>
