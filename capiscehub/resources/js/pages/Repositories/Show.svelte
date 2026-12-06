<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import CodeViewer from '@/components/CodeViewer.svelte';
    import FileTree from '@/components/FileTree.svelte';
    import { close_tab, open_tab, tab_labels, type TabState } from '@/lib/tabs';
    import type { BlobResponse, Comment, ComprehensionSummary, FileComprehension, Repository } from '@/lib/types';

    let {
        repository,
        branch,
        head_sha,
        comprehension,
    }: {
        repository: Repository;
        branch: string;
        head_sha: string | null;
        comprehension: ComprehensionSummary;
    } = $props();

    let ide_mode = $state(true);
    let search = $state('');
    let tab_state = $state<TabState>({ tabs: [], active: undefined });
    let blobs = $state<Record<string, BlobResponse>>({});
    let loading_path = $state<string | null>(null);
    let blob_error = $state<string | null>(null);
    let comments = $state<Comment[]>([]);

    let filtered_files = $derived(
        comprehension.files.filter((file) => file.path.toLowerCase().includes(search.trim().toLowerCase())),
    );
    let labels = $derived(tab_labels(tab_state.tabs));
    let active_file = $derived(comprehension.files.find((file) => file.path === tab_state.active));
    let active_comments = $derived(comments.filter((comment) => comment.path === tab_state.active));

    $effect(() => {
        if (!tab_state.active && comprehension.files.length > 0) {
            const first = comprehension.files.find((file) => !file.auto_viewed) ?? comprehension.files[0];
            if (first) select_file(first.path);
        }
    });

    $effect(() => {
        void load_comments();
    });

    async function load_comments() {
        const response = await fetch(`/api/repositories/${repository.id}/comments?branch=${encodeURIComponent(branch)}`);
        if (response.ok) comments = (await response.json()) as Comment[];
    }

    async function load_blob(path: string) {
        if (blobs[path]) return;
        loading_path = path;
        blob_error = null;
        try {
            const git_ref = head_sha ?? branch;
            const response = await fetch(
                `/api/repositories/${repository.id}/blob?git_ref=${encodeURIComponent(git_ref)}&path=${encodeURIComponent(path)}`,
            );
            if (!response.ok) throw new Error(`Could not load ${path}.`);
            const data = (await response.json()) as BlobResponse;
            blobs = { ...blobs, [path]: data };
        } catch (caught) {
            blob_error = caught instanceof Error ? caught.message : String(caught);
        } finally {
            loading_path = null;
        }
    }

    function select_file(path: string) {
        tab_state = open_tab(tab_state, path);
        void load_blob(path);
    }

    async function toggle_read(file: FileComprehension) {
        if (file.auto_viewed || !head_sha) return;
        await fetch(`/api/repositories/${repository.id}/reads`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ branch, path: file.path, content_hash: head_sha, source: 'manual' }),
        });
        router.reload({ only: ['comprehension'] });
    }

    async function add_comment(line: number, body: string, parent_id?: number) {
        if (!tab_state.active) return;
        const response = await fetch(`/api/repositories/${repository.id}/comments`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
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
        const response = await fetch(`/api/comments/${comment_id}/resolve`, { method: 'POST' });
        if (response.ok) {
            const updated = (await response.json()) as Comment;
            comments = comments.map((entry) => (entry.id === updated.id ? updated : entry));
        }
    }
</script>

<svelte:head>
    <title>{repository.owner}/{repository.name} · Capisce</title>
</svelte:head>

<header class="topbar">
    <button
        type="button"
        class="mode-toggle"
        class:active={ide_mode}
        onclick={() => (ide_mode = !ide_mode)}
    >
        IDE
    </button>
    <a use:inertia href="/repositories" class="repo-link">{repository.owner}/{repository.name}</a>
    <code class="branch-pill">{branch}</code>
    <span class="spacer"></span>
    <span class="comprehension">
        <strong>{comprehension.percent}%</strong> comprehended ({comprehension.read_files}/{comprehension.total_files})
        {#if comprehension.changed_since_read > 0}
            · <span class="changed">{comprehension.changed_since_read} changed</span>
        {/if}
    </span>
</header>

<div class="workbench" class:ide={ide_mode}>
    <aside class="sidebar">
        <div class="sidebar-search">
            <input type="search" placeholder="Filter files…" bind:value={search} />
        </div>
        <FileTree
            files={filtered_files}
            active={tab_state.active}
            on_select={select_file}
            on_toggle_read={(file) => void toggle_read(file)}
        />
    </aside>

    <section class="editor-area">
        {#if ide_mode}
            <div class="tabbar" role="tablist">
                {#each tab_state.tabs as path (path)}
                    {@const label = labels.get(path) ?? { name: path }}
                    <div
                        role="tab"
                        tabindex="0"
                        aria-selected={tab_state.active === path}
                        class="tab"
                        class:active={tab_state.active === path}
                        onclick={() => select_file(path)}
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
                                tab_state = close_tab(tab_state, path);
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
                <label class="viewed-btn" class:checked={active_file.read}>
                    <input
                        type="checkbox"
                        checked={active_file.read}
                        disabled={active_file.auto_viewed}
                        onchange={() => void toggle_read(active_file)}
                    />
                    Viewed
                </label>
                <span class="file-path">{active_file.path}</span>
            </div>
            <CodeViewer
                blob={blobs[active_file.path] ?? null}
                loading={loading_path === active_file.path}
                error={blob_error}
                comments={active_comments}
                on_add_comment={add_comment}
                on_resolve_comment={resolve_comment}
            />
        {:else}
            <p class="empty">Select a file from the explorer to start reading.</p>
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
    .tab-close {
        border: none;
        background: none;
        color: var(--muted);
        padding: 0 2px;
    }
    .file-header {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        flex: none;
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
    .viewed-btn.checked {
        background: #ddf4ff;
        border-color: #54aeff;
    }
    .file-path {
        font-family: var(--mono);
        font-size: 12px;
        color: var(--text);
    }
    .empty { padding: 32px; color: var(--muted); }
</style>
