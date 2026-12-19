<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { focus_ui } from '@/lib/focus_ui';
    import { sign_in_href } from '@/lib/sign_in';
    import type { User } from '@/lib/types';

    // Inertia hands the error page an `error` prop; `status` among the shared props is the session flash.
    let {
        error,
        user,
        github_connected = true,
    }: {
        error?: { status: number; message?: string | null };
        user?: User | null;
        github_connected?: boolean;
    } = $props();

    const HEADLINES: Record<number, string> = {
        403: 'You don’t have access to this page',
        404: 'Page not found',
        409: 'This page is out of date',
        419: 'Your session expired',
        429: 'GitHub’s limit ran out',
        500: 'Something went wrong',
        502: 'GitHub didn’t respond',
        503: 'Capisce Hub is unavailable',
    };

    const DETAILS: Record<number, string> = {
        403: 'Your GitHub account can’t see this repository or pull request.',
        404: 'The repository, pull request or file doesn’t exist, or your GitHub account can’t see it.',
        419: 'Reload the page and try again.',
        502: 'GitHub returned an error while loading this page. Try again in a moment.',
    };

    let status = $derived(error?.status ?? 500);
    let headline = $derived(HEADLINES[status] ?? error?.message ?? 'Something went wrong');
    // Signed-out readers share the server's small hourly allowance from GitHub, so signing in is the fix.
    let detail = $derived(
        status === 429
            ? user
                ? 'GitHub is limiting requests from your account right now. Try again in a few minutes.'
                : 'GitHub limits how much signed-out visitors can load, and that allowance has run out for now. Sign in to keep reading with your own GitHub account, or try again within the hour.'
            : (DETAILS[status] ?? null),
    );
</script>

<svelte:head>
    <title>{headline} · Capisce Hub</title>
</svelte:head>

<main class="error-page" use:focus_ui>
    <div class="card">
        <p class="status">{status}</p>
        <h1>{headline}</h1>
        {#if detail}
            <p class="detail">{detail}</p>
        {/if}
        {#if user && !github_connected}
            <p class="detail">Your GitHub connection has expired. Reconnecting may restore access.</p>
        {/if}
        <div class="actions">
            {#if user}
                <a class="primary-btn" href="/repositories">Your repositories</a>
                {#if !github_connected}
                    <a class="secondary-btn" href={sign_in_href()}>Reconnect GitHub</a>
                {/if}
            {:else}
                <a class="primary-btn" href={sign_in_href()}>Sign in with GitHub</a>
                <a class="secondary-btn" href="/">Home</a>
            {/if}
        </div>
        {#if user}
            <p class="signed-in">
                Signed in as <strong>{user.github_login ?? user.name}</strong>.
                <button type="button" class="link-btn" onclick={() => router.post('/logout')}>Sign out</button>
            </p>
        {/if}
    </div>
</main>

<style>
    .error-page {
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px 16px;
        background: var(--surface-muted);
    }
    .card {
        width: 100%;
        max-width: 460px;
        padding: 32px;
        border: 1px solid var(--border);
        border-radius: 12px;
        background: var(--surface);
        text-align: center;
    }
    .status {
        margin: 0 0 4px;
        font: 600 13px var(--mono);
        color: var(--muted);
    }
    h1 {
        margin: 0 0 8px;
        font-size: 22px;
        color: var(--text);
    }
    .detail {
        margin: 0 0 8px;
        color: var(--muted);
        line-height: 1.5;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px;
        margin-top: 20px;
    }
    .primary-btn,
    .secondary-btn {
        display: inline-flex;
        align-items: center;
        height: 34px;
        padding: 0 14px;
        border-radius: var(--radius);
        font-weight: 600;
        font-size: 13px;
    }
    .primary-btn {
        background: var(--open);
        color: #fff;
    }
    .secondary-btn {
        border: 1px solid var(--border);
        background: var(--surface-muted);
        color: var(--text);
    }
    .primary-btn:hover,
    .secondary-btn:hover {
        text-decoration: none;
        filter: brightness(0.96);
    }
    .signed-in {
        margin: 20px 0 0;
        font-size: 12px;
        color: var(--muted);
    }
    .link-btn {
        padding: 0;
        border: none;
        background: none;
        color: var(--accent);
        font-size: 12px;
    }
    .link-btn:hover {
        text-decoration: underline;
    }
    /* Focus: no card chrome, a large quiet heading, one ink button. */
    .card { border: 0; background: none; box-shadow: none; }
    h1 { font-size: 30px; letter-spacing: -0.03em; line-height: 1.15; }
    .primary-btn { border: 0; border-radius: 10px; background: var(--f-ink); color: #fff; }
    .secondary-btn { border: 0; border-radius: 10px; background: var(--f-panel); color: var(--text); }
    .primary-btn:hover { background: #2a2c31; filter: none; }
    .secondary-btn:hover { background: var(--f-panel-2); filter: none; }
    .status { color: var(--f-faint); font: 700 64px/1 var(--sans); letter-spacing: -0.04em; }
</style>
