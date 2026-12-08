<script lang="ts">
    import { collect_dir_files, type TreeNode } from '@/lib/file_tree';
    import FileTreeNode from './FileTreeNode.svelte';

    let {
        node,
        depth,
        active,
        expanded,
        force_expand,
        can_track,
        on_toggle_dir,
        on_select,
        on_pin,
        on_prefetch,
        on_toggle_viewed,
        on_toggle_folder_viewed,
        on_toggle_flag,
    }: {
        node: TreeNode;
        depth: number;
        active: string | undefined;
        expanded: Record<string, boolean>;
        force_expand: boolean;
        can_track: boolean;
        on_toggle_dir: (path: string) => void;
        on_select: (path: string) => void;
        on_pin?: (path: string) => void;
        on_prefetch?: (path: string) => void;
        on_toggle_viewed: (path: string) => void;
        on_toggle_folder_viewed: (paths: string[], mark_viewed: boolean) => void;
        on_toggle_flag: (path: string) => void;
    } = $props();

    let hover_timer: ReturnType<typeof setTimeout> | null = null;

    function schedule_prefetch(path: string) {
        if (!on_prefetch) return;
        cancel_prefetch();
        hover_timer = setTimeout(() => {
            hover_timer = null;
            on_prefetch(path);
        }, 75);
    }

    function cancel_prefetch() {
        if (hover_timer !== null) {
            clearTimeout(hover_timer);
            hover_timer = null;
        }
    }

    let is_expanded = $derived(
        node.kind === 'dir' ? force_expand || Boolean(expanded[node.path]) : false,
    );

    let dir_files = $derived(node.kind === 'dir' ? collect_dir_files(node) : []);
    let dir_viewed_count = $derived(dir_files.filter((item) => item.viewed).length);
    let dir_all_viewed = $derived(dir_files.length > 0 && dir_viewed_count === dir_files.length);
    let dir_some_viewed = $derived(dir_viewed_count > 0 && dir_viewed_count < dir_files.length);

    function status_letter(status: string): string {
        if (status === 'added') return 'A';
        if (status === 'removed') return 'D';
        if (status === 'renamed') return 'R';
        return 'M';
    }
</script>

