<script lang="ts">
    import { tick } from 'svelte';
    import {
        preview_segments,
        search_url,
        visible_hits,
        type SearchHit,
        type SearchResults,
    } from '@/lib/code_search';

    const DEBOUNCE_MS = 250;

    let {
        owner,
        name,
        git_ref,
        ref_label,
        on_open,
    }: {
        owner: string;
        name: string;
        git_ref: string;
        ref_label: string;
        on_open: (hit: SearchHit) => void;
    } = $props();

    let open = $state(false);
    let query = $state('');
    let case_sensitive = $state(false);
    let regex = $state(false);
    let show_globs = $state(false);
    let include = $state('');
    let exclude = $state('');
    let results = $state<SearchResults | null>(null);
    let error = $state<string | null>(null);
    let loading = $state(false);
    let collapsed = $state(new Set<string>());
    let selected = $state<SearchHit | null>(null);
    let input_el = $state<HTMLInputElement | null>(null);
    let list_el = $state<HTMLDivElement | null>(null);

    let hits = $derived(visible_hits(results, collapsed));
    let file_count = $derived(results?.files.length ?? 0);

    $effect(() => {
        if (!open) return;
        const params = { query, case_sensitive, regex, include, exclude };
        if (!params.query) {
            results = null;
            error = null;
            loading = false;
            return;
        }
        const url = search_url(owner, name, git_ref, params);
        const controller = new AbortController();
        const timer = setTimeout(() => void run_search(url, controller.signal), DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    });

    async function run_search(url: string, signal: AbortSignal) {
        loading = true;
        try {
            const response = await fetch(url, { headers: { accept: 'application/json' }, signal });
            const body = (await response.json().catch(() => null)) as
                | { results?: SearchResults; error?: string }
                | null;
            if (!response.ok || !body?.results) {
                error = body?.error ?? `Search failed (${response.status}).`;
                results = null;
            } else {
                error = null;
                results = body.results;
                collapsed = new Set();
                selected = visible_hits(body.results, collapsed)[0] ?? null;
            }
        } catch (caught) {
            if (signal.aborted) return;
            error = caught instanceof Error ? caught.message : String(caught);
            results = null;
        } finally {
            if (!signal.aborted) loading = false;
        }
    }

    function selection_text(): string {
        const text = typeof window === 'undefined' ? '' : (window.getSelection()?.toString() ?? '');
        return text.includes('\n') ? '' : text.trim();
    }

    async function show() {
        const picked = selection_text();
        if (picked) query = picked;
        open = true;
        await tick();
        input_el?.focus();
        input_el?.select();
    }

    function is_selected(path: string, line: number): boolean {
        return selected?.path === path && selected.line === line;
    }

    async function move_selection(direction: 1 | -1) {
        if (hits.length === 0) return;
        const index = selected ? hits.findIndex((hit) => is_selected(hit.path, hit.line)) : -1;
        const next = index < 0 ? 0 : (index + direction + hits.length) % hits.length;
        selected = hits[next] ?? null;
        await tick();
        list_el?.querySelector('.hit.selected')?.scrollIntoView({ block: 'nearest' });
    }

    function open_hit(hit: SearchHit) {
        selected = hit;
        on_open(hit);
    }

    function toggle_file(path: string) {
        const next = new Set(collapsed);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        collapsed = next;
    }

    function handle_window_keydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            void show();
            return;
        }
        if (open && event.key === 'Escape') {
            event.preventDefault();
            open = false;
        }
    }

    function handle_input_keydown(event: KeyboardEvent) {
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            void move_selection(1);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            void move_selection(-1);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (selected) open_hit(selected);
        } else if (event.altKey && event.code === 'KeyC') {
            event.preventDefault();
            case_sensitive = !case_sensitive;
        } else if (event.altKey && event.code === 'KeyR') {
            event.preventDefault();
            regex = !regex;
        }
    }
</script>

<svelte:window onkeydown={handle_window_keydown} />

