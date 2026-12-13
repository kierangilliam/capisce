<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { focus_ui } from '@/lib/focus_ui';
    import { highlight_line } from '@/lib/highlight';
    import type { PseudocodeFlavor } from '@/lib/types';

    type Sample = { flavor: PseudocodeFlavor; label: string; pseudocode: string };

    let { samples, current = null }: { samples: Sample[]; current?: PseudocodeFlavor | null } = $props();

    const BLURBS: Record<PseudocodeFlavor, string> = {
        python: 'Indentation and plain words: and, or, not, None.',
        typescript: 'Braces, const, ===, null and arrow functions.',
        php: 'Braces, $variables, -> for fields and methods.',
    };

    // Starts from the saved choice; after that the page owns the selection.
    let picked = $state<PseudocodeFlavor | null>(null);
    let selected = $derived<PseudocodeFlavor>(picked ?? current ?? 'python');
    let saving = $state(false);
    let sample = $derived(samples.find((entry) => entry.flavor === selected) ?? samples[0]);
    let lines = $derived((sample?.pseudocode ?? '').split('\n'));

    function choose() {
        if (saving) return;
        saving = true;
        router.post('/onboarding', { flavor: selected }, { onFinish: () => (saving = false) });
    }

    function move(step: number) {
        const index = samples.findIndex((entry) => entry.flavor === selected);
        const next = samples[(index + step + samples.length) % samples.length];
        if (next) picked = next.flavor;
    }

    function on_keydown(event: KeyboardEvent) {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea')) return;
        const digit = Number(event.key);
        if (digit >= 1 && digit <= samples.length) {
            picked = (samples[digit - 1] as Sample).flavor;
            event.preventDefault();
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'j') {
            move(1);
            event.preventDefault();
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'k') {
            move(-1);
            event.preventDefault();
        } else if (event.key === 'Enter' && !target?.closest('button')) {
            choose();
            event.preventDefault();
        }
    }
</script>

<svelte:head>
    <title>Choose how pseudocode reads · Capisce Hub</title>
</svelte:head>

<svelte:window onkeydown={on_keydown} />

<main class="onboarding" use:focus_ui>
    <div class="column">
        <p class="eyebrow">Welcome to Capisce Hub</p>
        <h1>How should pseudocode read?</h1>
        <p class="lede">
            Capisce Hub shows Rust, Go, TypeScript, JavaScript and Svelte as short pseudocode. Pick the syntax you read
            most easily. Every language is shown in it, and you can change it any time.
        </p>

        <div class="choices" role="radiogroup" aria-label="Pseudocode flavor">
            {#each samples as entry, index (entry.flavor)}
                <button
                    type="button"
                    role="radio"
                    aria-checked={selected === entry.flavor}
                    class="choice"
                    class:on={selected === entry.flavor}
                    onclick={() => (picked = entry.flavor)}
                >
                    <span class="choice-head">
                        <span class="choice-label">{entry.label}-like</span>
                        <kbd>{index + 1}</kbd>
                    </span>
                    <span class="choice-blurb">{BLURBS[entry.flavor]}</span>
                </button>
            {/each}
        </div>

        <figure class="preview" aria-live="polite">
            <figcaption>
                <span>A refund handler, in {sample?.label ?? ''}-like pseudocode</span>
            </figcaption>
            <pre><code
                    >{#each lines as text, index (index)}<span class="line">{@html highlight_line(text) || ' '}</span
                        >{/each}</code
                ></pre>
        </figure>

        <div class="actions">
            <button type="button" class="primary-btn" disabled={saving} onclick={choose}>
                {saving ? 'Saving…' : `Use ${sample?.label ?? ''}-like pseudocode`}
            </button>
            <span class="hint"><kbd>1</kbd>–<kbd>3</kbd> to compare, <kbd>Enter</kbd> to continue</span>
        </div>
    </div>
</main>

<style>
    .onboarding {
        min-height: 100vh;
        display: flex;
        justify-content: center;
        padding: 56px 16px 40px;
        background: var(--surface);
    }
    .column {
        width: 100%;
        max-width: 760px;
    }
    .eyebrow {
        margin: 0 0 8px;
        font-size: 12px;
        font-weight: 600;
        color: var(--f-faint);
        text-transform: uppercase;
        letter-spacing: 0.06em;
    }
    h1 {
        margin: 0 0 10px;
        font-size: 30px;
        line-height: 1.15;
        letter-spacing: -0.03em;
        color: var(--text);
    }
    .lede {
        margin: 0 0 24px;
        max-width: 600px;
        color: var(--muted);
        line-height: 1.55;
    }
    .choices {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
        margin-bottom: 14px;
    }
    .choice {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 12px 14px;
        border: 1px solid var(--f-line);
        border-radius: 10px;
        background: var(--surface);
        color: var(--text);
        text-align: left;
        cursor: pointer;
    }
    .choice:hover {
        background: var(--f-panel);
    }
    .choice.on {
        border-color: var(--f-ink);
        box-shadow: inset 0 0 0 1px var(--f-ink);
    }
    .choice:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }
    .choice-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .choice-label {
        font-weight: 600;
        font-size: 14px;
    }
    .choice-blurb {
        font-size: 12px;
        line-height: 1.45;
        color: var(--muted);
    }
    kbd {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 18px;
        height: 18px;
        padding: 0 4px;
        border: 1px solid var(--f-line);
        border-radius: 4px;
        background: var(--f-panel);
        font: 600 11px var(--mono);
        color: var(--muted);
    }
    .preview {
        margin: 0 0 20px;
        border-radius: 12px;
        background: var(--f-panel);
        overflow: hidden;
    }
    figcaption {
        padding: 10px 16px 0;
        font-size: 12px;
        color: var(--muted);
    }
    pre {
        margin: 0;
        padding: 10px 16px 16px;
        overflow-x: auto;
        font: 12.5px/1.6 var(--mono);
        color: var(--text);
    }
    .line {
        display: block;
        white-space: pre;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 14px;
    }
    .primary-btn {
        display: inline-flex;
        align-items: center;
        height: 38px;
        padding: 0 16px;
        border: 0;
        border-radius: 10px;
        background: var(--f-ink);
        color: #fff;
        font-weight: 600;
        font-size: 13px;
        cursor: pointer;
    }
    .primary-btn:hover {
        background: #2a2c31;
    }
    .primary-btn:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .hint {
        font-size: 12px;
        color: var(--f-faint);
    }
    @media (max-width: 720px) {
        .onboarding {
            padding-top: 32px;
        }
        h1 {
            font-size: 24px;
        }
        .choices {
            grid-template-columns: 1fr;
        }
        .hint {
            display: none;
        }
    }
</style>
