<script lang="ts">
    import { page, router } from '@inertiajs/svelte';
    import Spinner from '@/components/focus/Spinner.svelte';
    import { filter_repositories, parse_repository_slug, step_selection } from '@/lib/repository_picker';
    import { is_typing_target } from '@/lib/shortcuts';
    import type { GitHubUserRepository } from '@/lib/types';

    type Pick = { owner: string; name: string; default_branch?: string };
    type Item = Pick & { key: string; full_name: string; description: string | null; private: boolean; manual: boolean };

    let {
        listing,
        pinned,
        pinning = null,
        on_pick,
        on_close,
    }: {
        /** The deferred `github_listing` prop: undefined while it loads. */
        listing: { repositories: GitHubUserRepository[]; error: string | null; connected: boolean } | undefined;
        /** Lower-cased `owner/name` of every pinned repository. */
        pinned: Set<string>;
        /** The `owner/name` being pinned right now. */
        pinning?: string | null;
        on_pick: (repo: Pick) => void;
        on_close: () => void;
    } = $props();

    let query = $state('');
    let selected = $state(0);
    let input_el = $state<HTMLInputElement | null>(null);
    let list_el = $state<HTMLUListElement | null>(null);
    let retrying = $state(false);

    let failed = $derived((page.rescuedProps ?? []).includes('github_listing'));
    let loading = $derived(listing === undefined && !failed);
    let repositories = $derived(listing?.repositories ?? []);
    let matches = $derived(filter_repositories(repositories, query));
    let manual = $derived.by(() => {
        const slug = parse_repository_slug(query);
        if (!slug) return null;
        const key = `${slug.owner}/${slug.name}`.toLowerCase();
        return repositories.some((repo) => repo.full_name.toLowerCase() === key) ? null : slug;
    });
    let items = $derived<Item[]>([
        ...(manual
            ? [{ ...manual, key: `manual:${manual.owner}/${manual.name}`, full_name: `${manual.owner}/${manual.name}`, description: null, private: false, manual: true }]
            : []),
        ...matches.map((repo) => ({ ...repo, key: repo.full_name, manual: false })),
    ]);

    $effect(() => {
        input_el?.focus();
    });

    $effect(() => {
        if (selected >= items.length) selected = Math.max(0, items.length - 1);
    });

    $effect(() => {
        list_el?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
    });

    function pick(item: Item | undefined) {
        if (!item || pinning) return;
        on_pick({ owner: item.owner, name: item.name, default_branch: item.manual ? undefined : item.default_branch });
    }

    function retry() {
        retrying = true;
        router.reload({ only: ['github_listing'], onFinish: () => (retrying = false) });
    }

    // Arrows and Ctrl+N/P or Ctrl+J/K move from the search field; plain j/k work once focus is on the list.
    function onkeydown(event: KeyboardEvent) {
        const typing = is_typing_target(event.target);
        const ctrl = event.ctrlKey && !event.metaKey && !event.altKey;
        const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
        const key = event.key.toLowerCase();
        let delta = 0;
        if (event.key === 'ArrowDown' || (ctrl && (key === 'n' || key === 'j')) || (plain && !typing && key === 'j')) delta = 1;
        if (event.key === 'ArrowUp' || (ctrl && (key === 'p' || key === 'k')) || (plain && !typing && key === 'k')) delta = -1;
        if (delta !== 0) {
            event.preventDefault();
            event.stopPropagation();
            selected = step_selection(selected, delta, items.length);
            if (!typing) list_el?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.focus();
            return;
        }
        if (event.key === 'Enter' && (typing || plain)) {
            event.preventDefault();
            event.stopPropagation();
            pick(items[selected]);
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            on_close();
        }
    }
</script>

