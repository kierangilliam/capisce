<script lang="ts">
    import { shortcut_label, use_shortcut_hints } from '@/lib/shortcut_hints.svelte';

    // `top-right` and `bottom` are absolutely positioned: the parent control needs `position: relative`.
    let {
        combo,
        placement = 'top-right',
    }: { combo: string; placement?: 'top-right' | 'bottom' | 'inline' } = $props();

    const hints = use_shortcut_hints();
</script>

{#if hints.visible}
    <kbd class="shortcut-hint {placement}" aria-hidden="true">{shortcut_label(combo)}</kbd>
{/if}

<style>
    .shortcut-hint {
        position: absolute;
        z-index: 40;
        padding: 1px 5px;
        border: 1px solid rgba(0, 0, 0, 0.25);
        border-radius: 4px;
        background: #1f2328;
        color: #fff;
        font: 600 10.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: nowrap;
        pointer-events: none;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    }
    .top-right {
        top: -8px;
        right: -6px;
    }
    .inline {
        position: static;
        margin-left: 2px;
        box-shadow: none;
    }
    .bottom {
        top: calc(100% + 2px);
        left: 50%;
        transform: translateX(-50%);
    }
</style>
