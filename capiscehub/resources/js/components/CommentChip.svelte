<script lang="ts">
    import type { CommentChipTarget } from '@/lib/comment_chip';

    let { target, label = 'Comment', on_open }: { target: CommentChipTarget; label?: string; on_open: () => void } =
        $props();
</script>

<button
    type="button"
    class="comment-chip"
    class:below={target.below}
    style:top="{target.top}px"
    style:left="{target.left}px"
    title="Comment on line {target.line}"
    onmousedown={(event) => event.preventDefault()}
    onclick={on_open}
>
    <span aria-hidden="true">💬</span>
    {label}
</button>

<style>
    .comment-chip {
        position: absolute;
        z-index: 7;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 24px;
        padding: 0 9px;
        border: 1px solid var(--accent);
        border-radius: 999px;
        background: var(--surface);
        color: var(--accent);
        font: 600 11.5px/1 var(--sans);
        white-space: nowrap;
        cursor: pointer;
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.15);
        transform: translateY(calc(-100% - 2px));
        user-select: none;
    }
    .comment-chip.below {
        transform: translateY(2px);
    }
    .comment-chip:hover {
        background: var(--accent);
        color: #fff;
    }
</style>
