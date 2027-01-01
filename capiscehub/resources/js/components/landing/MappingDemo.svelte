<script lang="ts">
    import { highlight_line } from '@/lib/highlight';
    import { group_at, line_groups, type MappedLine } from '@/lib/line_mapping';
    import type { PseudocodeFlavor } from '@/lib/types';

    export type LanguageSample = {
        language: string;
        path: string;
        source: string;
        flavors: { flavor: PseudocodeFlavor; label: string; lines: MappedLine[] }[];
    };

    // Source beside its pseudocode, with a ribbon joining each line to where it came from.
    let { samples }: { samples: LanguageSample[] } = $props();

    const LINE = 20;
    const PAD = 14;
    const GUTTER = 44;

    let language_index = $state(0);
    let flavor_index = $state(0);
    // The line being pointed at, or the one left selected; starts on a line whose noise was dropped.
    let active = $state<number | null>(1);

    let sample = $derived(samples[language_index]);
    let flavor = $derived(sample?.flavors[flavor_index]);
    let source = $derived((sample?.source ?? '').trimEnd().split('\n'));
    let output = $derived(flavor?.lines ?? []);
    let groups = $derived(line_groups(source, output));
    // Sized for the longest sample so switching never moves the page.
    let height = $derived(
        PAD * 2 +
            LINE *
                Math.max(
                    0,
                    ...samples.flatMap((entry) => [
                        entry.source.trimEnd().split('\n').length,
                        ...entry.flavors.map((option) => option.lines.length),
                    ]),
                ),
    );

    function ribbon(index: number): string {
        const group = groups[index]!;
        const [a, b] = [PAD + group.source[0] * LINE, PAD + (group.source[1] + 1) * LINE];
        const [c, d] = [PAD + group.output[0] * LINE, PAD + (group.output[1] + 1) * LINE];
        const mid = GUTTER / 2;
        return `M0 ${a}C${mid} ${a} ${mid} ${c} ${GUTTER} ${c}V${d}C${mid} ${d} ${mid} ${b} 0 ${b}Z`;
    }

    function point(side: 'source' | 'output', line: number) {
        const index = group_at(groups, side, line);
        if (index !== null) active = index;
    }

    function choose_language(index: number) {
        language_index = index;
        active = 1;
    }
</script>

{#snippet code(lines: string[], side: 'source' | 'output')}
    <pre><code
            >{#each lines as text, index (index)}<!-- svelte-ignore a11y_no_static_element_interactions --><span
                    class="line"
                    class:on={active !== null && group_at(groups, side, index) === active}
                    onpointerenter={() => point(side, index)}>{@html highlight_line(text) || ' '}</span
                >{/each}</code
        ></pre>
{/snippet}

<figure class="mapping" style:--line="{LINE}px" style:--pad="{PAD}px" style:--height="{height}px">
    <div class="side source">
        <div class="bar">
            <div class="picker" role="group" aria-label="Source language">
                {#each samples as entry, index (entry.language)}
                    <button type="button" aria-pressed={index === language_index} onclick={() => choose_language(index)}>
                        {entry.language}
                    </button>
                {/each}
            </div>
            <span class="meta">{source.length} lines</span>
        </div>
        {@render code(source, 'source')}
    </div>

    <div class="gutter" aria-hidden="true">
        <div class="bar"></div>
        <svg viewBox="0 0 {GUTTER} {height}" width={GUTTER} {height}>
            {#each groups as _, index (index)}
                <path d={ribbon(index)} class:on={index === active} />
            {/each}
        </svg>
    </div>

    <div class="side output">
        <div class="bar">
            <div class="picker" role="group" aria-label="Pseudocode flavor">
                {#each sample?.flavors ?? [] as option, index (option.flavor)}
                    <button type="button" aria-pressed={index === flavor_index} onclick={() => (flavor_index = index)}>
                        {option.label}-like
                    </button>
                {/each}
            </div>
            <span class="meta">{output.length} lines</span>
        </div>
        {@render code(
            output.map((line) => line.text),
            'output',
        )}
    </div>
</figure>

<style>
    .mapping {
        display: grid;
        grid-template-columns: minmax(0, 1.08fr) 44px minmax(0, 1fr);
        margin: 0;
        border: 1px solid var(--edge);
        border-radius: 6px;
        background: var(--sheet-white);
        overflow: hidden;
    }
    .source,
    .gutter {
        background: var(--code-bg);
    }
    .gutter {
        background: linear-gradient(90deg, var(--code-bg), var(--sheet-white));
    }
    .gutter svg {
        display: block;
    }
    path {
        fill: var(--hub-accent);
        fill-opacity: 0.04;
        stroke: var(--hub-accent);
        stroke-opacity: 0.16;
        transition: fill-opacity 0.12s;
    }
    path.on {
        fill-opacity: 0.2;
        stroke-opacity: 0;
    }
    .bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        height: 46px;
        padding: 0 14px;
        border-bottom: 1px solid var(--rule);
        font-family: var(--sans);
    }
    .picker {
        display: flex;
        gap: 2px;
    }
    .picker button {
        height: 30px;
        padding: 0 10px;
        border: 0;
        border-radius: 5px;
        background: none;
        color: var(--hub-muted);
        font-size: 13px;
        white-space: nowrap;
    }
    .picker button:hover {
        color: var(--ink);
    }
    .picker button[aria-pressed='true'] {
        background: var(--ink);
        color: #fff;
        font-weight: 600;
    }
    .meta {
        color: var(--hub-muted);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    pre {
        height: var(--height);
        margin: 0;
        padding: var(--pad) 0;
        overflow-x: auto;
        overflow-y: hidden;
        font: 12px / var(--line) var(--mono);
    }
    pre code {
        display: block;
        width: max-content;
        min-width: 100%;
        font: inherit;
    }
    .line {
        display: block;
        height: var(--line);
        padding: 0 14px;
        white-space: pre;
        transition: background 0.12s;
    }
    .line.on {
        background: color-mix(in srgb, var(--hub-accent) 20%, transparent);
    }
    @media (max-width: 860px) {
        .mapping {
            grid-template-columns: minmax(0, 1fr);
        }
        .gutter {
            display: none;
        }
        .output {
            order: -1;
            border-bottom: 1px solid var(--edge);
        }
        pre {
            height: auto;
        }
        .bar {
            padding: 0 8px;
        }
        .meta {
            display: none;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        path,
        .line {
            transition: none;
        }
    }
</style>
