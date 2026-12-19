<script lang="ts">
    import type { PullRowStatus } from '@/lib/pull_progress';

    let { status }: { status: PullRowStatus | null } = $props();

    const R = 9;
    const C = 2 * Math.PI * R;

    let fraction = $derived(status && status.total > 0 ? status.viewed / status.total : 0);
    let done = $derived(Boolean(status && status.total > 0 && status.viewed === status.total));
    let label = $derived(
        status ? `${status.viewed} of ${status.total} ${status.total === 1 ? 'file' : 'files'} viewed` : 'Loading review progress',
    );
</script>

<span class="donut" class:done class:loading={!status} role="img" aria-label={label} title={label}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle class="track" cx="12" cy="12" r={R} />
        {#if fraction > 0}
            <circle
                class="arc"
                cx="12"
                cy="12"
                r={R}
                stroke-dasharray="{fraction * C} {C}"
                transform="rotate(-90 12 12)"
            />
        {/if}
    </svg>
    {#if status}<span class="count">{status.total > 99 ? '99+' : status.total}</span>{/if}
</span>

<style>
    .donut {
        position: relative;
        display: inline-grid;
        place-items: center;
        flex: none;
        width: 26px;
        height: 26px;
    }
    svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        fill: none;
        stroke-width: 2.5;
    }
    .track { stroke: #e4e4e7; }
    .arc { stroke: var(--f-green); stroke-linecap: round; transition: stroke-dasharray 0.3s; }
    .loading .track { animation: pulse 1.2s ease-in-out infinite; }
    .count {
        position: relative;
        font-size: 9.5px;
        font-weight: 600;
        line-height: 1;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.02em;
    }
    .done .count { color: var(--f-green); }
    @keyframes pulse {
        50% { stroke: #f4f4f5; }
    }
</style>
