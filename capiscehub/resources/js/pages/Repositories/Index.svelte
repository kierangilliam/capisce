<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import FocusBar from '@/components/focus/FocusBar.svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import RepositoryPicker from '@/components/RepositoryPicker.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import { xsrf_headers } from '@/lib/http';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target, match_browser_safe_digit } from '@/lib/shortcuts';
    import type { GitHubUserRepository, Repository, User } from '@/lib/types';

    let {
        repositories,
        github_listing,
        user,
        github_connected: session_connected = true,
    }: {
        repositories: Repository[];
        github_listing?: { repositories: GitHubUserRepository[]; error: string | null; connected: boolean };
        user?: User | null;
        github_connected?: boolean;
    } = $props();

    let overlays = $state<{ open_command: () => void } | null>(null);

    // The GitHub repository list is a deferred prop: pinned repositories render without waiting on
    // GitHub, and the list is usually loaded by the time Add is pressed.
    let github_connected = $derived(github_listing?.connected ?? session_connected);

    let picker_open = $state(false);
    let pinning = $state<string | null>(null);
    let removing = $state<number | null>(null);
    let error = $state('');
    let add_button = $state<HTMLButtonElement | null>(null);

    let pinned_slugs = $derived(new Set(repositories.map((repo) => `${repo.owner}/${repo.name}`.toLowerCase())));

    function repo_href(repo: { owner: string; name: string }): string {
        return `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
    }

    function open_picker() {
        error = '';
        picker_open = true;
    }

    function close_picker() {
        picker_open = false;
        add_button?.focus({ preventScroll: true });
    }

    async function pin(repo: { owner: string; name: string; default_branch?: string }) {
        const key = `${repo.owner}/${repo.name}`;
        if (pinned_slugs.has(key.toLowerCase())) {
            close_picker();
            return;
        }
        pinning = key;
        error = '';
        try {
            const response = await fetch('/api/repositories', {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({ owner: repo.owner, name: repo.name, default_branch: repo.default_branch ?? null }),
            });
            if (!response.ok) {
                const payload = (await response.json().catch(() => null)) as { message?: string } | null;
                throw new Error(payload?.message ?? `Could not pin ${key}.`);
            }
            router.reload({ only: ['repositories'] });
            close_picker();
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
            close_picker();
        } finally {
            pinning = null;
        }
    }

    async function unpin(id: number | null) {
        if (id === null) return;
        removing = id;
        error = '';
        try {
            const response = await fetch(`/api/repositories/${id}`, {
                method: 'DELETE',
                headers: xsrf_headers(),
            });
            if (!response.ok) {
                const data = (await response.json().catch(() => null)) as { message?: string } | null;
                throw new Error(data?.message ?? 'Could not unpin repository.');
            }
            router.reload({ only: ['repositories'] });
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        } finally {
            removing = null;
        }
    }

    // Alt+1-9 (or Cmd/Ctrl+1-9 in an app window, where the browser passes it through) open the
    // first nine pinned repositories, like the pull request list.
    function handle_keydown(event: KeyboardEvent) {
        if (picker_open || !user) return;
        const digit = match_browser_safe_digit(event, is_typing_target(event.target));
        if (digit === null) return;
        const target = repositories[digit - 1];
        if (!target) return;
        event.preventDefault();
        router.visit(repo_href(target));
    }
</script>

<svelte:window onkeydown={handle_keydown} />

<svelte:head>
    <title>Repositories · Capisce Hub</title>
</svelte:head>

<FocusBar {user} {github_connected} on_command={() => overlays?.open_command()} auto_hide={false}>
    {#snippet title()}
        <a use:inertia href="/" class="brand">Capisce Hub</a>
    {/snippet}
</FocusBar>

<main class="page">
    {#if !user}
        <section class="signin-card">
            <h1>Sign in to Capisce Hub</h1>
            <p class="subtitle">
                Connect your GitHub account to browse your repositories, track comprehension across <code>main</code>,
                and review pull requests.
            </p>
            <a href="/auth/github/redirect" class="primary-btn">Sign in with GitHub</a>
        </section>
    {:else}
        {#if error}
            <p class="error" role="alert">{error}</p>
        {/if}

        <section class="section">
            <div class="section-header">
                <h2>Pinned repositories</h2>
                <button type="button" class="add-btn" bind:this={add_button} onclick={open_picker}>
                    <Icon name="plus" size={16} />
                    Add
                </button>
            </div>

            <div class="list">
                {#if repositories.length === 0}
                    <div class="empty-state">
                        <p><strong>No pinned repositories yet.</strong></p>
                        <p>Pin the repositories you review most to keep them here, one keystroke away.</p>
                        <button type="button" class="open-btn" onclick={open_picker}>Add a repository</button>
                    </div>
                {:else}
                    {#each repositories as repo, index (repo.id)}
                        {@const slot = index < 9 ? index + 1 : null}
                        <div class="row">
                            <a
                                use:inertia={{ prefetch: 'hover' }}
                                href={repo_href(repo)}
                                class="row-main"
                                title={slot ? `Open (${shortcut_label(`safe+${slot}`)})` : undefined}
                            >
                                <span class="name-anchor">
                                    <strong>{repo.owner}/{repo.name}</strong>
                                    {#if slot}<ShortcutHint combo="safe+{slot}" />{/if}
                                </span>
                                <span class="branch">{repo.default_branch}</span>
                            </a>
                            <button
                                type="button"
                                class="remove-btn"
                                disabled={removing === repo.id}
                                title="Unpin {repo.owner}/{repo.name}"
                                onclick={() => void unpin(repo.id)}
                            >
                                {removing === repo.id ? 'Unpinning…' : 'Unpin'}
                            </button>
                        </div>
                    {/each}
                {/if}
            </div>
            {#if repositories.length > 0}
                {@const last = Math.min(repositories.length, 9)}
                <p class="hint">
                    {#if last === 1}
                        <kbd>{shortcut_label('safe+1')}</kbd> opens this repository.
                    {:else}
                        <kbd>{shortcut_label('safe+1')}</kbd>–<kbd>{shortcut_label(`safe+${last}`)}</kbd> open the first {last} repositories.
                    {/if}
                </p>
            {/if}
        </section>
    {/if}
</main>

{#if picker_open}
    <RepositoryPicker listing={github_listing} pinned={pinned_slugs} {pinning} on_pick={(repo) => void pin(repo)} on_close={close_picker} />
{/if}

<IdeOverlays bind:this={overlays} />

<style>
    .brand { font-weight: 700; color: var(--text); }
    .page {
        max-width: 860px;
        margin: 0 auto;
        padding: 28px 16px 56px;
    }
    .signin-card {
        max-width: 460px;
        margin: 64px auto 0;
        padding: 32px;
        border: 1px solid var(--border);
        border-radius: 10px;
        background: var(--surface);
        text-align: center;
    }
    .signin-card h1 { margin: 0 0 10px; font-size: 22px; }
    .subtitle { margin: 0 0 22px; color: var(--muted); font-size: 14px; }
    .primary-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 38px;
        padding: 0 18px;
        border-radius: var(--radius);
        background: var(--open);
        color: #fff;
        font-weight: 600;
        font-size: 14px;
    }
    .primary-btn:hover { text-decoration: none; filter: brightness(0.95); }
    .section { margin-bottom: 28px; }
    .section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 12px;
    }
    h2 { margin: 0 0 12px; font-size: 16px; }
    .section-header h2 { margin: 0; }
    .error { color: var(--danger); font-size: 13px; margin: 0 0 12px; }
    .list {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
    }
    .row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 10px 14px;
        border-bottom: 1px solid var(--border-muted);
    }
    .row:last-child { border-bottom: none; }
    .row:hover { background: var(--surface-muted); }
    .row-main {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--text);
    }
    .row-main:hover { text-decoration: none; }
    .branch {
        padding: 1px 8px;
        border-radius: 2em;
        background: #ddf4ff;
        color: var(--accent);
        font-family: var(--mono);
        font-size: 11.5px;
    }
    .open-btn {
        flex: none;
        height: 28px;
        padding: 0 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--text);
        font-size: 12px;
        font-weight: 600;
    }
    .open-btn:hover { background: var(--hover); }
    .add-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px 0 10px;
        border: 0;
        border-radius: 8px;
        background: var(--f-ink);
        color: #fff;
        font-size: 13px;
        font-weight: 600;
    }
    .add-btn:hover { filter: brightness(1.15); }
    .empty-state { padding: 28px 16px; text-align: center; color: var(--muted); font-size: 13px; }
    .empty-state p { margin: 0 0 6px; }
    .empty-state strong { color: var(--text); font-size: 14px; }
    .empty-state .open-btn { margin-top: 10px; }
    .name-anchor { position: relative; }
    .hint { margin: 10px 2px 0; color: var(--muted); font-size: 12px; }
    .hint kbd {
        padding: 0 5px;
        border: 1px solid var(--border);
        border-radius: 4px;
        background: var(--surface-muted);
        font: 600 11px/1.5 var(--mono);
        color: var(--text);
    }
    .remove-btn {
        flex: none;
        height: 26px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--muted);
        font-size: 11.5px;
    }
    .remove-btn:hover { color: var(--danger); border-color: var(--danger); }
    /* Focus */
    .brand { color: var(--text); font-weight: 700; letter-spacing: -0.01em; }
    .brand:hover { text-decoration: none; }
    .page { max-width: 820px; }
    .signin-card { border: 0; background: none; text-align: center; }
    .signin-card h1 { font-size: 30px; letter-spacing: -0.03em; }
    .primary-btn { border: 0; border-radius: 10px; background: var(--f-ink); }
    .list { border: 0; }
    .row { border-radius: 12px; border-bottom-color: var(--f-line-soft); }
    .row:hover { background: #fafafa; }
    .open-btn { border: 0; border-radius: 8px; background: var(--f-panel); }
    .open-btn:hover { background: var(--f-panel-2); }
    .branch { border-radius: 6px; background: var(--f-panel); color: var(--muted); }
</style>
