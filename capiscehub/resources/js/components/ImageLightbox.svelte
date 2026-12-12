<script lang="ts">
    import Icon from '@/components/focus/Icon.svelte';
    import { lightbox } from '@/lib/lightbox.svelte';

    let close_el = $state<HTMLButtonElement | null>(null);

    function close() {
        lightbox.image = null;
    }

    $effect(() => {
        if (!lightbox.image) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        close_el?.focus();
        // Capture phase, so Escape closes the viewer instead of reaching the page's own shortcuts.
        function handle_keydown(event: KeyboardEvent) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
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
        <button type="button" class="backdrop" aria-label="Close image" tabindex="-1" onclick={close}></button>
        <img src={lightbox.image.src} alt={lightbox.image.alt} />
        <div class="controls">
            <a class="control" href={lightbox.image.src} target="_blank" rel="noreferrer" title="Open original">
                <Icon name="ext" size={18} />
            </a>
            <button type="button" class="control" bind:this={close_el} title="Close (Esc)" aria-label="Close image" onclick={close}>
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
</style>
