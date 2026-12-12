<script lang="ts">
    import type { Snippet } from 'svelte';

    let { children, label = 'Actions' }: { children: Snippet; label?: string } = $props();

    // Scrollers pad their ends by this much so the last lines can scroll clear of the dock.
    $effect(() => {
        const root = document.documentElement;
        root.style.setProperty('--dock-space', 'calc(96px + env(safe-area-inset-bottom, 0px))');
        return () => root.style.removeProperty('--dock-space');
    });
</script>

<nav class="f-dock" aria-label={label}>
    {@render children()}
</nav>

<style>
    .f-dock {
        position: fixed;
        left: 12px;
        right: 12px;
        bottom: calc(env(safe-area-inset-bottom, 0px) + 12px);
        z-index: 60;
        display: flex;
        align-items: center;
        gap: 2px;
        height: 64px;
        padding: 0 8px;
        border-radius: 22px;
        background: rgba(255, 255, 255, 0.95);
        backdrop-filter: saturate(1.4) blur(16px);
        -webkit-backdrop-filter: saturate(1.4) blur(16px);
        box-shadow:
            0 8px 28px rgba(0, 0, 0, 0.14),
            0 0 0 1px rgba(0, 0, 0, 0.06);
    }
    .f-dock :global(.f-dock-spacer) {
        flex: 1;
    }
    .f-dock :global(.f-dock-btn) {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 48px;
        height: 48px;
        padding: 0;
        border: 0;
        border-radius: 15px;
        background: none;
        color: var(--text);
    }
    .f-dock :global(.f-dock-btn:active),
    .f-dock :global(.f-dock-btn.active) {
        background: var(--f-panel);
    }
    .f-dock :global(.f-dock-btn:disabled) {
        opacity: 0.3;
    }
    .f-dock :global(.f-dock-btn:hover) {
        text-decoration: none;
    }
    .f-dock :global(.f-dock-badge) {
        position: absolute;
        top: 6px;
        right: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        min-width: 17px;
        height: 17px;
        padding: 0 4px;
        border-radius: 9px;
        background: var(--f-ink);
        color: #fff;
        font-size: 10px;
        font-weight: 700;
    }
</style>
