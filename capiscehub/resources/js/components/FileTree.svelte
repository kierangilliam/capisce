<script lang="ts">
    import type { FileComprehension } from '@/lib/types';

    let {
        files,
        active,
        can_track = true,
        on_select,
        on_toggle_read,
    }: {
        files: FileComprehension[];
        active: string | undefined;
        can_track?: boolean;
        on_select: (path: string) => void;
        on_toggle_read: (file: FileComprehension) => void;
    } = $props();
</script>

<ul class="file-list" role="tree">
    {#each files as file (file.path)}
        <li role="treeitem" aria-selected={active === file.path}>
            <div class="row-wrap" class:active={active === file.path} class:viewed={file.read}>
                <button type="button" class="row-btn" title={file.path} onclick={() => on_select(file.path)}>
                    <span class="name">{file.path}</span>
                    {#if can_track}
                        {#if file.changed_since_read}
                            <span class="dot changed" title="Changed since last read"></span>
                        {:else if !file.read}
                            <span class="dot unread" title="Not read yet"></span>
                        {/if}
                    {/if}
                </button>
                {#if can_track}
                    <input
                        type="checkbox"
                        class="row-check"
                        class:marked={file.read}
                        checked={file.read}
                        disabled={file.auto_viewed}
                        title={file.auto_viewed ? 'Marked viewed by .capisce/config.toml' : 'Mark file as read'}
                        onchange={() => on_toggle_read(file)}
                    />
                {/if}
            </div>
        </li>
    {/each}
</ul>

<style>
    .file-list {
        list-style: none;
        margin: 0;
        padding: 4px 8px 16px;
    }
    .row-wrap {
        position: relative;
        display: flex;
        align-items: center;
        border-radius: var(--radius);
    }
    .row-wrap:hover {
        background: var(--hover);
    }
    .row-wrap.active {
        background: var(--hover);
        box-shadow: inset 3px 0 0 var(--accent);
    }
    .row-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 30px;
        padding: 0 28px 0 10px;
        border: none;
        background: none;
        text-align: left;
        font-size: 13px;
        color: var(--text);
    }
    .row-wrap.viewed .row-btn {
        color: var(--muted);
        opacity: 0.78;
    }
    .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--mono);
        font-size: 12px;
    }
    .dot {
        flex: none;
        width: 7px;
        height: 7px;
        border-radius: 50%;
    }
    .dot.unread { background: #54aeff; }
    .dot.changed { background: var(--attention); }
    .row-check {
        position: absolute;
        right: 8px;
        margin: 0;
        opacity: 0;
        cursor: pointer;
    }
    .row-wrap:hover .row-check,
    .row-check.marked {
        opacity: 1;
    }
    .row-wrap:hover .dot {
        opacity: 0;
    }
</style>
