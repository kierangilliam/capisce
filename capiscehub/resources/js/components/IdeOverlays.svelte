<script lang="ts" module>
    export type CommandAction = {
        id: string;
        label: string;
        hint?: string;
        /** Heading the command is listed under (e.g. "This file", "Pull request"). */
        group?: string;
        /** Extra search terms matched in the command palette without cluttering the label. */
        keywords?: string;
        run: () => void;
    };
</script>

<script lang="ts">
    import type { Snippet } from 'svelte';
    import { router } from '@inertiajs/svelte';
    import { rank_files, type FuzzyMatch } from '@/lib/fuzzy';
    import { github_shortcuts, matches_command } from '@/lib/github_shortcuts';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';


    let {
        owner,
        name,
        files = [],
        filters = [],
        can_toggle_ide = false,
        stack_navigation = false,
        on_select_file,
        on_select_tab_index,
        on_select_filter,
        on_toggle_sidebar,
        on_toggle_ide,
        on_toggle_overview,
        page_commands = [],
        overview,
    }: {
        owner?: string;
        name?: string;
        files?: string[];
        filters?: { id: string; label: string }[];
        can_toggle_ide?: boolean;
        stack_navigation?: boolean;
        on_select_file?: (path: string) => void;
        on_select_tab_index?: (index: number) => void;
        on_select_filter?: (id: string) => void;
        on_toggle_sidebar?: () => void;
        on_toggle_ide?: () => void;
        /** Given, ⌘O switches the page between its overview and its files instead of peeking the overview drawer. */
        on_toggle_overview?: () => void;
        /** The page's own actions, listed first in the ⌘K palette. */
        page_commands?: CommandAction[];
        overview?: Snippet;
    } = $props();

    let modal = $state<'none' | 'quick_open' | 'command' | 'shortcuts'>('none');
    let query = $state('');
    let selected_index = $state(0);
    let peek_pinned = $state(false);
    let peek_hover = $state(false);
    let input_el = $state<HTMLInputElement | null>(null);

    let peek_open = $derived(peek_pinned || peek_hover);

    let quick_open_matches = $derived<FuzzyMatch[]>(rank_files(files, query, 50));

    function split_match(match: FuzzyMatch): { name: { ch: string; hit: boolean }[]; folder: { ch: string; hit: boolean }[] } {
        const matched = new Set(match.positions);
        const filename_start = match.path.lastIndexOf('/') + 1;
        const name = Array.from(match.path.slice(filename_start), (ch, i) => ({
            ch,
            hit: matched.has(filename_start + i),
        }));
        const folder = Array.from(match.path.slice(0, filename_start), (ch, i) => ({
            ch,
            hit: matched.has(i),
        }));
        return { name, folder };
    }

    function open_external(url: string) {
        window.open(url, '_blank', 'noopener,noreferrer');
    }

    let commands = $derived.by((): CommandAction[] => {
        const trimmed = query.trim();
        const list: CommandAction[] = [];

        if (owner && name) {
            const pr_match = trimmed.match(/^#?(\d+)$/);
            if (pr_match?.[1]) {
                const pr_num = pr_match[1];
                list.push({
                    id: `pr-${pr_num}`,
                    label: `Jump to PR #${pr_num}`,
                    hint: `/${owner}/${name}/pull/${pr_num}`,
                    run: () => router.visit(`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pull/${pr_num}`),
                });
                list.push({
                    id: `gh-issue-${pr_num}`,
                    label: `Open #${pr_num} on GitHub`,
                    hint: 'GitHub ↗',
                    run: () => open_external(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${pr_num}`),
                });
            }
        }

        const repo_match = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
        if (repo_match?.[1] && repo_match?.[2]) {
            const target_owner = repo_match[1];
            const target_name = repo_match[2];
            list.push({
                id: `repo-${target_owner}-${target_name}`,
                label: `Open ${target_owner}/${target_name}`,
                hint: `/${target_owner}/${target_name}`,
                run: () => router.visit(`/${encodeURIComponent(target_owner)}/${encodeURIComponent(target_name)}`),
            });
        }

        const base: CommandAction[] = [
            ...(owner && name
                ? [
                      {
                          id: 'pulls',
                          label: 'Go to Pull requests',
                          hint: `/${owner}/${name}/pulls`,
                          run: () => router.visit(`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls`),
                      },
                      {
                          id: 'repo',
                          label: 'Go to Repository code',
                          hint: `/${owner}/${name}`,
                          run: () => router.visit(`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`),
                      },
                  ]
                : []),
            {
                id: 'repositories',
                label: 'Go to Repositories',
                hint: '/repositories',
                run: () => router.visit('/repositories'),
            },
            ...(on_toggle_sidebar
                ? [
                      {
                          id: 'sidebar',
                          label: 'Toggle sidebar',
                          hint: shortcut_label('mod+b'),
                          run: () => on_toggle_sidebar(),
                      },
                  ]
                : []),
            ...(on_toggle_overview
                ? [
                      {
                          id: 'overview',
                          label: 'Switch Overview / Files changed',
                          hint: shortcut_label('mod+o'),
                          run: () => on_toggle_overview(),
                      },
                  ]
                : overview
                  ? [
                        {
                            id: 'peek',
                            label: 'Peek overview',
                            hint: shortcut_label('mod+o'),
                            run: () => (peek_pinned = !peek_pinned),
                        },
                    ]
                  : []),
            ...(can_toggle_ide && on_toggle_ide
                ? [
                      {
                          id: 'ide',
                          label: 'Toggle IDE mode',
                          hint: shortcut_label('mod+i'),
                          run: () => on_toggle_ide(),
                      },
                  ]
                : []),
            ...(on_select_filter
                ? filters.map((filter, index) => ({
                      id: `filter-${filter.id}`,
                      label: `Filter files: ${filter.label}`,
                      hint: String(index + 1),
                      run: () => on_select_filter(filter.id),
                  }))
                : []),
            {
                id: 'shortcuts',
                label: 'Show keyboard shortcuts',
                hint: shortcut_label('mod+/'),
                run: () => open_modal('shortcuts'),
            },
            // After the built-in commands so "Go to Pull requests" stays first, and under their own heading.
            ...page_commands,
            ...github_shortcuts(owner, name).map((shortcut): CommandAction => ({
                id: shortcut.id,
                label: shortcut.label,
                hint: 'GitHub ↗',
                group: 'GitHub',
                keywords: shortcut.keywords,
                run: () => open_external(shortcut.url),
            })),
        ];

        const needle = trimmed.toLowerCase();
        for (const cmd of base) {
            if (matches_command(trimmed, cmd)) {
                list.push(cmd);
            }
        }
        // One box for everything: typing also finds files, so ⌘K covers quick open too.
        if (needle && on_select_file && files.length > 0) {
            for (const match of rank_files(files, trimmed, 8)) {
                list.push({
                    id: `file-${match.path}`,
                    label: match.path.slice(match.path.lastIndexOf('/') + 1),
                    hint: match.path.slice(0, match.path.lastIndexOf('/') + 1),
                    group: 'Files',
                    run: () => on_select_file(match.path),
                });
            }
        }
        return list;
    });

    export function open_command() {
        open_modal('command');
    }

    export function open_quick_open() {
        if (on_select_file && files.length > 0) open_modal('quick_open');
    }

    export function open_shortcuts() {
        open_modal('shortcuts');
    }

    function open_modal(next: 'quick_open' | 'command' | 'shortcuts') {
        modal = modal === next ? 'none' : next;
        query = '';
        selected_index = 0;
        if (modal === 'quick_open' || modal === 'command') {
            queueMicrotask(() => input_el?.focus());
        }
    }

    function close_all() {
        modal = 'none';
        peek_pinned = false;
        peek_hover = false;
    }

    function is_typing_target(target: EventTarget | null): boolean {
        if (!(target instanceof HTMLElement)) return false;
        const tag = target.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    }

    function handle_keydown(event: KeyboardEvent) {
        if (event.key === 'Escape') {
            if (modal !== 'none' || peek_open) {
                event.preventDefault();
                close_all();
            }
            return;
        }

        const mod = event.metaKey || event.ctrlKey;
        if (!mod) {
            if (
                modal === 'none' &&
                !event.altKey &&
                !event.shiftKey &&
                on_select_filter &&
                filters.length > 0 &&
                !is_typing_target(event.target) &&
                event.key >= '1' &&
                event.key <= '9'
            ) {
                const filter = filters[Number(event.key) - 1];
                if (filter) {
                    event.preventDefault();
                    on_select_filter(filter.id);
                }
            }
            return;
        }

        const key = event.key.toLowerCase();

        if (!event.shiftKey && key >= '1' && key <= '9' && on_select_tab_index) {
            event.preventDefault();
            on_select_tab_index(Number(key) - 1);
            return;
        }

        if (key === 'b' && !event.shiftKey && on_toggle_sidebar) {
            event.preventDefault();
            on_toggle_sidebar();
            return;
        }

        if (key === 'p' && event.shiftKey) {
            event.preventDefault();
            open_modal('command');
            return;
        }

        if (key === 'p' && !event.shiftKey && on_select_file && files.length > 0) {
            event.preventDefault();
            open_modal('quick_open');
            return;
        }

        if (key === 'o' && !event.shiftKey && on_toggle_overview) {
            event.preventDefault();
            on_toggle_overview();
            return;
        }

        if (key === 'o' && !event.shiftKey && overview) {
            event.preventDefault();
            peek_pinned = !peek_pinned;
            peek_hover = false;
            return;
        }

        if (key === 'k' && !event.shiftKey) {
            event.preventDefault();
            open_modal('command');
            return;
        }

        if (key === '/' && !event.shiftKey) {
            event.preventDefault();
            open_modal('shortcuts');
            return;
        }

        if (key === 'i' && !event.shiftKey && can_toggle_ide && on_toggle_ide) {
            event.preventDefault();
            on_toggle_ide();
        }
    }

    function handle_modal_keydown(event: KeyboardEvent) {
        const count = modal === 'quick_open' ? quick_open_matches.length : commands.length;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            selected_index = count > 0 ? (selected_index + 1) % count : 0;
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            selected_index = count > 0 ? (selected_index - 1 + count) % count : 0;
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (modal === 'quick_open') {
                const pick = quick_open_matches[selected_index];
                if (pick && on_select_file) {
                    on_select_file(pick.path);
                    modal = 'none';
                }
            } else if (modal === 'command') {
                const pick = commands[selected_index];
                if (pick) {
                    modal = 'none';
                    pick.run();
                }
            }
        }
    }
</script>

<svelte:window onkeydown={handle_keydown} />

{#if overview}
    <!-- Right-edge hover trigger strip for RHS Peek Overview -->
    <div
        class="peek-trigger"
        aria-hidden="true"
        onmouseenter={() => (peek_hover = true)}
    ></div>

    {#if peek_open}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <aside
            class="peek-drawer"
            onmouseenter={() => (peek_hover = true)}
            onmouseleave={() => (peek_hover = false)}
        >
            <div class="peek-header">
                <span class="peek-title">Overview</span>
                <span class="peek-hint">{shortcut_label('mod+o')}</span>
                <button type="button" class="peek-close" aria-label="Close overview" onclick={() => { peek_pinned = false; peek_hover = false; }}>
                    ×
                </button>
            </div>
            <div class="peek-body">
                {@render overview()}
            </div>
        </aside>
    {/if}
{/if}

{#if modal !== 'none'}
    <div class="backdrop" role="presentation" onclick={() => (modal = 'none')}>
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
        <div class="modal" role="dialog" aria-modal="true" tabindex="-1" onclick={(event) => event.stopPropagation()}>
            {#if modal === 'quick_open'}
                <input
                    bind:this={input_el}
                    type="search"
                    class="modal-input"
                    placeholder="Search project files…"
                    bind:value={query}
                    oninput={() => (selected_index = 0)}
                    onkeydown={handle_modal_keydown}
                />
                <ul class="modal-list">
                    {#if quick_open_matches.length === 0}
                        <li class="modal-empty">No matching files.</li>
                    {:else}
                        {#each quick_open_matches as match, index (match.path)}
                            {@const parts = split_match(match)}
                            <li>
                                <button
                                    type="button"
                                    class="modal-item"
                                    class:selected={index === selected_index}
                                    onclick={() => {
                                        on_select_file?.(match.path);
                                        modal = 'none';
                                    }}
                                >
                                    <span class="finder-path">
                                        <span class="finder-name">
                                            {#each parts.name as seg, i (i)}
                                                {#if seg.hit}<mark>{seg.ch}</mark>{:else}{seg.ch}{/if}
                                            {/each}
                                        </span>
                                        {#if parts.folder.length > 0}
                                            <span class="finder-folder">
                                                {#each parts.folder as seg, i (i)}
                                                    {#if seg.hit}<mark>{seg.ch}</mark>{:else}{seg.ch}{/if}
                                                {/each}
                                            </span>
                                        {/if}
                                    </span>
                                </button>
                            </li>
                        {/each}
                    {/if}
                </ul>
            {:else if modal === 'command'}
                <input
                    bind:this={input_el}
                    type="search"
                    class="modal-input"
                    placeholder="Go to file, #123 for a pull request, or a command…"
                    bind:value={query}
                    oninput={() => (selected_index = 0)}
                    onkeydown={handle_modal_keydown}
                />
                <ul class="modal-list">
                    {#each commands as cmd, index (cmd.id)}
                        {#if cmd.group && cmd.group !== commands[index - 1]?.group}
                            <li class="modal-group">{cmd.group}</li>
                        {/if}
                        <li>
                            <button
                                type="button"
                                class="modal-item"
                                class:selected={index === selected_index}
                                onclick={() => {
                                    modal = 'none';
                                    cmd.run();
                                }}
                            >
                                <span>{cmd.label}</span>
                                {#if cmd.hint}<span class="item-hint">{cmd.hint}</span>{/if}
                            </button>
                        </li>
                    {/each}
                </ul>
            {:else if modal === 'shortcuts'}
                <div class="shortcuts-header">
                    <strong>Keyboard shortcuts</strong>
                    <button type="button" class="peek-close" onclick={() => (modal = 'none')}>×</button>
                </div>
                <dl class="shortcuts-grid">
                    <dt><kbd>{shortcut_label('mod+1')}</kbd>–<kbd>{shortcut_label('mod+9')}</kbd></dt><dd>Switch to tab 1–9</dd>
                    <dt><kbd>{shortcut_label('mod+b')}</kbd></dt><dd>Toggle sidebar</dd>
                    <dt><kbd>{shortcut_label('mod+p')}</kbd></dt><dd>Quick open file</dd>
                    <dt><kbd>{shortcut_label('mod+k')}</kbd> / <kbd>{shortcut_label('mod+shift+p')}</kbd></dt><dd>Command bar: actions, files, <code>#123</code> for pull requests</dd>
                    {#if on_toggle_overview}
                        <dt><kbd>{shortcut_label('mod+o')}</kbd></dt><dd>Switch between Overview and Files changed</dd>
                    {:else}
                        <dt><kbd>{shortcut_label('mod+o')}</kbd></dt><dd>Peek overview drawer (or hover right edge)</dd>
                    {/if}
                    <dt><kbd>{shortcut_label('mod+/')}</kbd></dt><dd>Show keyboard shortcuts</dd>
                    {#if filters.length > 0}
                        <dt><kbd>1</kbd>–<kbd>{filters.length}</kbd></dt>
                        <dd>Filter files ({filters.map((filter) => filter.label).join(' / ')})</dd>
                    {/if}
                    {#if can_toggle_ide}
                        <dt><kbd>{shortcut_label('mod+i')}</kbd></dt><dd>Toggle IDE / All files mode</dd>
                        <dt><kbd>j</kbd> / <kbd>k</kbd></dt><dd>Next / previous changed file</dd>
                        <dt><kbd>{shortcut_label('shift+j')}</kbd> / <kbd>{shortcut_label('shift+k')}</kbd></dt><dd>Next / previous change block (continues into the next file in IDE mode)</dd>
                        <dt><kbd>v</kbd></dt><dd>Toggle the focused file viewed, or mark the focused change block's file viewed (also while Shift is still held)</dd>
                        <dt><kbd>{shortcut_label('mod+z')}</kbd></dt><dd>Undo viewed changes</dd>
                        <dt><kbd>{shortcut_label('mod+w')}</kbd> / <kbd>{shortcut_label('alt+w')}</kbd></dt><dd>Close active file tab in IDE mode (<kbd>{shortcut_label('alt+w')}</kbd> works in a normal browser tab, where the browser keeps <kbd>{shortcut_label('mod+w')}</kbd>)</dd>
                    {/if}
                    {#if can_toggle_ide}
                        <dt><kbd>{shortcut_label('mod+m')}</kbd> twice</dt><dd>Merge the pull request: the first press opens Merge and checks GitHub, the second merges (<kbd>{shortcut_label('alt+m')}</kbd> where the browser keeps <kbd>{shortcut_label('mod+m')}</kbd>)</dd>
                    {/if}
                    {#if stack_navigation}
                        <dt><kbd>[</kbd> / <kbd>]</kbd></dt><dd>Parent / child pull request in the stack (keeps IDE or All files view)</dd>
                    {/if}
                </dl>
            {/if}
        </div>
    </div>
{/if}

<style>
    .peek-trigger {
        position: fixed;
        top: var(--topbar-height);
        right: 0;
        bottom: 0;
        width: 12px;
        z-index: 35;
    }
    .peek-drawer {
        position: fixed;
        top: var(--topbar-height);
        right: 0;
        bottom: 0;
        width: min(460px, 90vw);
        z-index: 40;
        display: flex;
        flex-direction: column;
        background: var(--surface);
        border-left: 1px solid var(--border);
        box-shadow: -8px 0 28px rgba(15, 23, 42, 0.14);
    }
    .peek-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 14px;
        border-bottom: 1px solid var(--border);
        background: var(--surface-muted);
    }
    .peek-title { font-size: 13px; font-weight: 600; flex: 1; }
    .peek-hint { font: 11px var(--mono); color: var(--muted); }
    .peek-close {
        border: none;
        background: none;
        font-size: 16px;
        color: var(--muted);
        padding: 0 4px;
        cursor: pointer;
    }
    .peek-body {
        flex: 1;
        overflow: auto;
        padding: 18px 20px 32px;
    }
    .backdrop {
        position: fixed;
        inset: 0;
        z-index: 210;
        background: rgba(10, 10, 12, 0.22);
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding-top: 12vh;
    }
    .modal {
        width: min(600px, calc(100vw - 24px));
        background: #fff;
        border-radius: 14px;
        box-shadow:
            0 30px 80px rgba(15, 23, 42, 0.28),
            0 0 0 1px rgba(15, 23, 42, 0.08);
        overflow: hidden;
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
        list-style: none;
        margin: 0;
        padding: 6px;
        max-height: min(420px, 60vh);
        overflow: auto;
    }
    .modal-group {
        padding: 10px 10px 4px;
        color: var(--muted);
        font-size: 10.5px;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
    }
    .modal-empty {
        padding: 14px;
        color: var(--muted);
        font-size: 13px;
    }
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
        text-align: left;
        font-size: 13.5px;
        color: var(--text);
    }
    .modal-item:hover,
    .modal-item.selected {
        background: var(--f-panel);
        color: var(--text);
    }
    @media (max-width: 720px) {
        .backdrop {
            padding-top: calc(env(safe-area-inset-top, 0px) + 10px);
        }
        .modal-item {
            min-height: 46px;
            font-size: 15px;
        }
    }
    .finder-path {
        display: flex;
        align-items: baseline;
        gap: 8px;
        min-width: 0;
        overflow: hidden;
        font-family: var(--mono);
        font-size: 12.5px;
    }
    .finder-name {
        font-weight: 600;
        color: var(--text);
        white-space: nowrap;
    }
    .finder-folder {
        color: var(--muted);
        font-size: 11.5px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .finder-path mark {
        background: #fff8c5;
        color: inherit;
        border-radius: 2px;
    }
    .item-hint {
        font: 11.5px var(--mono);
        color: var(--muted);
        white-space: nowrap;
    }
    .shortcuts-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-bottom: 1px solid var(--border);
        font-size: 14px;
    }
    .shortcuts-grid {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 10px 18px;
        margin: 0;
        padding: 16px;
        font-size: 13px;
    }
    .shortcuts-grid dt {
        font-family: var(--mono);
        white-space: nowrap;
    }
    .shortcuts-grid dd {
        margin: 0;
        color: var(--muted);
    }
    kbd {
        display: inline-block;
        padding: 2px 6px;
        border: 1px solid var(--border);
        border-bottom-width: 2px;
        border-radius: 4px;
        background: var(--surface-muted);
        font: 600 11.5px/1.2 var(--mono);
        color: var(--text);
    }
</style>
