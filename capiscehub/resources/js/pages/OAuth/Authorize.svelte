<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { focus_ui } from '@/lib/focus_ui';
    import type { User } from '@/lib/types';

    // Shown when a coding agent (an MCP client) asks to act on the user's account.
    let {
        client_name,
        redirect_uri,
        error,
        user,
    }: {
        client_name?: string;
        redirect_uri?: string;
        error?: string;
        user?: User | null;
    } = $props();

    let submitting = $state(false);

    let redirect_host = $derived.by(() => {
        try {
            return redirect_uri ? new URL(redirect_uri).host : null;
        } catch {
            return null;
        }
    });

    function decide(approve: boolean) {
        submitting = true;
        // Post back to the same URL so the server re-reads and re-checks the original request.
        router.post(window.location.pathname + window.location.search, { approve }, {
            onFinish: () => (submitting = false),
        });
    }
</script>

<svelte:head>
    <title>{error ? 'Can’t connect app' : `Allow ${client_name}?`} · Capisce Hub</title>
</svelte:head>

<main class="authorize-page" use:focus_ui>
    <div class="card">
        {#if error}
            <h1>Can’t connect this app</h1>
            <p class="detail">{error}</p>
            <div class="actions">
                <a class="secondary-btn" href="/repositories">Your repositories</a>
            </div>
        {:else}
            <p class="eyebrow">Connect a coding agent</p>
            <h1>Allow <span class="client">{client_name}</span> to use your Capisce Hub account?</h1>
            <ul class="scopes">
                <li>Read your private review comments, reply to them and resolve them</li>
                <li>Read files from repositories your GitHub account can see, rendered as pseudocode</li>
            </ul>
            {#if redirect_host}
                <p class="redirect">You’ll be sent back to <code>{redirect_host}</code>.</p>
            {/if}
            <div class="actions">
                <button type="button" class="secondary-btn" disabled={submitting} onclick={() => decide(false)}>Cancel</button>
                <button type="button" class="primary-btn" disabled={submitting} onclick={() => decide(true)}>Allow</button>
            </div>
        {/if}
        {#if user}
            <p class="signed-in">
                Signed in as <strong>{user.github_login ?? user.name}</strong>.
                <button type="button" class="link-btn" onclick={() => router.post('/logout')}>Not you? Sign out</button>
            </p>
        {/if}
    </div>
</main>

<style>
    .authorize-page {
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
    }
    .eyebrow {
        margin: 0 0 6px;
        font: 600 12px var(--sans);
        color: var(--muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
    }
    h1 {
        margin: 0 0 16px;
        font-size: 20px;
        line-height: 1.35;
        color: var(--text);
    }
    .client {
        overflow-wrap: anywhere;
    }
    .detail {
        margin: 0 0 8px;
        color: var(--muted);
        line-height: 1.5;
    }
    .scopes {
        margin: 0 0 16px;
        padding-left: 18px;
        color: var(--text);
        line-height: 1.5;
    }
    .scopes li + li {
        margin-top: 6px;
    }
    .redirect {
        margin: 0;
        font-size: 12px;
        color: var(--muted);
    }
    .redirect code {
        font: 12px var(--mono);
        color: var(--text);
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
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
        cursor: pointer;
    }
    .primary-btn {
        border: 1px solid transparent;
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
    .primary-btn:disabled,
    .secondary-btn:disabled {
        opacity: 0.6;
        cursor: default;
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
        cursor: pointer;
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
</style>