{#if node.kind === 'dir'}
    <li class="dir-group" role="treeitem" aria-expanded={is_expanded} aria-selected="false">
        <div
            class="row-wrap dir sticky-dir"
            class:viewed={can_track && dir_all_viewed}
            style:--depth={depth}
        >
            <button
                type="button"
                class="row-btn"
                title={node.path}
                onclick={() => on_toggle_dir(node.path)}
            >
                <svg class="chevron" class:open={is_expanded} viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z" />
                </svg>
                <svg class="icon folder-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2C6.07 1.26 5.55 1 5 1H1.75Z" />
                </svg>
                <span class="name">{node.name}</span>
            </button>
            {#if can_track}
                <input
                    type="checkbox"
                    class="row-check"
                    class:marked={dir_all_viewed || dir_some_viewed}
                    checked={dir_all_viewed}
                    indeterminate={dir_some_viewed}
                    title={dir_all_viewed ? 'Unmark folder as viewed' : 'Mark folder as viewed'}
                    onchange={() =>
                        on_toggle_folder_viewed(
                            dir_files.filter((file) => !file.auto_viewed).map((file) => file.path),
                            !dir_all_viewed,
                        )}
                />
            {/if}
        </div>
        {#if is_expanded}
            <ul class="children" role="group" style:--guide-depth={depth}>
                {#each node.children as child (child.kind + ':' + child.path)}
                    <FileTreeNode
                        node={child}
                        depth={depth + 1}
                        {active}
                        {expanded}
                        {force_expand}
                        {can_track}
                        {on_toggle_dir}
                        {on_select}
                        {on_pin}
                        {on_prefetch}
                        {on_toggle_viewed}
                        {on_toggle_folder_viewed}
                        {on_toggle_flag}
                    />
                {/each}
            </ul>
        {/if}
    </li>
{:else}
    <li role="treeitem" aria-selected={active === node.path}>
        <div
            class="row-wrap file-row"
            class:active={active === node.path}
            class:viewed={can_track && node.item.viewed}
            data-tree-path={node.path}
            style:--depth={depth}
        >
            <button
                type="button"
                class="row-btn"
                title={node.path}
                onclick={() => on_select(node.path)}
                ondblclick={() => on_pin?.(node.path)}
                onmouseenter={() => schedule_prefetch(node.path)}
                onmouseleave={cancel_prefetch}
            >
                <span class="chevron-spacer"></span>
                {#if node.item.status}
                    <span class="status-pill {node.item.status}">{status_letter(node.item.status)}</span>
                {:else}
                    <svg class="icon file-icon" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z" />
                    </svg>
                {/if}
                <span class="name">{node.name}</span>
                {#if can_track && node.item.changed}
                    <span class="changed-dot" title="Changed since last viewed"></span>
                {/if}
                {#if can_track && !node.item.viewed}
                    <span class="unviewed-dot" title="Not viewed"></span>
                {/if}
                {#if node.item.additions !== undefined || node.item.deletions !== undefined}
                    <span class="mini-stat">
                        {#if (node.item.additions ?? 0) > 0}<span class="stat-add">+{node.item.additions}</span>{/if}
                        {#if (node.item.deletions ?? 0) > 0}<span class="stat-del">−{node.item.deletions}</span>{/if}
                    </span>
                {/if}
            </button>
            <button
                type="button"
                class="flag-btn"
                class:flagged={Boolean(node.item.flagged)}
                title={node.item.flagged ? 'Unflag file' : 'Flag file'}
                onclick={(event) => {
                    event.stopPropagation();
                    on_toggle_flag(node.path);
                }}
            >
                ⚑
            </button>
            {#if can_track}
                <input
                    type="checkbox"
                    class="row-check"
                    class:marked={node.item.viewed}
                    checked={node.item.viewed}
                    disabled={Boolean(node.item.auto_viewed)}
                    title={node.item.auto_viewed ? 'Viewed by default (repository settings)' : 'Mark file as viewed'}
                    onchange={() => on_toggle_viewed(node.path)}
                />
            {/if}
        </div>
    </li>
{/if}

<style>
    .dir-group {
        position: relative;
    }
    .children {
        list-style: none;
        margin: 0;
        padding: 0;
        position: relative;
    }
    .children::before {
        content: '';
        position: absolute;
        top: 0;
        bottom: 0;
        left: calc(13px + var(--guide-depth, 0) * 14px);
        width: 1px;
        background: var(--border-muted);
        pointer-events: none;
    }
    .row-wrap {
        position: relative;
        display: flex;
        align-items: center;
        height: 26px;
    }
    .sticky-dir {
        position: sticky;
        top: calc(var(--depth, 0) * 26px);
        z-index: calc(25 - var(--depth, 0));
        background: var(--surface-muted);
    }
    .row-wrap:hover {
        background: var(--hover);
    }
    .sticky-dir:hover {
        background: #eaeef2;
    }
    .row-wrap.active {
        background: #dbeafe;
        box-shadow: inset 0 1px 0 #93c5fd, inset 0 -1px 0 #93c5fd;
    }
    .row-wrap.active .name {
        color: #1e3a8a;
        font-weight: 600;
    }
    .row-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 26px;
        padding-left: calc(8px + var(--depth, 0) * 14px);
        padding-right: 42px;
        border: none;
        background: none;
        text-align: left;
        font-size: 12.5px;
        color: var(--text);
        cursor: pointer;
    }
    .row-wrap.dir .row-btn {
        padding-right: 26px;
        font-weight: 500;
    }
    .row-wrap.viewed .row-btn {
        color: var(--muted);
        opacity: 0.7;
    }
    .chevron {
        flex: none;
        width: 11px;
        height: 11px;
        fill: var(--muted);
        transition: transform 0.1s ease;
    }
    .chevron.open {
        transform: rotate(90deg);
    }
    .chevron-spacer {
        flex: none;
        width: 11px;
    }
    .icon {
        flex: none;
        width: 14px;
        height: 14px;
    }
    .folder-icon {
        fill: #6e7781;
    }
    .file-icon {
        fill: var(--muted);
    }
    .status-pill {
        flex: none;
        width: 16px;
        height: 15px;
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
    .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--sans);
        font-size: 12.5px;
    }
    .mini-stat {
        flex: none;
        display: inline-flex;
        gap: 3px;
        font: 11px var(--mono);
    }
    .stat-add { color: #1a7f37; font-weight: 600; }
    .stat-del { color: var(--danger); font-weight: 600; }
    .changed-tag {
        flex: none;
        font: 700 10px/1 var(--mono);
        color: var(--attention);
    }
    .flag-btn {
        position: absolute;
        right: 24px;
        border: none;
        background: none;
        padding: 0 2px;
        font-size: 12px;
        color: var(--muted);
        opacity: 0;
        cursor: pointer;
    }
    .flag-btn.flagged {
        color: #d97706;
        opacity: 1;
    }
    .row-wrap:hover .flag-btn {
        opacity: 1;
    }
    .row-check {
        position: absolute;
        right: 7px;
        margin: 0;
        opacity: 0;
        cursor: pointer;
    }
    .row-wrap:hover .row-check,
    .row-check.marked {
        opacity: 1;
    }
    .changed-dot {
        flex: none;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #d97706;
    }
    .unviewed-dot {
        flex: none;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #0969da;
    }
    .row-wrap:hover .mini-stat,
    .row-wrap:hover .unviewed-dot {
        opacity: 0;
    }
</style>
