<script lang="ts">
    import { ICONS, type IconName } from './icons';

    let { name, size = 20, class: extra = '' }: { name: IconName; size?: number; class?: string } = $props();
</script>

<!-- eslint-disable-next-line svelte/no-at-html-tags -->
<svg class="f-ic {extra}" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">{@html ICONS[name]}</svg>

<style>
    .f-ic {
        flex: none;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
    }
    .f-ic :global(.fill) {
        fill: currentColor;
        stroke: none;
    }
</style>
