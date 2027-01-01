<script lang="ts">
    import type { Snippet } from 'svelte';
    import { inertia, page, router } from '@inertiajs/svelte';
    import Icon from './Icon.svelte';
    import type { IconName } from './icons';
    import MenuButton from './MenuButton.svelte';
    import { flavor, flavor_menu_entry } from '@/lib/flavor.svelte';
    import { focus_ui } from '@/lib/focus_ui';
    import { home_choices, home_label } from '@/lib/home_page';
    import { xsrf_headers } from '@/lib/http';
    import { tidy_menu, type MenuEntry } from '@/lib/menu';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import type { User } from '@/lib/types';
    import { viewport } from '@/lib/viewport.svelte';
    import { sign_in_href } from '@/lib/sign_in';

    let {
        back,
        title,
        sub,
        actions,
        compact_actions,
        menu = [],
        menu_header,
        user = null,
        github_connected = true,
        on_command,
        on_title,
        auto_hide = true,
    }: {
        back?: { href: string; label: string };
        title: Snippet;
        sub?: Snippet;
        /** Desktop only: the page's one primary action (Merge, Pull requests…), left of ⋯. */
        actions?: Snippet;
        /** Phones: the page's primary action, at the end of the title row. */
        compact_actions?: Snippet;
        /** Desktop ⋯ menu. On phones the page puts its menu in the dock instead. */
        menu?: MenuEntry[];
        menu_header?: { title: string; sub?: string; icon?: IconName };
        user?: User | null;
        github_connected?: boolean;
        /** Opens the command palette; shows the ⌘K bar on desktop. */
        on_command?: () => void;
        /** Phones: tapping the title (e.g. to open the PR description). */
        on_title?: () => void;
        auto_hide?: boolean;
    } = $props();

    let bar = $state<HTMLElement | null>(null);
    let hidden = $state(false);
    let height = $state(0);
    // Only animate once measured, so the page doesn't slide under the bar on first paint.
    let measured = $state(false);

    $effect(() => {
        if (!bar) return;
        height = bar.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => (measured = true)));
        const observer = new ResizeObserver(() => (height = bar?.offsetHeight ?? 0));
        observer.observe(bar);
        return () => observer.disconnect();
    });

    $effect(() => {
        const root = document.documentElement;
        root.style.setProperty('--topbar-height', `${hidden ? 0 : height}px`);
        return () => root.style.removeProperty('--topbar-height');
    });

    // Phones: hide while reading downward, come back on any scroll up. Listens to every scroller on the page.
    $effect(() => {
        if (!viewport.compact || !auto_hide) {
            hidden = false;
            return;
        }
        const last = new WeakMap<EventTarget, number>();
        const on_scroll = (event: Event) => {
            const target = event.target;
            const el = target === document ? document.scrollingElement : (target as HTMLElement);
            if (!el || !(el instanceof HTMLElement) || el.closest('.f-menu, .f-sheet, .sidebar')) return;
            const top = el.scrollTop;
            const previous = last.get(el) ?? top;
            last.set(el, top);
            // Panning code sideways says nothing about reading up or down.
            if (top === previous) return;
            const delta = top - previous;
            if (top < 24) hidden = false;
            else if (delta > 6) hidden = true;
            else if (delta < -6) hidden = false;
        };
        document.addEventListener('scroll', on_scroll, { capture: true, passive: true });
        return () => document.removeEventListener('scroll', on_scroll, { capture: true });
    });

    // Every page shares the reader's flavor; the account menu is where it's changed.
    $effect.pre(() => flavor.init(page.props.pseudocode_flavor, Boolean(user)));

    // What `/` opens is saved to the account; a repository page offers its own pull requests as a choice.
    let home_saving = $state<string | null | undefined>(undefined);
    let home_error = $state<string | null>(null);
    let home_current = $derived(home_saving !== undefined ? home_saving : (user?.home_path ?? null));
    let page_repository = $derived(page.props.repository as { owner?: string; name?: string } | undefined);

    async function choose_home(path: string | null) {
        home_error = null;
        if (path === (user?.home_path ?? null)) return;
        home_saving = path;
        try {
            const response = await fetch('/api/user/home-page', {
                method: 'PUT',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({ path }),
            });
            if (!response.ok) throw new Error(String(response.status));
            await new Promise<void>((resolve) => router.reload({ only: ['user'], onFinish: () => resolve() }));
        } catch {
            home_error = `Couldn't save ${home_label(path)} as your home page. Try again.`;
        } finally {
            home_saving = undefined;
        }
    }

    let home_entry = $derived<MenuEntry | null>(
        user
            ? {
                  label: 'Home page',
                  icon: 'home',
                  value: home_saving !== undefined ? `${home_label(home_current)}…` : home_label(home_current),
                  choices_caption: 'What Capisce Hub opens at /, saved to your account',
                  choices: home_choices(
                      user.home_path,
                      page_repository?.owner && page_repository.name
                          ? { owner: page_repository.owner, name: page_repository.name }
                          : null,
                  ).map((choice) => ({
                      label: choice.label,
                      sub: choice.sub,
                      selected: home_current === choice.path,
                      run: () => void choose_home(choice.path),
                  })),
              }
            : null,
    );

    let account_entries = $derived<MenuEntry[]>(
        tidy_menu([
            user && { kind: 'caption', label: `Signed in as ${user.github_login ?? user.name}` },
            user && { label: 'Your repositories', icon: 'repo', href: '/repositories' },
            user && flavor_menu_entry(true),
            home_entry,
            user &&
                !github_connected && {
                    label: 'Reconnect GitHub',
                    icon: 'reload',
                    run: () => (window.location.href = sign_in_href()),
                },
            user && { kind: 'sep' },
            user && { label: 'Sign out', icon: 'signout', run: () => router.post('/logout') },
        ]),
    );
