<script lang="ts">
    import type { Snippet } from 'svelte';
    import Icon from './Icon.svelte';
    import type { IconName } from './icons';
    import Menu from './Menu.svelte';
    import type { MenuEntry } from '@/lib/menu';

    let {
        entries,
        label,
        icon = 'more',
        header,
        variant = 'icon',
        open = $bindable(false),
        children,
    }: {
        entries: MenuEntry[];
        label: string;
        icon?: IconName;
        header?: { title: string; sub?: string; icon?: IconName };
        /** `icon`: a square icon button; `touch`: the larger dock button; `chip`: a labelled pill (children). */
        variant?: 'icon' | 'touch' | 'chip';
        open?: boolean;
        children?: Snippet;
    } = $props();

    let button = $state<HTMLButtonElement | null>(null);
</script>

<button
    bind:this={button}
    type="button"
    class="f-menu-btn {variant}"
    class:active={open}
    aria-label={children ? undefined : label}
    title={children ? undefined : label}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={() => (open = !open)}
>
    {#if children}
        {@render children()}
    {:else}
        <Icon name={icon} size={variant === 'touch' ? 24 : 20} />
    {/if}
</button>
<Menu {entries} anchor={button} bind:open {header} {label} />

<style>
    .f-menu-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        flex: none;
        padding: 0;
        border: 0;
        background: none;
        color: var(--text);
        transition: background 0.15s;
    }
    .f-menu-btn.icon {
        width: 34px;
        height: 34px;
        border-radius: 9px;
    }
    .f-menu-btn.touch {
        width: 48px;
        height: 48px;
        border-radius: 15px;
    }
    .f-menu-btn.chip {
        height: 28px;
        padding: 0 10px;
        border-radius: 8px;
        background: var(--f-panel);
        font-size: 12.5px;
        font-weight: 600;
    }
    .f-menu-btn:hover,
    .f-menu-btn.active {
        background: var(--f-panel-2);
    }
    .f-menu-btn.icon:not(:hover):not(.active) {
        color: var(--muted);
    }
</style>