<div class="backdrop" role="presentation" onclick={on_close}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_interactive_supports_focus -->
    <div
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Pin a repository"
        tabindex="-1"
        onclick={(event) => event.stopPropagation()}
        {onkeydown}
    >
        <input
            bind:this={input_el}
            type="search"
            class="modal-input"
            placeholder="Search your GitHub repositories or paste owner/repo…"
            aria-label="Search your GitHub repositories"
            aria-controls="repository-picker-list"
            aria-activedescendant={items[selected] ? `repository-picker-${selected}` : undefined}
            autocomplete="off"
            spellcheck="false"
            bind:value={query}
            oninput={() => (selected = 0)}
        />
        <ul class="modal-list" id="repository-picker-list" role="listbox" bind:this={list_el}>
            {#each items as item, index (item.key)}
                {@const is_pinned = pinned.has(item.full_name.toLowerCase())}
                <li role="presentation">
                    <button
                        type="button"
                        id="repository-picker-{index}"
                        role="option"
                        aria-selected={index === selected}
                        data-index={index}
                        class="modal-item"
                        class:selected={index === selected}
                        disabled={Boolean(pinning)}
                        onmousemove={() => (selected = index)}
                        onclick={() => pick(item)}
                    >
                        <span class="item-main">
                            <span class="item-top">
                                {#if item.manual}<span class="item-muted">Pin</span>{/if}
                                <strong>{item.full_name}</strong>
                                {#if item.private}<span class="pill">Private</span>{/if}
                                {#if is_pinned}<span class="pill pinned">Pinned</span>{/if}
                            </span>
                            {#if item.description}<span class="item-desc">{item.description}</span>{/if}
                        </span>
                        {#if pinning === item.full_name}
                            <span class="item-hint"><Spinner size={14} /> Pinning…</span>
                        {:else if index === selected}
                            <span class="item-hint">{is_pinned ? 'Already pinned' : 'Pin ↵'}</span>
                        {/if}
                    </button>
                </li>
            {/each}
            {#if loading}
                <li class="modal-empty" role="status"><Spinner size={14} /> Loading your GitHub repositories…</li>
            {:else if failed}
                <li class="modal-empty error">
                    Could not load repositories from GitHub.
                    <button type="button" class="link-btn" disabled={retrying} onclick={retry}>
                        {retrying ? 'Retrying…' : 'Retry'}
                    </button>
                </li>
            {:else if listing?.error}
                <li class="modal-empty error">Could not load repositories from GitHub: {listing.error}</li>
            {:else if items.length === 0}
                <li class="modal-empty">
                    {#if repositories.length === 0}
                        No GitHub repositories found for this account. Paste <code>owner/repo</code> to pin one anyway.
                    {:else}
                        No repositories match “{query.trim()}”. Paste <code>owner/repo</code> to pin one that isn’t listed.
                    {/if}
                </li>
            {/if}
        </ul>
        <div class="modal-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
            <span><kbd>↵</kbd> pin</span>
            <span><kbd>Esc</kbd> close</span>
        </div>
    </div>
</div>

<style>
    .backdrop {
        position: fixed;
        inset: 0;
        z-index: 210;
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding-top: 12vh;
        background: rgba(10, 10, 12, 0.22);
    }
    .modal {
        width: min(600px, calc(100vw - 24px));
        overflow: hidden;
        border-radius: 14px;
        background: #fff;
        box-shadow:
            0 30px 80px rgba(15, 23, 42, 0.28),
            0 0 0 1px rgba(15, 23, 42, 0.08);
    }
    .modal-input {
        width: 100%;
        height: 52px;
        padding: 0 18px;
        border: none;
        border-bottom: 1px solid var(--f-line-soft);
        background: #fff;
        font-size: 16px;
        outline: none;
    }
    .modal-list {
        max-height: min(420px, 60vh);
        margin: 0;
        padding: 6px;
        overflow: auto;
        list-style: none;
    }
    .modal-empty {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        padding: 14px;
        color: var(--muted);
        font-size: 13px;
    }
    .modal-empty.error { color: var(--danger); }
    .modal-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        width: 100%;
        min-height: 38px;
        padding: 8px 10px;
        border: none;
        border-radius: 9px;
        background: none;
        color: var(--text);
        font-size: 13.5px;
        text-align: left;
    }
    .modal-item.selected { background: var(--f-panel); }
    .modal-item:focus-visible { outline: 2px solid var(--f-ink); outline-offset: -2px; }
    .item-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .item-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .item-muted { color: var(--muted); }
    .item-desc {
        overflow: hidden;
        color: var(--muted);
        font-size: 12.5px;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .item-hint {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: none;
        color: var(--muted);
        font: 11.5px var(--mono);
        white-space: nowrap;
    }
    .pill {
        padding: 1px 7px;
        border-radius: 2em;
        background: var(--f-panel);
        color: var(--muted);
        font-size: 11px;
        font-weight: 600;
    }
    .pill.pinned { background: #dafbe1; color: #1a7f37; }
    .link-btn {
        padding: 0;
        border: 0;
        background: none;
        color: inherit;
        font-size: 13px;
        text-decoration: underline;
    }
    .modal-foot {
        display: flex;
        gap: 14px;
        padding: 8px 14px;
        border-top: 1px solid var(--f-line-soft);
        color: var(--muted);
        font-size: 11.5px;
    }
    kbd {
        display: inline-block;
        min-width: 16px;
        margin-right: 2px;
        padding: 0 4px;
        border: 1px solid var(--border);
        border-radius: 4px;
        background: var(--surface-muted);
        font: 600 10.5px/1.5 var(--mono);
        text-align: center;
    }
    @media (max-width: 720px) {
        .backdrop { padding-top: calc(env(safe-area-inset-top, 0px) + 10px); }
        .modal-item { min-height: 46px; font-size: 15px; }
        .modal-foot { display: none; }
    }
</style>
