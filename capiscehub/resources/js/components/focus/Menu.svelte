<script lang="ts">
    import { tick } from 'svelte';
    import { inertia } from '@inertiajs/svelte';
    import Icon from './Icon.svelte';
    import type { IconName } from './icons';
    import { portal } from '@/lib/focus_ui';
    import type { MenuEntry } from '@/lib/menu';
    import { viewport } from '@/lib/viewport.svelte';

    let {
        entries,
        anchor,
        open = $bindable(false),
        header,
        label = 'Menu',
    }: {
        entries: MenuEntry[];
        anchor: HTMLElement | null;
        open?: boolean;
        header?: { title: string; sub?: string; icon?: IconName };
        label?: string;
    } = $props();

    let panel = $state<HTMLDivElement | null>(null);
    let expanded = $state<number | null>(null);
    let shown = $state(false);
    let style = $state('');

    function place() {
        if (!anchor) return;
        const a = anchor.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const above = a.top > vh * 0.6;
        if (viewport.compact) {
            style = above
                ? `left:10px;right:10px;bottom:${vh - a.top + 12}px;max-height:${a.top - 24}px;transform-origin:${a.left + a.width / 2}px 100%`
                : `left:10px;right:10px;top:${a.bottom + 8}px;max-height:${vh - a.bottom - 24}px;transform-origin:${a.left + a.width / 2}px 0`;
            return;
        }
        const width = 300;
        const left = a.left + a.width / 2 > vw / 2 ? Math.max(8, a.right - width) : Math.min(a.left, vw - width - 8);
        style = above
            ? `left:${left}px;width:${width}px;bottom:${vh - a.top + 8}px;max-height:${a.top - 16}px;transform-origin:50% 100%`
            : `left:${left}px;width:${width}px;top:${a.bottom + 6}px;max-height:${vh - a.bottom - 16}px;transform-origin:${a.left + a.width / 2 - left}px 0`;
    }

    $effect(() => {
        if (!open) {
            shown = false;
            expanded = null;
            return;
        }
        place();
        requestAnimationFrame(() => (shown = true));
        void tick().then(() => panel?.querySelector<HTMLElement>('.f-mi:not(:disabled)')?.focus({ preventScroll: true }));
        const on_resize = () => place();
        window.addEventListener('resize', on_resize);
        return () => window.removeEventListener('resize', on_resize);
    });

    function close() {
        open = false;
        anchor?.focus({ preventScroll: true });
    }

    function activate(entry: Extract<MenuEntry, { label: string; kind?: 'item' }>, index: number) {
        if (entry.choices) {
            expanded = expanded === index ? null : index;
            return;
        }
        open = false;
        entry.run?.();
    }

    function onkeydown(event: KeyboardEvent) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (expanded !== null) expanded = null;
            else close();
            return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const items = [...(panel?.querySelectorAll<HTMLElement>('.f-mi:not(:disabled), .f-kid') ?? [])].filter(
            (el) => el.offsetParent !== null && !el.closest('.f-acc:not(.open) .f-kids'),
        );
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        next?.focus();
    }
</script>

