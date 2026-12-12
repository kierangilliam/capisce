<script lang="ts">
    import Icon from '@/components/focus/Icon.svelte';
    import { lightbox } from '@/lib/lightbox.svelte';

    const NEXT_KEYS = new Set(['j', 'ArrowRight', 'ArrowDown']);
    const PREVIOUS_KEYS = new Set(['k', 'ArrowLeft', 'ArrowUp']);

    let close_el = $state<HTMLButtonElement | null>(null);
    let is_open = $derived(lightbox.image !== null);
    let count = $derived(lightbox.images.length);

    $effect(() => {
        if (!is_open) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        close_el?.focus();
        // Capture phase, so these keys drive the viewer instead of reaching the page's own shortcuts.
        function handle_keydown(event: KeyboardEvent) {
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            const direction = NEXT_KEYS.has(event.key) ? 1 : PREVIOUS_KEYS.has(event.key) ? -1 : 0;
            if (event.key !== 'Escape' && direction === 0) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (direction === 0) lightbox.close();
            else lightbox.step(direction);
        }
        window.addEventListener('keydown', handle_keydown, true);
        return () => {
            window.removeEventListener('keydown', handle_keydown, true);
            previous?.focus();
        };
    });
</script>

{#if lightbox.image}
    <div class="lightbox" role="dialog" aria-modal="true" aria-label={lightbox.image.alt || 'Image'}>
        <button type="button" class="backdrop" aria-label="Close image" tabindex="-1" onclick={() => lightbox.close()}></button>
        {#key lightbox.image.src}
            <img src={lightbox.image.src} alt={lightbox.image.alt} />
        {/key}
        {#if count > 1}
            <span class="counter" aria-live="polite">{lightbox.index + 1} / {count}</span>
            <button
                type="button"
                class="control step previous"
                title="Previous image (k or ←)"
                aria-label="Previous image"
                disabled={lightbox.index === 0}
                onclick={() => lightbox.step(-1)}
            >
                <Icon name="back" size={22} />
            </button>
            <button
                type="button"
                class="control step next"
                title="Next image (j or →)"
                aria-label="Next image"
                disabled={lightbox.index === count - 1}
                onclick={() => lightbox.step(1)}
            >
                <Icon name="right" size={22} />
            </button>
        {/if}
        <div class="controls">
            <a class="control" href={lightbox.image.src} target="_blank" rel="noreferrer" title="Open original">
                <Icon name="ext" size={18} />
            </a>
            <button
                type="button"
                class="control"
                bind:this={close_el}
                title="Close (Esc)"
                aria-label="Close image"
                onclick={() => lightbox.close()}
            >
                <Icon name="x" size={20} />
            </button>
        </div>
    </div>
{/if}

<style>
    .lightbox {
        position: fixed;
        inset: 0;
        z-index: 1000;
        display: grid;
        place-items: center;
        padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right))
            max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    }
    .backdrop {
        position: absolute;
        inset: 0;
        border: 0;
        padding: 0;
        background: rgb(10 12 16 / 0.92);
        cursor: zoom-out;
    }
    img {
        position: relative;
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        border-radius: 4px;
        box-shadow: 0 10px 40px rgb(0 0 0 / 0.5);
        background: #fff;
    }
    .controls {
        position: absolute;
        top: max(12px, env(safe-area-inset-top));
        right: max(12px, env(safe-area-inset-right));
        display: flex;
        gap: 8px;
    }
    .counter {
        position: absolute;
        top: max(12px, env(safe-area-inset-top));
        left: max(12px, env(safe-area-inset-left));
        padding: 0 12px;
        border-radius: 2em;
        background: rgb(20 22 26 / 0.72);
        box-shadow: 0 0 0 1px rgb(255 255 255 / 0.18);
        color: #fff;
        font-size: 13px;
        font-weight: 600;
        line-height: 32px;
        font-variant-numeric: tabular-nums;
    }
    .control {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border: 0;
        border-radius: 50%;
        background: rgb(20 22 26 / 0.72);
        box-shadow: 0 0 0 1px rgb(255 255 255 / 0.18), 0 2px 8px rgb(0 0 0 / 0.35);
        color: #fff;
        cursor: pointer;
    }
    .control:hover,
    .control:focus-visible { background: rgb(20 22 26 / 0.92); }
    .control:disabled { opacity: 0.35; cursor: default; }
    .step {
        position: absolute;
        top: 50%;
        width: 44px;
        height: 44px;
        transform: translateY(-50%);
    }
    .previous { left: max(12px, env(safe-area-inset-left)); }
    .next { right: max(12px, env(safe-area-inset-right)); }
</style>
