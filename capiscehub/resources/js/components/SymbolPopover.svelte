<script lang="ts">
    import type { SymbolDefinition, SymbolInfo } from '@/lib/diff';
    import { highlight_line } from '@/lib/highlight';

    let {
        symbol,
        anchor,
        on_enter,
        on_leave,
        on_jump,
        on_close,
    }: {
        symbol: SymbolInfo;
        anchor: DOMRect;
        on_enter: () => void;
        on_leave: () => void;
        on_jump: (definition: SymbolDefinition) => void;
        on_close: () => void;
    } = $props();

    const POPOVER_WIDTH = 520;
    const MIN_HEIGHT_BELOW = 220;

    let placement = $derived.by(() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const width = Math.min(POPOVER_WIDTH, vw - 16);
        const left = Math.max(8, Math.min(anchor.left, vw - width - 8));
        const space_below = vh - anchor.bottom - 12;
        if (space_below >= MIN_HEIGHT_BELOW || space_below >= anchor.top) {
            return { top: anchor.bottom + 4, bottom: undefined, left, max_height: space_below, width };
        }
        return { top: undefined, bottom: vh - anchor.top + 4, left, max_height: anchor.top - 12, width };
    });

    function render_code(code: string): string {
        return code
            .split('\n')
            .map((line) => highlight_line(line) || ' ')
            .join('\n');
    }
</script>

<svelte:window
    onkeydown={(e) => {
        if (e.key === 'Escape') on_close();
    }}
/>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="symbol-popover"
    style:top={placement.top !== undefined ? `${placement.top}px` : undefined}
    style:bottom={placement.bottom !== undefined ? `${placement.bottom}px` : undefined}
    style:left="{placement.left}px"
    style:max-height="{placement.max_height}px"
    style:width="{placement.width}px"
    onmouseenter={on_enter}
    onmouseleave={on_leave}
>
    {#if symbol.definitions.length > 1}
        <p class="multi-note">{symbol.name} is defined in more than one module.</p>
    {/if}
    {#each symbol.definitions as def (`${def.path}:${def.line}`)}
        <div class="symbol-def">
            <button type="button" class="symbol-loc" onclick={() => on_jump(def)}>
                {def.path}:{def.line}
            </button>
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            <pre class="symbol-code">{@html render_code(def.pseudocode)}</pre>
        </div>
    {/each}
</div>

<style>
    .symbol-popover {
        position: fixed;
        z-index: 60;
        overflow: auto;
        padding: 8px 12px;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 10px;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
        font-size: 12px;
    }
    .multi-note {
        margin: 0 0 6px;
        color: var(--muted);
        font-size: 11.5px;
    }
    .symbol-def + .symbol-def {
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--border-muted);
    }
    .symbol-loc {
        display: inline-block;
        margin-bottom: 4px;
        padding: 0;
        border: none;
        background: none;
        font: 500 12px var(--mono);
        color: var(--accent);
        cursor: pointer;
    }
    .symbol-loc:hover {
        text-decoration: underline;
    }
    .symbol-code {
        margin: 0;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--surface-muted);
        font: 12px/18px var(--mono);
        white-space: pre-wrap;
        word-break: break-word;
        overflow-x: auto;
    }
</style>