{#if open}
    <div use:portal class="f-menu-root">
        <button
            type="button"
            class="f-menu-scrim"
            class:dim={viewport.compact}
            class:on={shown}
            aria-label="Close menu"
            tabindex="-1"
            onclick={close}
        ></button>
        <div
            bind:this={panel}
            class="f-menu"
            class:on={shown}
            class:has-open={expanded !== null}
            {style}
            role="menu"
            aria-label={label}
            tabindex="-1"
            {onkeydown}
        >
            {#if header}
                <div class="f-menu-head">
                    {#if header.icon}<span class="f-menu-head-icon"><Icon name={header.icon} size={18} /></span>{/if}
                    <span>
                        <strong>{header.title}</strong>
                        {#if header.sub}<small>{header.sub}</small>{/if}
                    </span>
                </div>
            {/if}
            {#each entries as entry, index (index)}
                {#if entry.kind === 'sep'}
                    <div class="f-msep" role="separator"></div>
                {:else if entry.kind === 'caption'}
                    <div class="f-mcap">{entry.label}</div>
                {:else if entry.choices}
                    <div class="f-acc" class:open={expanded === index}>
                        <button
                            type="button"
                            class="f-mi"
                            role="menuitem"
                            aria-expanded={expanded === index}
                            disabled={entry.disabled}
                            onclick={() => activate(entry, index)}
                        >
                            {#if entry.icon}<Icon name={entry.icon} size={18} />{/if}
                            <span class="f-ml">{entry.label}</span>
                            {#if entry.value}<span class="f-mv">{entry.value}</span>{/if}
                            <Icon name="right" size={16} class="f-chev" />
                        </button>
                        <div class="f-kids">
                            <div>
                                {#if entry.choices_caption}<div class="f-kcap">{entry.choices_caption}</div>{/if}
                                {#each entry.choices as choice, choice_index (choice_index)}
                                    <button
                                        type="button"
                                        class="f-kid"
                                        class:sel={choice.selected}
                                        role="menuitemradio"
                                        aria-checked={Boolean(choice.selected)}
                                        tabindex={expanded === index ? 0 : -1}
                                        onclick={() => {
                                            open = false;
                                            choice.run();
                                        }}
                                    >
                                        <span class="f-ml">
                                            {choice.label}
                                            {#if choice.sub}<small>{choice.sub}</small>{/if}
                                        </span>
                                        {#if choice.hint}<kbd class="f-kbd">{choice.hint}</kbd>{/if}
                                        <Icon name="check" size={16} class="f-chk" />
                                    </button>
                                {/each}
                            </div>
                        </div>
                    </div>
                {:else if entry.href}
                    {#if entry.external}
                        <a class="f-mi" role="menuitem" href={entry.href} target="_blank" rel="noreferrer" onclick={() => (open = false)}>
                            {#if entry.icon}<Icon name={entry.icon} size={18} />{/if}
                            <span class="f-ml">{entry.label}</span>
                            {#if entry.hint}<kbd class="f-kbd">{entry.hint}</kbd>{/if}
                            <Icon name="ext" size={14} class="f-chev" />
                        </a>
                    {:else}
                        <a class="f-mi" class:on={entry.on} role="menuitem" href={entry.href} use:inertia onclick={() => (open = false)}>
                            {#if entry.icon}<Icon name={entry.icon} size={18} />{/if}
                            <span class="f-ml">{entry.label}{#if entry.sub}<small>{entry.sub}</small>{/if}</span>
                            {#if entry.value}<span class="f-mv">{entry.value}</span>{/if}
                            {#if entry.hint}<kbd class="f-kbd">{entry.hint}</kbd>{/if}
                        </a>
                    {/if}
                {:else}
                    <button
                        type="button"
                        class="f-mi"
                        class:on={entry.on}
                        role="menuitem"
                        disabled={entry.disabled}
                        onclick={() => activate(entry, index)}
                    >
                        {#if entry.icon}<Icon name={entry.icon} size={18} />{/if}
                        <span class="f-ml">{entry.label}{#if entry.sub}<small>{entry.sub}</small>{/if}</span>
                        {#if entry.value}<span class="f-mv">{entry.value}</span>{/if}
                        {#if entry.hint}<kbd class="f-kbd">{entry.hint}</kbd>{/if}
                    </button>
                {/if}
            {/each}
        </div>
    </div>
{/if}

<style>
    .f-menu-root {
        position: fixed;
        inset: 0;
        z-index: 200;
    }
    .f-menu-scrim {
        position: absolute;
        inset: 0;
        padding: 0;
        border: 0;
        background: transparent;
        cursor: default;
        transition: background 0.2s;
    }
    .f-menu-scrim.dim.on {
        background: rgba(10, 10, 12, 0.18);
    }
    .f-menu {
        position: fixed;
        overflow-y: auto;
        padding: 6px;
        border-radius: 16px;
        background: #fff;
        box-shadow:
            0 14px 44px rgba(15, 23, 42, 0.22),
            0 0 0 1px rgba(15, 23, 42, 0.07);
        color: var(--text);
        opacity: 0;
        transform: scale(0.92);
        transition:
            transform 0.2s cubic-bezier(0.2, 0.9, 0.3, 1.1),
            opacity 0.14s;
        overscroll-behavior: contain;
    }
    .f-menu.on {
        opacity: 1;
        transform: none;
    }
    .f-menu:focus {
        outline: none;
    }
    .f-menu-head {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px 10px;
        margin-bottom: 4px;
        border-bottom: 1px solid var(--f-line-soft);
    }
    .f-menu-head > span:last-child {
        min-width: 0;
    }
    .f-menu-head strong,
    .f-menu-head small {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .f-menu-head strong {
        font-size: 14px;
    }
    .f-menu-head small {
        color: var(--muted);
        font-size: 12px;
    }
    .f-menu-head-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        background: var(--f-panel);
    }
    .f-mi,
    .f-kid {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        border: 0;
        border-radius: 10px;
        background: none;
        color: var(--text);
        text-align: left;
        text-decoration: none;
        transition:
            opacity 0.2s,
            background 0.12s;
    }
    .f-mi {
        min-height: 38px;
        padding: 0 10px;
        font-size: 13.5px;
    }
    .f-mi:hover,
    .f-mi:focus-visible,
    .f-kid:hover,
    .f-kid:focus-visible {
        background: var(--f-panel);
        outline: none;
        text-decoration: none;
    }
    .f-mi:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .f-mi :global(.f-ic) {
        color: var(--muted);
    }
    .f-mi.on {
        font-weight: 600;
    }
    .f-ml {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .f-ml small {
        display: block;
        color: var(--muted);
        font-size: 11.5px;
        font-weight: 400;
    }
    .f-mv {
        max-width: 45%;
        overflow: hidden;
        color: var(--muted);
        font-size: 12.5px;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .f-kbd {
        flex: none;
        padding: 1px 6px;
        border-radius: 5px;
        background: var(--f-panel);
        color: var(--muted);
        font: 600 11px var(--sans);
    }
    .f-mi :global(.f-chev) {
        color: var(--f-faint);
        transition: transform 0.25s;
    }
    .f-msep {
        height: 1px;
        margin: 5px 8px;
        background: var(--f-line-soft);
        transition: opacity 0.2s;
    }
    .f-mcap,
    .f-kcap {
        padding: 8px 10px 3px;
        color: var(--muted);
        font-size: 10.5px;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        transition: opacity 0.2s;
    }
    .f-kcap {
        padding-left: 38px;
    }
    .f-acc {
        border-radius: 12px;
        transition:
            background 0.2s,
            opacity 0.2s;
    }
    .f-kids {
        display: grid;
        grid-template-rows: 0fr;
        transition: grid-template-rows 0.26s cubic-bezier(0.2, 0.9, 0.25, 1);
    }
    .f-kids > div {
        overflow: hidden;
    }
    .f-acc.open {
        background: var(--f-panel);
    }
    .f-acc.open .f-kids {
        grid-template-rows: 1fr;
    }
    .f-acc.open .f-kids > div {
        padding-bottom: 4px;
    }
    .f-acc.open > .f-mi {
        font-weight: 600;
    }
    .f-acc.open > .f-mi:hover {
        background: none;
    }
    .f-acc.open > .f-mi :global(.f-chev) {
        transform: rotate(90deg);
    }
    .f-menu.has-open > .f-acc:not(.open),
    .f-menu.has-open > .f-mi,
    .f-menu.has-open > .f-msep,
    .f-menu.has-open > .f-mcap {
        opacity: 0.3;
    }
    .f-kid {
        min-height: 36px;
        padding: 4px 10px 4px 38px;
        font-size: 13.5px;
    }
    .f-acc.open .f-kid:hover {
        background: rgba(0, 0, 0, 0.05);
    }
    .f-kid :global(.f-chk) {
        visibility: hidden;
        color: var(--text);
    }
    .f-kid.sel {
        font-weight: 600;
    }
    .f-kid.sel :global(.f-chk) {
        visibility: visible;
    }

    @media (max-width: 720px) {
        .f-menu {
            padding: 8px;
            border-radius: 20px;
        }
        .f-mi {
            min-height: 46px;
            padding: 0 12px;
            font-size: 15px;
        }
        .f-kid {
            min-height: 44px;
            padding-left: 42px;
            font-size: 15px;
        }
        .f-kcap {
            padding-left: 42px;
        }
        .f-kbd {
            display: none;
        }
    }
</style>
