<script lang="ts">
    import { ancestor_dir_paths, build_file_tree, flatten_tree } from '@/lib/file_tree';
    import type { FileComprehension } from '@/lib/types';

    let {
        files,
        active,
        can_track = true,
        force_expand = false,
        collapse_token = 0,
        on_select,
        on_toggle_read,
    }: {
        files: FileComprehension[];
        active: string | undefined;
        can_track?: boolean;
        force_expand?: boolean;
        collapse_token?: number;
        on_select: (path: string) => void;
        on_toggle_read: (file: FileComprehension) => void;
    } = $props();

    let expanded = $state<Record<string, boolean>>({});
    let last_collapse_token = $state(0);

    let tree = $derived(build_file_tree(files));
    let expanded_set = $derived(
        new Set(
            Object.entries(expanded)
                .filter(([, is_open]) => is_open)
                .map(([path]) => path),
        ),
    );
    let rows = $derived(flatten_tree(tree, expanded_set, force_expand));

    $effect(() => {
        if (collapse_token !== last_collapse_token) {
            expanded = {};
            last_collapse_token = collapse_token;
        }
    });

    $effect(() => {
        if (!active) return;
        const ancestors = ancestor_dir_paths(tree, active);
        if (ancestors.length === 0) return;
        let changed = false;
        const next = { ...expanded };
        for (const dir_path of ancestors) {
            if (!next[dir_path]) {
                next[dir_path] = true;
                changed = true;
            }
        }
        if (changed) expanded = next;
    });

    function toggle_dir(path: string) {
        expanded = { ...expanded, [path]: !expanded[path] };
    }
</script>

<ul class="file-list" role="tree">
    {#each rows as row (row.kind + ':' + row.path)}
        {#if row.kind === 'dir'}
            <li role="treeitem" aria-expanded={row.expanded} aria-selected="false">
                <div class="row-wrap dir" style:--depth={row.depth}>
                    <button
                        type="button"
                        class="row-btn"
                        title={row.path}
                        onclick={() => toggle_dir(row.path)}
                    >
                        <svg class="chevron" class:open={row.expanded} viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z" />
                        </svg>
                        <svg class="icon folder-icon" viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2C6.07 1.26 5.55 1 5 1H1.75Z" />
                        </svg>
                        <span class="name">{row.name}</span>
                    </button>
                </div>
            </li>
        {:else}
            <li role="treeitem" aria-selected={active === row.path}>
                <div
                    class="row-wrap"
                    class:active={active === row.path}
                    class:viewed={can_track && row.file.read}
                    style:--depth={row.depth}
                >
                    <button
                        type="button"
                        class="row-btn"
                        title={row.path}
                        onclick={() => on_select(row.path)}
                    >
                        <span class="chevron-spacer"></span>
                        <svg class="icon file-icon" viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z" />
                        </svg>
                        <span class="name">{row.name}</span>
                        {#if can_track && row.file.changed_since_read}
                            <span class="changed-tag" title="Changed since last read">M</span>
                        {/if}
                    </button>
                    {#if can_track}
                        <input
                            type="checkbox"
                            class="row-check"
                            class:marked={row.file.read}
                            checked={row.file.read}
                            disabled={row.file.auto_viewed}
                            title={row.file.auto_viewed ? 'Marked viewed by .capisce/config.toml' : 'Mark file as read'}
                            onchange={() => on_toggle_read(row.file)}
                        />
                    {/if}
                </div>
            </li>
        {/if}
    {/each}
</ul>

<style>
    .file-list {
        list-style: none;
        margin: 0;
        padding: 4px 6px 20px;
    }
    .row-wrap {
        position: relative;
        display: flex;
        align-items: center;
        border-radius: 5px;
    }
    .row-wrap:hover {
        background: var(--hover);
    }
    .row-wrap.active {
        background: #ddf4ff;
        box-shadow: inset 2px 0 0 var(--accent);
    }
    .row-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 26px;
        padding-left: calc(8px + var(--depth, 0) * 14px);
        padding-right: 26px;
        border: none;
        background: none;
        text-align: left;
        font-size: 12.5px;
        color: var(--text);
        cursor: pointer;
    }
    .row-wrap.dir .row-btn {
        padding-right: 8px;
        font-weight: 500;
    }
    .row-wrap.viewed .row-btn {
        color: var(--muted);
        opacity: 0.72;
    }
    .chevron {
        flex: none;
        width: 12px;
        height: 12px;
        fill: var(--muted);
        transition: transform 0.1s ease;
    }
    .chevron.open {
        transform: rotate(90deg);
    }
    .chevron-spacer {
        flex: none;
        width: 12px;
    }
    .icon {
        flex: none;
        width: 14px;
        height: 14px;
    }
    .folder-icon {
        fill: #54aeff;
    }
    .file-icon {
        fill: var(--muted);
    }
    .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--sans);
        font-size: 12.5px;
    }
    .changed-tag {
        flex: none;
        font: 700 10px/1 var(--mono);
        color: var(--attention);
    }
    .row-check {
        position: absolute;
        right: 6px;
        margin: 0;
        opacity: 0;
        cursor: pointer;
    }
    .row-wrap:hover .row-check,
    .row-check.marked {
        opacity: 1;
    }
    .row-wrap:hover .changed-tag {
        opacity: 0;
    }
</style>
