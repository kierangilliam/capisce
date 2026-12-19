<script lang="ts" module>
    export type LoadedImage = { url: string; bytes: number; width: number; height: number };

    // Raw URLs are pinned to commit SHAs, so a loaded version never changes; collapsing and
    // reopening a file, or switching views, reuses it instead of downloading it again.
    const loaded_images = new Map<string, Promise<LoadedImage>>();

    function load_image(url: string): Promise<LoadedImage> {
        let pending = loaded_images.get(url);
        if (!pending) {
            pending = decode(url);
            loaded_images.set(url, pending);
            pending.catch(() => loaded_images.delete(url));
        }
        return pending;
    }

    async function decode(raw_url: string): Promise<LoadedImage> {
        const response = await fetch(raw_url);
        if (!response.ok) throw new Error(`Couldn't load the image (${response.status})`);
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.src = url;
        try {
            await img.decode();
        } catch {
            URL.revokeObjectURL(url);
            throw new Error("Couldn't display the image");
        }
        // SVGs without a width/height report 0; give them a size to lay out at.
        return { url, bytes: blob.size, width: img.naturalWidth || 300, height: img.naturalHeight || 150 };
    }
</script>

<script lang="ts">
    import { untrack } from 'svelte';
    import Spinner from '@/components/focus/Spinner.svelte';
    import { IMAGE_DIFF_MODES, format_bytes, raw_file_url, shared_frame, type ImageDiffMode } from '@/lib/image_diff';

    type Side = { git_ref: string; path: string };
    type Loaded = LoadedImage;

    let {
        owner,
        name,
        base,
        head,
    }: {
        owner: string;
        name: string;
        /** The version before the change; null when the file was added. */
        base: Side | null;
        /** The version after the change; null when the file was removed. */
        head: Side | null;
    } = $props();

    let mode = $state<ImageDiffMode>('2-up');
    let swipe = $state(50);
    let onion = $state(50);
    let before = $state<Loaded | null>(null);
    let after = $state<Loaded | null>(null);
    let error = $state<string | null>(null);
    let frame_el = $state<HTMLDivElement | null>(null);

    let comparing = $derived(Boolean(base && head));
    let loading = $derived(!error && ((base && !before) || (head && !after)));
    let frame = $derived(shared_frame(before, after));

    let base_key = $derived(base ? raw_file_url(owner, name, base.git_ref, base.path) : '');
    let head_key = $derived(head ? raw_file_url(owner, name, head.git_ref, head.path) : '');

    // Keyed on the URLs, since callers pass fresh side objects on every render.
    $effect(() => {
        const urls = [base_key, head_key] as const;
        let current = true;
        untrack(() => {
            before = null;
            after = null;
            error = null;
        });
        urls.forEach((url, index) => {
            if (!url) return;
            load_image(url)
                .then((loaded) => {
                    if (!current) return;
                    if (index === 0) before = loaded;
                    else after = loaded;
                })
                .catch((caught: unknown) => {
                    if (current) error = caught instanceof Error ? caught.message : String(caught);
                });
        });
        return () => {
            current = false;
        };
    });

    function percent(part: number, whole: number): string {
        return `${(part / whole) * 100}%`;
    }

    function drag_swipe(event: PointerEvent) {
        if (!frame_el || (event.type === 'pointermove' && !frame_el.hasPointerCapture(event.pointerId))) return;
        if (event.type === 'pointerdown') frame_el.setPointerCapture(event.pointerId);
        const rect = frame_el.getBoundingClientRect();
        swipe = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
    }

    function describe(loaded: Loaded | null): string {
        return loaded ? `${loaded.width} × ${loaded.height} · ${format_bytes(loaded.bytes)}` : '';
    }
</script>