{#if open}
    <aside class="search-panel" aria-label="Search repository">
        <div class="search-header">
            <span class="search-title">Search</span>
            <code class="search-ref" title={git_ref}>{ref_label}</code>
            <span class="spacer"></span>
            <button type="button" class="close" aria-label="Close search" onclick={() => (open = false)}>×</button>
        </div>
        <div class="search-controls">
            <div class="query-row">
                <input
                    bind:this={input_el}
                    bind:value={query}
                    type="text"
                    class="query-input"
                    placeholder="Search in {ref_label}"
                    spellcheck="false"
                    autocomplete="off"
                    onkeydown={handle_input_keydown}
                />
                <button
                    type="button"
                    class="toggle"
                    class:active={case_sensitive}
                    title="Match case (⌥C)"
                    aria-pressed={case_sensitive}
                    onclick={() => (case_sensitive = !case_sensitive)}
                >
                    Aa
                </button>
                <button
                    type="button"
                    class="toggle"
                    class:active={regex}
                    title="Use regular expression (⌥R)"
                    aria-pressed={regex}
                    onclick={() => (regex = !regex)}
                >
                    .*
                </button>
                <button
                    type="button"
                    class="toggle"
                    class:active={show_globs || Boolean(include || exclude)}
                    title="Files to include / exclude"
                    aria-pressed={show_globs}
                    onclick={() => (show_globs = !show_globs)}
                >
                    …
                </button>
            </div>
            {#if show_globs}
                <input
                    bind:value={include}
                    type="text"
                    class="glob-input"
                    placeholder="Files to include (e.g. src, *.rs)"
                    spellcheck="false"
                    onkeydown={handle_input_keydown}
                />
                <input
                    bind:value={exclude}
                    type="text"
                    class="glob-input"
                    placeholder="Files to exclude (e.g. tests, *.lock)"
                    spellcheck="false"
                    onkeydown={handle_input_keydown}
                />
            {/if}
        </div>
        <div class="search-status">
            {#if error}
                <span class="status-error">{error}</span>
            {:else if loading && !results}
                Searching… the first search of a commit downloads its files.
            {:else if results}
                {results.match_count}
                {results.match_count === 1 ? 'result' : 'results'} in {file_count}
                {file_count === 1 ? 'file' : 'files'}{#if results.truncated}&nbsp;· showing the first matches only{/if}
                {#if loading}&nbsp;· updating…{/if}
            {:else if !query}
                Type to search every file in this commit.
            {/if}
        </div>
        <div class="search-results" bind:this={list_el}>
            {#if results}
                {#each results.files as file (file.path)}
                    {@const slash = file.path.lastIndexOf('/')}
                    {@const is_collapsed = collapsed.has(file.path)}
                    <button type="button" class="file-row" onclick={() => toggle_file(file.path)}>
                        <span class="chevron" class:collapsed={is_collapsed}>▾</span>
                        <span class="file-name">{file.path.slice(slash + 1)}</span>
                        {#if slash >= 0}<span class="file-dir">{file.path.slice(0, slash)}</span>{/if}
                        <span class="file-count">{file.matches.length}</span>
                    </button>
                    {#if !is_collapsed}
                        {#each file.matches as match (match.line)}
                            <button
                                type="button"
                                class="hit"
                                class:selected={is_selected(file.path, match.line)}
                                onclick={() => open_hit({ path: file.path, line: match.line })}
                            >
                                <span class="hit-line">{match.line}</span>
                                <span class="hit-preview">
                                    {#each preview_segments(match.preview, match.ranges) as segment, i (i)}
                                        {#if segment.hit}<mark>{segment.text}</mark>{:else}{segment.text}{/if}
                                    {/each}
                                </span>
                            </button>
                        {/each}
                    {/if}
                {/each}
            {/if}
        </div>
    </aside>
{/if}

<style>
    .search-panel {
        position: fixed;
        top: var(--topbar-height);
        left: 0;
        bottom: 0;
        width: min(440px, 100vw);
        z-index: 45;
        display: flex;
        flex-direction: column;
        background: var(--surface-muted);
        border-right: 1px solid var(--border);
        box-shadow: 8px 0 28px rgba(15, 23, 42, 0.12);
    }
    .search-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border-muted);
    }
    .search-title {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--muted);
    }
    .search-ref {
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 0 6px;
        border-radius: 2em;
        background: #ddf4ff;
        color: var(--accent);
        font-size: 11px;
    }
    .spacer { flex: 1; }
    .close {
        border: none;
        background: none;
        font-size: 16px;
        color: var(--muted);
        cursor: pointer;
    }
    .search-controls {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px;
    }
    .query-row {
        display: flex;
        gap: 4px;
    }
    .query-input,
    .glob-input {
        flex: 1;
        min-width: 0;
        height: 28px;
        padding: 0 9px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font: 12.5px var(--mono);
    }
    .query-input:focus,
    .glob-input:focus {
        outline: 2px solid #93c5fd;
        outline-offset: -1px;
    }
    .toggle {
        flex: none;
        width: 28px;
        height: 28px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--muted);
        font: 600 11.5px var(--mono);
        cursor: pointer;
    }
    .toggle.active {
        background: #dbeafe;
        border-color: #93c5fd;
        color: #1e3a8a;
    }
    .search-status {
        padding: 0 10px 6px;
        font-size: 11.5px;
        color: var(--muted);
        min-height: 18px;
    }
    .status-error { color: var(--danger); }
    .search-results {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding-bottom: 16px;
    }
    .file-row,
    .hit {
        display: flex;
        align-items: baseline;
        gap: 6px;
        width: 100%;
        border: none;
        background: none;
        text-align: left;
        cursor: pointer;
        color: var(--text);
    }
    .file-row {
        padding: 4px 10px;
        font-size: 12.5px;
    }
    .file-row:hover,
    .hit:hover { background: var(--hover); }
    .chevron {
        display: inline-block;
        width: 10px;
        font-size: 10px;
        color: var(--muted);
        transition: transform 0.1s;
    }
    .chevron.collapsed { transform: rotate(-90deg); }
    .file-name { font-weight: 600; white-space: nowrap; }
    .file-dir {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 11.5px;
        color: var(--muted);
    }
    .file-count {
        margin-left: auto;
        padding: 0 6px;
        border-radius: 2em;
        background: var(--border-muted);
        font-size: 10.5px;
        color: var(--muted);
    }
    .hit {
        padding: 2px 10px 2px 26px;
        font: 12px/1.6 var(--mono);
    }
    .hit.selected {
        background: #dbeafe;
        color: #1e3a8a;
    }
    .hit-line {
        flex: none;
        min-width: 3ch;
        text-align: right;
        color: var(--muted);
        font-size: 11px;
    }
    .hit-preview {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: pre;
    }
    .hit-preview mark {
        background: #fff8c5;
        color: inherit;
        border-radius: 2px;
        box-shadow: 0 0 0 1px #d4a72c66;
    }
</style>
