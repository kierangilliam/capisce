<script lang="ts">
    import { untrack } from 'svelte';
    import { inertia, router } from '@inertiajs/svelte';
    import CodeViewer from '@/components/CodeViewer.svelte';
    import FlavorNotice from '@/components/FlavorNotice.svelte';
    import ImageLightbox from '@/components/ImageLightbox.svelte';
    import FileTree from '@/components/FileTree.svelte';
    import Dock from '@/components/focus/Dock.svelte';
    import FocusBar from '@/components/focus/FocusBar.svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import MenuButton from '@/components/focus/MenuButton.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import RepositorySettingsModal from '@/components/RepositorySettingsModal.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import { flavor } from '@/lib/flavor.svelte';
    import { tidy_menu, type MenuEntry } from '@/lib/menu';
    import { FLAVOR_BLURBS, FLAVOR_LABELS, FLAVORS, github_blob_api_url, has_pseudocode_extension } from '@/lib/pseudocode';
    import { viewport } from '@/lib/viewport.svelte';
    import type { TreeFileItem } from '@/lib/file_tree';
    import { xsrf_headers } from '@/lib/http';
    import { build_blob_url, parse_line_hash, type LineRange } from '@/lib/line_links';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target } from '@/lib/shortcuts';
    import { close_tab, open_tab, pin_tab, tab_labels, type OpenTabOptions, type TabState } from '@/lib/tabs';
    import type {
        BlobResponse,
        Comment,
        ComprehensionSummary,
        FileComprehension,
        PseudocodeFlavor,
        Repository,
        User,
    } from '@/lib/types';
    import { UNCONFIGURED_VIEWED_SETTINGS, type ViewedSettings } from '@/lib/viewed_globs';

    let {
        repository,
        branch,
        head_sha,
        comprehension,
        viewed_settings = UNCONFIGURED_VIEWED_SETTINGS,
        initial_path = null,
        user,
        github_connected = true,
        pseudocode_flavor = null,
    }: {
        repository: Repository;
        branch: string;
        head_sha: string | null;
        comprehension: ComprehensionSummary;
        viewed_settings?: ViewedSettings;
        initial_path?: string | null;
        user?: User | null;
        github_connected?: boolean;
        pseudocode_flavor?: PseudocodeFlavor | null;
    } = $props();

    $effect.pre(() => flavor.init(pseudocode_flavor, Boolean(user)));

    let sidebar_open = $state(true);
    // Phones: the file tree slides over the file instead of sitting beside it.
    let drawer_open = $state(false);
    let compact = $derived(viewport.compact);
    let overlays = $state<{ open_command: () => void; open_quick_open: () => void; open_shortcuts: () => void } | null>(null);
    let settings_open = $state(false);
    let search = $state('');
    let status_filter = $state<'all' | 'unread' | 'viewed' | 'flagged' | 'changed'>('all');
    let flagged = $state<Record<string, boolean>>({});
    let tab_state = $state<TabState>({ tabs: [], active: undefined });
    let selected_lines = $state<LineRange | null>(null);
    // `${flavor}:${path}` for files the server renders as pseudocode, the bare path for the rest.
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
        ...(can_track
            ? [
                  { id: 'unread' as const, label: 'Unread' },
                  { id: 'viewed' as const, label: 'Viewed' },
              ]
            : []),
        { id: 'flagged', label: 'Flagged' },
        ...(can_track && comprehension.changed_since_read > 0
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

    function blob_key(path: string, in_flavor: PseudocodeFlavor = flavor.current): string {
        return has_pseudocode_extension(path) ? `${in_flavor}:${path}` : path;
    }

    // The current flavor's blob. While another flavor loads, the last one stays on screen; a file with
    // no preset renders nothing in any flavor, so any flavor's copy of it will do.
    function blob_for(path: string): BlobResponse | null {
        const current = blobs[blob_key(path)];
        if (current) return current;
        for (const other of FLAVORS) {
            const found = blobs[blob_key(path, other)];
            if (found) return found;
        }
        return null;
    }

    function blob_settled(path: string): boolean {
        const found = blob_for(path);
        return Boolean(blobs[blob_key(path)] || (found && !found.rendered && !found.transform_error));
    }

    async function load_blob(path: string, silent = false) {
        const in_flavor = flavor.current;
        const key = blob_key(path, in_flavor);
        if (blob_settled(path) || in_flight_blobs.has(key)) return;
        in_flight_blobs.add(key);
        const showing = blob_for(path) !== null;
        if (!silent) {
            if (!showing) loading_path = path;
            blob_error = null;
        }
        try {
            const git_ref = head_sha ?? branch;
            const response = await fetch(github_blob_api_url(repository.owner, repository.name, git_ref, path, in_flavor));
            if (!response.ok) throw new Error(`Could not load ${path}.`);
            const data = (await response.json()) as BlobResponse;
            blobs = { ...blobs, [key]: data };
        } catch (caught) {
            if (!silent) {
                blob_error = caught instanceof Error ? caught.message : String(caught);
            }
        } finally {
            in_flight_blobs.delete(key);
            if (!silent && loading_path === path) {
                loading_path = null;
            }
        }
    }

    // A flavor switch re-fetches the open file in the new flavor.
    $effect(() => {
        void flavor.current;
        const active = tab_state.active;
        if (active) untrack(() => void load_blob(active));
    });

    let flavor_entry = $derived<MenuEntry>({
        label: 'Pseudocode flavor',
        icon: 'type',
        value: flavor.saving ? `${FLAVOR_LABELS[flavor.current]}…` : FLAVOR_LABELS[flavor.current],
        choices_caption: user ? 'Saved to your account' : 'Saved in this browser',
        choices: FLAVORS.map((choice) => ({
            label: FLAVOR_LABELS[choice],
            sub: FLAVOR_BLURBS[choice],
            selected: flavor.current === choice,
            run: () => void flavor.choose(choice),
        })),
    });

    let page_commands = $derived(
        FLAVORS.map((choice) => ({
            id: `flavor-${choice}`,
            label: `Pseudocode flavor: ${FLAVOR_LABELS[choice]}`,
            hint: flavor.current === choice ? '✓' : undefined,
            group: 'This repository',
            run: () => void flavor.choose(choice),
        })),
    );

    let pulls_href = $derived(`/${repository.owner}/${repository.name}/pulls`);
    let repo_entries = $derived<MenuEntry[]>(
        tidy_menu([
            { label: 'Go to file', icon: 'search', hint: shortcut_label('mod+p'), run: () => overlays?.open_quick_open() },
            { label: 'Pull requests', icon: 'pr', href: pulls_href },
            !compact && {
                label: sidebar_open ? 'Hide file tree' : 'Show file tree',
                icon: 'sidebar',
                hint: shortcut_label('mod+b'),
                run: () => (sidebar_open = !sidebar_open),
            },
            flavor_entry,
            { kind: 'sep' },
            can_track && { label: 'Review settings…', icon: 'gear', run: () => (settings_open = true) },
            Boolean(repository.html_url) && { label: 'Open on GitHub', icon: 'ext', href: repository.html_url, external: true },
            !compact && { label: 'Keyboard shortcuts', icon: 'kbd', hint: shortcut_label('mod+/'), run: () => overlays?.open_shortcuts() },
            compact && { kind: 'sep' },
            compact && user && { label: 'Your repositories', icon: 'repo', href: '/repositories' },
            compact && user && !github_connected && { label: 'Reconnect GitHub', icon: 'reload', run: () => (window.location.href = '/auth/github/redirect') },
            compact && user && { label: 'Sign out', icon: 'signout', run: () => router.post('/logout') },
            compact && !user && { label: 'Sign in with GitHub', icon: 'user', run: () => (window.location.href = '/auth/github/redirect') },
        ]),
    );

    function select_file(
        path: string,
        options: OpenTabOptions & { preserve_lines?: boolean; update_url?: boolean } = {},
    ) {
        drawer_open = false;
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

    // Cmd/Ctrl+W only reaches the page in installed-app windows; Alt+W (by physical key) works in a normal tab.
    function handle_window_keydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        const close_combo =
            (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'w') ||
            (event.altKey && !mod && !event.shiftKey && event.code === 'KeyW' && !is_typing_target(event.target));
        if (close_combo && tab_state.active) {
            event.preventDefault();
            handle_close_tab(tab_state.active);
        }
    }

    function select_tab_index(index: number) {
        const path = tab_state.tabs[index];
        if (path) select_file(path);
    }

    async function mark_read_paths(paths: string[]) {
        if (!can_track || !repository.id || paths.length === 0) return;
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
        router.reload({ only: ['comprehension'] });
    }

    async function unmark_read_paths(paths: string[]) {
        if (!can_track || !repository.id || paths.length === 0) return;
        await fetch(`/api/repositories/${repository.id}/reads`, {
            method: 'DELETE',
            headers: xsrf_headers({ 'content-type': 'application/json' }),
            body: JSON.stringify({ branch, paths }),
        });
        router.reload({ only: ['comprehension'] });
    }

    async function toggle_read_path(path: string) {
        const file = comprehension.files.find((entry) => entry.path === path);
        if (!file || file.auto_viewed) return;
        await (file.read ? unmark_read_paths([path]) : mark_read_paths([path]));
    }

    async function set_folder_read(paths: string[], mark_viewed: boolean) {
        await (mark_viewed ? mark_read_paths(paths) : unmark_read_paths(paths));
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
</script>

<ImageLightbox />
<FlavorNotice />

<svelte:window onkeydown={handle_window_keydown} />

<svelte:head>
    <title>{repository.owner}/{repository.name} · Capisce Hub</title>
</svelte:head>

<FocusBar
    back={user ? { href: '/repositories', label: 'Your repositories' } : undefined}
    {user}
    {github_connected}
    menu={repo_entries}
    menu_header={{ title: `${repository.owner}/${repository.name}`, sub: branch, icon: 'repo' }}
    on_command={() => overlays?.open_command()}
>
    {#snippet title()}
        <span class="bar-title">{compact ? repository.name : `${repository.owner}/${repository.name}`}</span>
    {/snippet}
    {#snippet sub()}
        {#if compact}<span>{repository.owner}</span><span>·</span>{/if}
        <span class="branch-chip"><Icon name="branch" size={13} />{branch}</span>
        {#if can_track}
            <span class="comprehension" title="{comprehension.read_files} of {comprehension.total_files} files viewed">
                <strong>{comprehension.percent}%</strong> understood
                {#if comprehension.changed_since_read > 0}
                    · <span class="changed">{comprehension.changed_since_read} changed</span>
                {/if}
            </span>
        {/if}
    {/snippet}
    {#snippet actions()}
        <a use:inertia={{ prefetch: 'hover' }} href={pulls_href} class="quiet-btn">Pull requests</a>
    {/snippet}
</FocusBar>

<div class="workbench" class:collapsed={!sidebar_open || compact}>
    {#if compact && drawer_open}
        <button type="button" class="drawer-backdrop" aria-label="Close file tree" onclick={() => (drawer_open = false)}></button>
    {/if}
    {#if (sidebar_open && !compact) || drawer_open}
        <aside class="sidebar" class:drawer={compact}>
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
                            <ShortcutHint combo={String(index + 1)} />
                        </button>
                    {/each}
                </div>
            </div>
            <div class="tree-scroll">
                <FileTree
                    items={filtered_items}
                    active={tab_state.active}
                    {can_track}
                    force_expand={Boolean(search.trim()) || status_filter !== 'all'}
                    on_select={(path) => select_file(path)}
                    on_pin={pin_file}
                    on_prefetch={(path) => void load_blob(path, true)}
                    on_toggle_viewed={(path) => void toggle_read_path(path)}
                    on_toggle_folder_viewed={(paths, mark_viewed) => void set_folder_read(paths, mark_viewed)}
                    on_toggle_flag={toggle_flag}
                />
            </div>
        </aside>
    {/if}

    <section class="editor-area">
        {#if !compact}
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
                    {#if tab_state.active === path}<ShortcutHint combo="alt+w" placement="inline" />{/if}
                    <button
                        type="button"
                        class="tab-close"
                        aria-label="Close {label.name}"
                        title="Close ({shortcut_label('mod+w')} in an app window, {shortcut_label('alt+w')} in a browser tab)"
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
        {/if}

        {#if active_file}
            <div class="file-header">
                {#if can_track}
                    <label class="viewed-btn" class:checked={active_file.read}>
                        <input
                            type="checkbox"
                            checked={active_file.read}
                            disabled={active_file.auto_viewed}
                            onchange={() => void toggle_read_path(active_file.path)}
                        />
                        Viewed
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
                blob={blob_for(active_file.path)}
                loading={loading_path === active_file.path}
                error={blob_error}
                comments={active_comments}
                can_comment={can_track}
                {asset_context}
                {selected_lines}
                on_select_lines={handle_select_lines}
                on_add_comment={add_comment}
                on_resolve_comment={resolve_comment}
                on_choose_flavor={(choice) => void flavor.choose(choice)}
            />
        {:else}
            <p class="empty">Select a file from the sidebar or press <code>{shortcut_label('mod+p')}</code> to open one.</p>
        {/if}
    </section>
</div>

<IdeOverlays
    bind:this={overlays}
    {page_commands}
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
                    Comprehension: <strong>{comprehension.percent}%</strong>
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

{#if compact}
    <Dock label="Repository">
        <button type="button" class="f-dock-btn" class:active={drawer_open} aria-label="Files" onclick={() => (drawer_open = !drawer_open)}>
            <Icon name="files" size={24} />
        </button>
        <button type="button" class="f-dock-btn" aria-label="Go to file" onclick={() => overlays?.open_quick_open()}>
            <Icon name="search" size={24} />
        </button>
        <span class="f-dock-spacer"></span>
        <a use:inertia href={pulls_href} class="f-dock-btn" aria-label="Pull requests"><Icon name="pr" size={24} /></a>
        <MenuButton
            entries={repo_entries}
            label="More"
            variant="touch"
            header={{ title: `${repository.owner}/${repository.name}`, sub: branch, icon: 'repo' }}
        />
    </Dock>
{/if}

<RepositorySettingsModal
    {repository}
    settings={viewed_settings}
    bind:open={settings_open}
    on_saved={() => router.reload()}
/>

<style>
    .bar-title { overflow: hidden; text-overflow: ellipsis; }
    .branch-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 24px;
        padding: 0 8px;
        border-radius: 7px;
        background: var(--f-panel);
        color: var(--text);
        font: 12px var(--mono);
    }
    .comprehension { font-size: 12.5px; color: var(--muted); }
    .comprehension strong { color: var(--text); }
    .changed { color: var(--attention); font-weight: 600; }
    .quiet-btn {
        display: inline-flex;
        align-items: center;
        height: 34px;
        padding: 0 12px;
        border-radius: 9px;
        color: var(--text);
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
    }
    .quiet-btn:hover { background: var(--f-panel); text-decoration: none; }
    .topbar-btn {
        display: inline-flex;
        align-items: center;
        height: 30px;
        padding: 0 12px;
        border-radius: 8px;
        background: var(--f-panel);
        color: var(--text);
        font-size: 12.5px;
        font-weight: 600;
    }
    .topbar-btn:hover { background: var(--f-panel-2); text-decoration: none; }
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
        position: relative;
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

    /* Focus */
    .sidebar { background: #fff; border-right-color: var(--f-line-soft); }
    .sidebar-header { gap: 8px; padding: 12px 12px 10px; border-bottom: 0; }
    .sidebar-header input { height: 36px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--f-panel); font-size: 13px; }
    .sidebar-header input:focus { outline: 2px solid var(--f-ink); outline-offset: -2px; background: #fff; }
    .filter-pills { gap: 0; padding: 2px; border-radius: 9px; background: var(--f-panel); flex-wrap: nowrap; }
    .filter-pill { height: 26px; border: 0; border-radius: 7px; background: none; font-size: 12px; }
    .filter-pill.active { border: 0; background: #fff; color: var(--text); box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12); }
    .tabbar { height: 42px; background: #fff; border-bottom-color: var(--f-line-soft); }
    .tab { border-right: 0; }
    .tab.active { background: none; box-shadow: inset 0 -2px 0 var(--f-ink); }
    .file-header { min-height: 46px; border-bottom-color: var(--f-line-soft); }
    .viewed-btn,
    .flag-header-btn { height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: var(--f-panel); color: var(--text); }
    .viewed-btn.checked { border: 0; background: var(--f-green); color: #fff; }
    .flag-header-btn.flagged { border: 0; background: #fff8c5; color: var(--attention); }
    .drawer-backdrop { display: none; }

    @media (max-width: 720px) {
        .workbench { height: calc(100dvh - var(--topbar-height)); transition: height 0.22s ease; }
        .sidebar.drawer {
            position: fixed;
            top: 0;
            bottom: 0;
            left: 0;
            z-index: 70;
            width: min(88vw, 360px);
            padding-top: env(safe-area-inset-top, 0px);
            padding-bottom: var(--dock-space, 0px);
            border-radius: 0 20px 20px 0;
            box-shadow: 8px 0 30px rgba(15, 23, 42, 0.2);
        }
        .drawer-backdrop { display: block; position: fixed; inset: 0; z-index: 69; border: 0; background: rgba(10, 10, 12, 0.25); }
        .file-header { padding: 6px 12px; }
        .file-path { overflow: hidden; direction: rtl; text-align: left; text-overflow: ellipsis; white-space: nowrap; }
        .editor-area { padding-bottom: var(--dock-space, 0px); }
    }
</style>