</script>

<div class="f-bar-space" class:measured use:focus_ui style="height: {hidden ? 0 : height}px"></div>
<header bind:this={bar} class="f-bar" class:hide={hidden} class:compact={viewport.compact}>
    <div class="f-bar-row">
        {#if back}
            <a use:inertia={{ prefetch: 'hover' }} href={back.href} class="f-bar-icon back" aria-label={back.label} title={back.label}>
                <Icon name="back" size={viewport.compact ? 24 : 20} />
            </a>
        {/if}
        {#if viewport.compact && on_title}
            <button type="button" class="f-bar-title tappable" onclick={on_title}>{@render title()}</button>
        {:else}
            <div class="f-bar-title">{@render title()}</div>
        {/if}
        {#if sub && !viewport.compact}
            <div class="f-bar-sub">{@render sub()}</div>
        {/if}
        {#if viewport.compact}
            {@render compact_actions?.()}
        {:else}
            <span class="f-bar-spacer"></span>
            {#if on_command}
                <button type="button" class="f-cmdbar" onclick={on_command}>
                    <Icon name="search" size={16} />
                    <span>Go to file, search or run a command</span>
                    <kbd>{shortcut_label('mod+k')}</kbd>
                </button>
            {/if}
            {@render actions?.()}
            {#if menu.length > 0}
                <MenuButton entries={menu} label="More" header={menu_header} />
            {/if}
            {#if user}
                <MenuButton entries={account_entries} label="Account" icon="user" />
            {:else}
                <a
                    href="/auth/github/redirect"
                    class="f-signin"
                    onclick={(event) => (event.currentTarget.href = sign_in_href())}>Sign in</a
                >
            {/if}
        {/if}
    </div>
    {#if sub && viewport.compact}
        <div class="f-bar-row2">{@render sub()}</div>
    {/if}
</header>
{#if home_error}
    <div class="f-notice" role="alert">
        <Icon name="warn" size={15} />
        <span>{home_error}</span>
        <button type="button" onclick={() => (home_error = null)}>Dismiss</button>
    </div>
{/if}

<style>
    .f-notice {
        position: fixed;
        left: 50%;
        bottom: calc(24px + env(safe-area-inset-bottom, 0px));
        z-index: 80;
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: min(520px, calc(100vw - 32px));
        padding: 8px 12px;
        border-radius: 9px;
        background: #ffebe9;
        color: var(--danger);
        box-shadow: 0 8px 24px #0b0c0e1f;
        font-size: 13px;
        font-weight: 600;
        transform: translateX(-50%);
    }
    .f-notice button {
        flex: none;
        padding: 0;
        border: 0;
        background: none;
        color: inherit;
        font-size: 13px;
        text-decoration: underline;
    }
    .f-bar-space {
        flex: none;
    }
    .f-bar-space.measured {
        transition: height 0.22s ease;
    }
    .f-bar {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        z-index: 50;
        border-bottom: 1px solid var(--f-line-soft);
        background: rgba(255, 255, 255, 0.92);
        backdrop-filter: saturate(1.4) blur(14px);
        -webkit-backdrop-filter: saturate(1.4) blur(14px);
        transition: transform 0.22s ease;
    }
    .f-bar.hide {
        transform: translateY(-100%);
    }
    .f-bar-row {
        display: flex;
        align-items: center;
        gap: 10px;
        height: 56px;
        padding: 0 14px;
    }
    .f-bar.compact {
        padding-top: env(safe-area-inset-top, 0px);
    }
    .f-bar.compact .f-bar-row {
        gap: 4px;
        height: 48px;
        padding: 0 8px;
    }
    .f-bar-title {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        overflow: hidden;
        font-size: 15px;
        font-weight: 700;
        letter-spacing: -0.01em;
        white-space: nowrap;
    }
    .f-bar.compact .f-bar-title {
        flex: 1;
        padding: 6px;
    }
    .f-bar-title.tappable {
        border: 0;
        border-radius: 10px;
        background: none;
        text-align: left;
    }
    .f-bar-title.tappable:active {
        background: var(--f-panel);
    }
    .f-bar-sub {
        display: flex;
        flex: none;
        align-items: center;
        gap: 8px;
        color: var(--muted);
        font-size: 13px;
        white-space: nowrap;
    }
    .f-bar-row2 {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 34px;
        padding: 0 14px 4px;
        overflow: hidden;
        color: var(--muted);
        font-size: 12.5px;
        white-space: nowrap;
    }
    .f-bar-spacer {
        flex: 1;
    }
    .f-bar-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 34px;
        height: 34px;
        margin-left: -6px;
        border-radius: 9px;
        color: var(--text);
    }
    .f-bar.compact .f-bar-icon {
        width: 44px;
        height: 44px;
        margin-left: 0;
        border-radius: 12px;
    }
    .f-bar-icon:hover {
        background: var(--f-panel);
        text-decoration: none;
    }
    .f-cmdbar {
        display: flex;
        flex: 0 1 340px;
        align-items: center;
        gap: 10px;
        min-width: 180px;
        height: 36px;
        padding: 0 8px 0 12px;
        border: 0;
        border-radius: 10px;
        background: var(--f-panel);
        color: var(--muted);
        font-size: 13px;
        text-align: left;
    }
    .f-cmdbar span {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .f-cmdbar:hover {
        background: var(--f-panel-2);
    }
    .f-cmdbar kbd {
        padding: 1px 6px;
        border-radius: 5px;
        background: #fff;
        box-shadow: 0 0 0 1px var(--f-line);
        font: 600 11px var(--sans);
    }
    .f-signin {
        display: inline-flex;
        align-items: center;
        height: 34px;
        padding: 0 14px;
        border-radius: 9px;
        background: var(--f-ink);
        color: #fff;
        font-size: 13px;
        font-weight: 600;
    }
    .f-signin:hover {
        background: #2a2c31;
        text-decoration: none;
    }
    @media (max-width: 1000px) {
        .f-cmdbar {
            flex: none;
            min-width: 0;
            width: 36px;
            padding: 0;
            justify-content: center;
        }
        .f-cmdbar span,
        .f-cmdbar kbd {
            display: none;
        }
    }
</style>
