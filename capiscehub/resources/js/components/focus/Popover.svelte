<script lang="ts">
    import type { Snippet } from 'svelte';
    import { portal } from '@/lib/focus_ui';
    import { viewport } from '@/lib/viewport.svelte';

    let {
        anchor,
        open = $bindable(false),
        label,
        width = 360,
        children,
    }: {
        anchor: HTMLElement | null;
        open?: boolean;
        label: string;
        width?: number;
        children: Snippet;
    } = $props();

    let shown = $state(false);
    let style = $state('');

    function place() {
        if (!anchor || viewport.compact) {
            style = '';
            return;
        }
        const a = anchor.getBoundingClientRect();
        const vw = window.innerWidth;
        const left = Math.max(8, Math.min(a.right - width, vw - width - 8));
        style = `left:${left}px;top:${a.bottom + 8}px;width:${width}px;max-height:${window.innerHeight - a.bottom - 20}px;transform-origin:${a.left + a.width / 2 - left}px 0`;
    }

    $effect(() => {
        if (!open) {
            shown = false;
            return;
        }
        place();
        requestAnimationFrame(() => (shown = true));
        const on_resize = () => place();
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                open = false;
            }
        };
        window.addEventListener('resize', on_resize);
        window.addEventListener('keydown', on_key, true);
        return () => {
            window.removeEventListener('resize', on_resize);
            window.removeEventListener('keydown', on_key, true);
        };
    });
</script>

{#if open}
    <div use:portal class="f-pop-root">
        <button
            type="button"
            class="f-pop-scrim"
            class:dim={viewport.compact}
            class:on={shown}
            aria-label="Close"
            tabindex="-1"
            onclick={() => (open = false)}
        ></button>
        <div class="f-pop" class:sheet={viewport.compact} class:on={shown} {style} role="dialog" aria-label={label}>
            {#if viewport.compact}<div class="f-pop-grabber" aria-hidden="true"></div>{/if}
            {@render children()}
        </div>
    </div>
{/if}

<style>
    .f-pop-root {
        position: fixed;
        inset: 0;
        z-index: 220;
    }
    .f-pop-scrim {
        position: absolute;
        inset: 0;
        padding: 0;
        border: 0;
        background: transparent;
        cursor: default;
        transition: background 0.2s;
    }
    .f-pop-scrim.dim.on {
        background: rgba(10, 10, 12, 0.28);
    }
    .f-pop {
        position: fixed;
        overflow-y: auto;
        border-radius: 16px;
        background: #fff;
        box-shadow:
            0 18px 50px rgba(15, 23, 42, 0.22),
            0 0 0 1px rgba(15, 23, 42, 0.07);
        color: var(--text);
        opacity: 0;
        transform: scale(0.94);
        transition:
            transform 0.2s cubic-bezier(0.2, 0.9, 0.3, 1.1),
            opacity 0.14s;
    }
    .f-pop.on {
        opacity: 1;
        transform: none;
    }
    .f-pop.sheet {
        left: 8px;
        right: 8px;
        bottom: calc(env(safe-area-inset-bottom, 0px) + 8px);
        max-height: 85vh;
        border-radius: 24px;
        transform: translateY(40px);
    }
    .f-pop.sheet.on {
        transform: none;
    }
    .f-pop-grabber {
        width: 36px;
        height: 5px;
        margin: 8px auto 0;
        border-radius: 3px;
        background: var(--f-line);
    }
</style>
