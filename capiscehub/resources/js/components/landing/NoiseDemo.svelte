<script lang="ts">
    import { flip } from 'svelte/animate';
    import Icon from '@/components/focus/Icon.svelte';
    import { highlight_line } from '@/lib/highlight';

    // One pull request's files, with the kinds a repository can mark viewed by default switched on and off.
    type Kind = 'tests' | 'styles' | 'lockfiles' | 'generated';

    const still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const KINDS: { id: Kind; label: string }[] = [
        { id: 'tests', label: 'Tests' },
        { id: 'styles', label: 'Style blocks' },
        { id: 'lockfiles', label: 'Lockfiles' },
        { id: 'generated', label: 'Generated code' },
    ];
    type DemoFile = { path: string; lines: number; kind?: Kind };
    const FILES: DemoFile[] = [
        { path: 'src/orders/refund.rs', lines: 38 },
        { path: 'src/orders/routes.rs', lines: 12 },
        { path: 'tests/refund_test.rs', lines: 164, kind: 'tests' },
        { path: 'tests/fixtures/orders.rs', lines: 92, kind: 'tests' },
        { path: 'web/api.generated.ts', lines: 218, kind: 'generated' },
        { path: 'Cargo.lock', lines: 71, kind: 'lockfiles' },
    ];
    // A component stays in the list to read; only the changes inside its style block are marked.
    const COMPONENT = {
        path: 'web/RefundButton.svelte',
        script_lines: 19,
        style_lines: 57,
        script: ['const refund = () => post(`/orders/${id}/refund`);', 'let pending = $state(false);'],
        style: ['.refund { padding: 6px 12px; }', '.refund:hover { background: var(--accent); }'],
    };
    const TOTAL = FILES.reduce((sum, file) => sum + file.lines, COMPONENT.script_lines + COMPONENT.style_lines);

    type Row = { id: string; file?: DemoFile; component?: true; marked: boolean };

    let on = $state<Record<Kind, boolean>>({ tests: true, styles: true, lockfiles: true, generated: true });
    let to_read = $derived(FILES.filter((file) => !file.kind || !on[file.kind]));
    let marked = $derived(FILES.filter((file) => file.kind && on[file.kind]));
    // One keyed list, divider included, so a file slides across the line when its kind is switched.
    let rows = $derived<Row[]>([
        ...to_read.map((file) => ({ id: file.path, file, marked: false })),
        { id: COMPONENT.path, component: true, marked: false },
        ...(marked.length > 0 ? [{ id: 'divider', marked: false }] : []),
        ...marked.map((file) => ({ id: file.path, file, marked: true })),
    ]);
    let lines_left = $derived(
        to_read.reduce((sum, file) => sum + file.lines, COMPONENT.script_lines + (on.styles ? 0 : COMPONENT.style_lines)),
    );
</script>

<figure class="noise">
    <div class="kinds" role="group" aria-label="Kinds of files that start out viewed">
        {#each KINDS as kind (kind.id)}
            <button
                type="button"
                aria-pressed={on[kind.id]}
                onclick={() => (on = { ...on, [kind.id]: !on[kind.id] })}
            >
                <span class="tick">{#if on[kind.id]}<Icon name="check" size={12} />{/if}</span>
                {kind.label}
            </button>
        {/each}
    </div>
    <ul>
        {#each rows as row (row.id)}
            <li animate:flip={{ duration: still ? 0 : 260 }}>
                {#if row.file}
                    <div class="file" class:marked={row.marked}>
                        {#if row.marked}<Icon name="check" size={14} />{/if}
                        <span class="path">{row.file.path}</span>
                        <span class="lines">{row.file.lines} lines</span>
                    </div>
                {:else if row.component}
                    <div class="component">
                        <div class="file">
                            <span class="path">{COMPONENT.path}</span>
                            <span class="lines">{COMPONENT.script_lines + COMPONENT.style_lines} lines</span>
                        </div>
                        {@render block('script', COMPONENT.script_lines, COMPONENT.script, false)}
                        {#if on.styles}
                            {@render divider('Automatically marked as reviewed')}
                        {/if}
                        {@render block('style', COMPONENT.style_lines, COMPONENT.style, on.styles)}
                    </div>
                {:else}
                    {@render divider('Automatically marked as viewed')}
                {/if}
            </li>
        {/each}
    </ul>
    <p class="total" aria-live="polite"><strong>{lines_left}</strong> of {TOTAL} changed lines left to read</p>
</figure>

{#snippet divider(text: string)}
    <div class="divider"><span>{text}</span></div>
{/snippet}

{#snippet block(tag: string, lines: number, code: string[], reviewed: boolean)}
    <div class="block" class:marked={reviewed}>
        <div class="block-head">
            {#if reviewed}<Icon name="check" size={14} />{/if}
            <code>&lt;{tag}&gt;</code>
            {#if tag === 'script' && on.styles}<span class="still">still yours to read</span>{/if}
            <span class="lines">{lines} lines</span>
        </div>
        <pre><code
                >{#each code as text, index (index)}<span class="code-line">+ {@html highlight_line(text)}</span
                    >{/each}</code
            ></pre>
    </div>
{/snippet}

<style>
    .noise {
        margin: 0;
        border: 1px solid var(--edge);
        border-radius: 6px;
        background: var(--sheet-white);
        font: 13px/1.5 var(--sans);
    }
    .kinds {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 20px;
        padding: 10px 16px;
        border-bottom: 1px solid var(--rule);
    }
    .kinds button {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-height: 32px;
        padding: 0;
        border: 0;
        background: none;
        color: var(--ink);
    }
    .tick {
        display: grid;
        place-items: center;
        width: 16px;
        height: 16px;
        border: 1px solid var(--edge);
        border-radius: 4px;
    }
    button[aria-pressed='true'] .tick {
        border-color: var(--ink);
        background: var(--ink);
        color: #fff;
    }
    ul {
        margin: 0;
        padding: 10px 16px 12px;
        list-style: none;
    }
    .file,
    .block-head {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 32px;
    }
    .path {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font: 12px var(--mono);
    }
    .lines {
        margin-left: auto;
        color: var(--hub-muted);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    .marked {
        color: var(--hub-muted);
    }
    .marked :global(svg) {
        color: var(--f-green);
    }
    .divider {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 0 4px;
        color: var(--f-green);
        font-size: 12px;
        font-weight: 600;
    }
    .divider::before,
    .divider::after {
        flex: 1;
        border-top: 2px dotted var(--edge);
        content: '';
    }
    .component {
        margin: 6px 0 8px;
        padding: 2px 12px 8px;
        border: 1px solid var(--edge);
        border-radius: 6px;
    }
    .component > .file {
        margin-bottom: 2px;
    }
    .still {
        color: var(--hub-muted);
    }
    .block-head code {
        font: 600 12px var(--mono);
    }
    pre {
        margin: 0;
        padding: 5px 0;
        overflow-x: auto;
        border-radius: 4px;
        background: #dcfce7;
        font: 12px/20px var(--mono);
    }
    pre code {
        font: inherit;
    }
    .code-line {
        display: block;
        width: max-content;
        padding: 0 10px;
        white-space: pre;
    }
    .block.marked pre {
        background: var(--code-bg);
        opacity: 0.6;
    }
    .total {
        margin: 0;
        padding: 14px 16px;
        border-top: 1px solid var(--rule);
        font-size: 14px;
    }
    .total strong {
        margin-right: 2px;
        font: 600 26px/1 'Geist', var(--sans);
        letter-spacing: -0.03em;
        font-variant-numeric: tabular-nums;
    }
</style>