<div class="image-diff">
    {#if comparing}
        <div class="toolbar">
            <div class="modes" role="tablist" aria-label="Image comparison">
                {#each IMAGE_DIFF_MODES as option (option.mode)}
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === option.mode}
                        class:active={mode === option.mode}
                        onclick={() => (mode = option.mode)}
                    >
                        {option.label}
                    </button>
                {/each}
            </div>
        </div>
    {/if}

    {#if error}
        <p class="note error">{error}</p>
    {:else if loading}
        <p class="note"><Spinner size={12} /> Loading image…</p>
    {:else if !comparing || mode === '2-up'}
        <div class="two-up">
            {#if before}
                <figure>
                    <figcaption><span class="tag deleted">{comparing ? 'Before' : 'Deleted'}</span> {describe(before)}</figcaption>
                    <div class="canvas deleted"><img src={before.url} alt="Before: {base?.path}" width={before.width} height={before.height} /></div>
                </figure>
            {/if}
            {#if after}
                <figure>
                    <figcaption><span class="tag added">{comparing ? 'After' : 'Added'}</span> {describe(after)}</figcaption>
                    <div class="canvas added"><img src={after.url} alt="After: {head?.path}" width={after.width} height={after.height} /></div>
                </figure>
            {/if}
        </div>
    {:else if before && after && frame}
        <div class="stacked">
            <div class="legend">
                <span><span class="tag deleted">Before</span> {describe(before)}</span>
                <span><span class="tag added">After</span> {describe(after)}</span>
            </div>
            <div
                class="frame canvas"
                class:swiping={mode === 'swipe'}
                style:max-width="{frame.width}px"
                style:aspect-ratio="{frame.width} / {frame.height}"
                bind:this={frame_el}
                onpointerdown={mode === 'swipe' ? drag_swipe : undefined}
                onpointermove={mode === 'swipe' ? drag_swipe : undefined}
                role="presentation"
            >
                <img
                    src={before.url}
                    alt="Before: {base?.path}"
                    draggable="false"
                    style:width={percent(before.width, frame.width)}
                    style:height={percent(before.height, frame.height)}
                />
                <img
                    src={after.url}
                    alt="After: {head?.path}"
                    draggable="false"
                    style:width={percent(after.width, frame.width)}
                    style:height={percent(after.height, frame.height)}
                    style:opacity={mode === 'onion' ? onion / 100 : 1}
                    style:clip-path={mode === 'swipe' ? `inset(0 0 0 ${percent(swipe * frame.width, 100 * after.width)})` : 'none'}
                />
                {#if mode === 'swipe'}
                    <div class="handle" style:left="{swipe}%"><span></span></div>
                {/if}
            </div>
            <label class="slider">
                <span class="tag deleted">Before</span>
                {#if mode === 'swipe'}
                    <input type="range" min="0" max="100" step="0.5" bind:value={swipe} aria-label="Swipe position" />
                {:else}
                    <input type="range" min="0" max="100" step="1" bind:value={onion} aria-label="After image opacity" />
                {/if}
                <span class="tag added">After</span>
            </label>
        </div>
    {/if}
</div>

<style>
    .image-diff {
        padding: 12px 16px 16px;
        border-top: 1px solid var(--border-muted);
    }
    .toolbar {
        display: flex;
        justify-content: center;
        margin-bottom: 12px;
    }
    .modes {
        display: inline-flex;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
    }
    .modes button {
        padding: 4px 12px;
        border: 0;
        border-left: 1px solid var(--border);
        background: var(--surface);
        color: var(--text);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
    }
    .modes button:first-child { border-left: 0; }
    .modes button:hover { background: var(--hover); }
    .modes button.active {
        background: var(--text);
        color: var(--surface);
    }
    .note {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0;
        color: var(--muted);
        font-size: 13px;
    }
    .note.error { color: var(--danger); }
    .two-up {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 16px;
    }
    figure {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        min-width: 0;
        max-width: 100%;
        margin: 0;
    }
    figcaption, .legend {
        color: var(--muted);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
    }
    .legend {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 6px 16px;
    }
    .tag {
        font-weight: 600;
    }
    .tag.deleted { color: var(--danger); }
    .tag.added { color: var(--success); }
    .canvas {
        max-width: 100%;
        background-color: #fff;
        background-image:
            linear-gradient(45deg, #e6e8eb 25%, transparent 25%),
            linear-gradient(-45deg, #e6e8eb 25%, transparent 25%),
            linear-gradient(45deg, transparent 75%, #e6e8eb 75%),
            linear-gradient(-45deg, transparent 75%, #e6e8eb 75%);
        background-size: 16px 16px;
        background-position: 0 0, 0 8px, 8px -8px, -8px 0;
    }
    .two-up .canvas {
        border: 1px solid;
        line-height: 0;
    }
    .two-up .canvas.deleted { border-color: var(--danger); }
    .two-up .canvas.added { border-color: var(--success); }
    .two-up img {
        display: block;
        width: auto;
        height: auto;
        max-width: 100%;
        max-height: 80vh;
    }
    .stacked {
        user-select: none;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
    }
    .frame {
        position: relative;
        width: 100%;
        outline: 1px solid var(--border);
        touch-action: none;
        user-select: none;
    }
    .frame.swiping { cursor: ew-resize; }
    .frame img {
        position: absolute;
        top: 0;
        left: 0;
        max-width: none;
    }
    .handle {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 0;
        border-left: 2px solid var(--accent);
        pointer-events: none;
    }
    .handle span {
        position: absolute;
        top: 50%;
        left: -8px;
        width: 14px;
        height: 28px;
        margin-top: -14px;
        border: 2px solid var(--accent);
        border-radius: 4px;
        background: var(--surface);
    }
    .slider {
        display: flex;
        align-items: center;
        gap: 10px;
        width: min(360px, 100%);
        font-size: 12px;
    }
    .slider input { flex: 1; accent-color: var(--accent); }
</style>
