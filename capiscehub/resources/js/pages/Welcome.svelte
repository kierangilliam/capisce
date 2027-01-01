<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import MappingDemo, { type LanguageSample } from '@/components/landing/MappingDemo.svelte';
    import NoiseDemo from '@/components/landing/NoiseDemo.svelte';
    import ReviewDemo from '@/components/landing/ReviewDemo.svelte';
    import { highlight_line } from '@/lib/highlight';
    import type { MappedLine } from '@/lib/line_mapping';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import type { User } from '@/lib/types';

    type CustomSample = { script: string; before: MappedLine[]; after: MappedLine[] };

    let {
        status,
        user,
        samples,
        custom,
    }: { status?: string | null; user?: User | null; samples: LanguageSample[]; custom: CustomSample } = $props();

    const SELF_HOSTING_GUIDE = 'https://github.com/kierangilliam/capisce/blob/main/docs/self-hosting.md';
    const TRANSFORMS_GUIDE = 'https://github.com/kierangilliam/capisce/blob/main/capiscehub/docs/transforms.md';
    const SHORTCUTS: { keys: string[]; label: string }[] = [
        { keys: ['j', 'k'], label: 'Next and previous pull request or file' },
        { keys: [shortcut_label('enter')], label: 'Open the pull request' },
        { keys: ['l', 'h'], label: 'Expand and close a stack' },
        { keys: [shortcut_label('shift+j'), shortcut_label('shift+k')], label: 'Next and previous change' },
        { keys: ['v'], label: 'Mark viewed and move on' },
        { keys: ['[', ']'], label: 'Down and up a stack' },
        { keys: [shortcut_label('mod+.')], label: 'Switch between pseudocode and source' },
        { keys: [shortcut_label('mod+k')], label: 'Command bar' },
        { keys: [shortcut_label('safe+m')], label: 'Merge (press twice)' },
    ];

    let repo_input = $state('');
    let repo_error = $state('');

    function parse_repo_slug(raw: string): string | null {
        const trimmed = raw.trim().replace(/\/+$/, '');
        if (!trimmed) return null;
        const stripped = trimmed
            .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
            .replace(/^https?:\/\/hub\.capisce\.software\//i, '')
            .replace(/\.git$/i, '');
        const parts = stripped.split('/').filter(Boolean);
        if (parts.length < 2) return null;
        return `${parts[0]}/${parts[1]}`;
    }

    function open_public_repo(event: SubmitEvent) {
        event.preventDefault();
        const slug = parse_repo_slug(repo_input);
        if (!slug) {
            repo_error = 'Enter owner/repo or a GitHub repository URL.';
            return;
        }
        repo_error = '';
        router.visit(`/${slug}`);
    }
</script>

<svelte:head>
    <title>Capisce Hub</title>
</svelte:head>

{#snippet code_lines(lines: string[], changed: number | null = null)}
    <pre><code
            >{#each lines as text, index (index)}<span class="line" class:changed={index === changed}
                    >{@html highlight_line(text) || ' '}</span
                >{/each}</code
        ></pre>
{/snippet}

{#snippet sign_in()}
    {#if user}
        <a use:inertia href="/repositories" class="button">Your repositories</a>
    {:else}
        <a href="/auth/github/redirect" class="button">Sign in with GitHub</a>
    {/if}
{/snippet}

<div class="hub-page">
    <header class="hub-nav">
        <div class="hub-nav-inner">
            <a use:inertia href="/" class="brand">Capisce Hub</a>
            <div class="nav-right">
                <a href={SELF_HOSTING_GUIDE} class="nav-link">Self-hosting</a>
                <a href="https://github.com/kierangilliam/capisce" class="nav-link">GitHub</a>
                {@render sign_in()}
            </div>
        </div>
    </header>

    <main>
        {#if status}
            <p class="status">{status}</p>
        {/if}

        <section class="hero">
            <div class="hero-text">
                <h1>Review faster. Review pseudocode.</h1>
                <p class="lead">
                    Capisce Hub deterministically turns source files into pseudocode, so you can focus your attention on
                    core business logic.
                </p>
            </div>
            <form class="open-repo" onsubmit={open_public_repo}>
                <label for="open-repo-input">Open any public repository</label>
                <div class="open-repo-row">
                    <input
                        id="open-repo-input"
                        type="text"
                        placeholder="owner/repo or GitHub URL"
                        autocapitalize="off"
                        autocomplete="off"
                        spellcheck="false"
                        aria-describedby={repo_error ? 'open-repo-error' : undefined}
                        bind:value={repo_input}
                    />
                    <button type="submit" class="button">Open</button>
                </div>
                {#if repo_error}
                    <p class="open-repo-error" id="open-repo-error" role="alert">{repo_error}</p>
                {/if}
                <p class="examples">
                    Try <a use:inertia href="/oxidecomputer/hubris">oxidecomputer/hubris</a> or
                    <a use:inertia href="/kierangilliam/capisce">kierangilliam/capisce</a>
                </p>
            </form>
        </section>

        <MappingDemo {samples} />

        <section class="facts">
            <div>
                <h2>A deterministic, <span class="nowrap">one-to-one</span> mapping</h2>
                <p>
                    Your code is parsed and mapped by rules, with no AI in the loop. Lifetimes, clones, error plumbing
                    and type noise go away.
                </p>
            </div>
            <div>
                <h2>In the syntax you read best</h2>
                <p>
                    Read Rust as Python, or Go as PHP. Rust, Go, TypeScript, JavaScript and Svelte work out of the box,
                    and each can be shown in a Python, TypeScript or PHP flavor. Everyone on your
                    team can pick their own flavor of pseudocode.
                </p>
            </div>
        </section>

        <section class="split custom">
            <div class="text">
                <h2>Make your own mappings</h2>
                <p>
                    You can customize or extend these mappings by creating your own mapper to match your codebase. In
                    this example, we shorten logging calls.
                </p>
                <p><a href={TRANSFORMS_GUIDE}>How to write a mapping</a></p>
            </div>
            <figure class="panel">
                <figcaption>.capisce/transforms/rust.js</figcaption>
                {@render code_lines(custom.script.trimEnd().split('\n'))}
            </figure>
            <div class="before-after">
                <figure class="panel">
                    <figcaption>Default</figcaption>
                    {@render code_lines(
                        custom.before.map((line) => line.text),
                        1,
                    )}
                </figure>
                <figure class="panel">
                    <figcaption>With your mapping</figcaption>
                    {@render code_lines(
                        custom.after.map((line) => line.text),
                        1,
                    )}
                </figure>
            </div>
        </section>

        <section class="review-section">
            <div class="section-head">
                <h2>A better place to review pull requests</h2>
                <p>
                    You can review PRs in Capisce Hub. Instead of a separate overview page and a /changes page that
                    takes 3s to load, you’re dropped into a unified overview+diff viewer.
                </p>
            </div>
            <ReviewDemo />
            <ul class="shortcuts">
                {#each SHORTCUTS as shortcut (shortcut.label)}
                    <li>
                        <span class="keys">{#each shortcut.keys as key (key)}<kbd>{key}</kbd>{/each}</span>
                        {shortcut.label}
                    </li>
                {/each}
            </ul>
            <p class="caption">
                Press <kbd>j</kbd> or <kbd>k</kbd> to take over the demo, or
                <a use:inertia href="/kierangilliam/capisce/pulls?state=merged">try it on real pull requests</a>.
            </p>
        </section>

        <section class="split">
            <div class="text">
                <h2>Skip the files you don’t need to read</h2>
                <p>
                    Tests, style blocks, lockfiles and generated code can start out viewed and folded away, leaving the
                    changes you need to read.
                </p>
            </div>
            <NoiseDemo />
        </section>

        <section class="split agent">
            <div class="text">
                <h2>Leave comments for your agent</h2>
                <p>
                    Some review notes are between you and your coding agent, and a coworker never needs to see them. Send
                    those to the agent and they stay in Capisce, off the GitHub thread.
                </p>
                <p>
                    Your agent reads them over MCP, makes the change, replies and resolves them. When a comment is for a
                    coworker, post it to GitHub from the same box.
                </p>
            </div>
            <div>
                <figure class="thread">
                    <figcaption><span class="private">Private, for your agent</span> refund.rs, line 16</figcaption>
                    <div class="note">
                        <strong>You</strong>
                        <p>If the email fails here the refund has already gone through. Send it from a job instead.</p>
                    </div>
                    <div class="note">
                        <strong>Agent</strong>
                        <p>
                            Moved it to a <code>SendRefundNotice</code> job that retries three times, and added a test for
                            a failed send.
                        </p>
                    </div>
                </figure>
                <figure class="terminal">
                    <figcaption>Connect Claude Code, or any MCP client</figcaption>
                    <pre><code>claude mcp add --transport http capisce https://hub.capisce.software/api/mcp</code></pre>
                </figure>
            </div>
        </section>

        <section class="split host">
            <div class="text">
                <h2>Host it yourself</h2>
                <p>
                    Capisce Hub is open source. Run it on your own server as one container with SQLite, or point it at
                    Postgres. People sign in with GitHub and see only the repositories they already have access to.
                </p>
                <p><a href={SELF_HOSTING_GUIDE}>Read the self-hosting guide</a></p>
            </div>
            <figure class="terminal">
                <figcaption>Docker</figcaption>
                <pre><code
                        >docker run -p 8080:8080 \
  -v capiscehub_data:/data \
  --env-file .env \
  ghcr.io/kierangilliam/capiscehub:latest</code
                    ></pre>
            </figure>
        </section>

        <footer>
            <p>Or swap <code>github.com</code> for <code>hub.capisce.software</code> in any repository URL.</p>
            {@render sign_in()}
        </footer>
    </main>
</div>

<style>
    .hub-page {
        --paper: #f8fafc;
        --sheet-white: #ffffff;
        --ink: #13203a;
        --hub-muted: #56627a;
        --rule: #d6deea;
        --rail: #cfd8e6;
        --ground: #edf1f7;
        --code-bg: #f1f4f9;
        --hub-accent: #2457d6;
        --edge: #c2cddf;
        --sheet: min(1200px, calc(100vw - 88px));
        --margin: 36px;
        --inset: 48px;
        --serif: 'Libre Baskerville', Baskerville, 'Baskerville Old Face', Georgia, serif;

        min-height: 100vh;
        color: var(--ink);
        font: 15px/1.7 var(--serif);
        background:
            linear-gradient(var(--edge), var(--edge)) calc(50% - var(--sheet) / 2) 0 / 1px 100% no-repeat,
            linear-gradient(var(--edge), var(--edge)) calc(50% + var(--sheet) / 2) 0 / 1px 100% no-repeat,
            linear-gradient(var(--rail), var(--rail)) calc(50% - var(--sheet) / 2 - var(--margin)) 0 / 1px 100% no-repeat,
            linear-gradient(var(--rail), var(--rail)) calc(50% + var(--sheet) / 2 + var(--margin)) 0 / 1px 100% no-repeat,
            linear-gradient(var(--paper), var(--paper)) center / calc(var(--sheet) - 1px) 100% no-repeat,
            repeating-linear-gradient(transparent 0 11px, var(--rail) 11px 12px),
            var(--ground);
    }

    .hub-nav {
        position: sticky;
        top: 0;
        z-index: 20;
        border-bottom: 1px solid var(--rule);
        background: var(--paper);
        font-family: var(--sans);
    }
    .hub-nav-inner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        max-width: var(--sheet);
        height: 56px;
        margin: 0 auto;
        padding: 0 var(--inset);
    }
    .brand {
        color: var(--ink);
        font: 600 16px/1.2 'Geist', var(--sans);
        letter-spacing: -0.02em;
        white-space: nowrap;
    }
    .brand:hover {
        text-decoration: none;
    }
    .nav-right {
        display: flex;
        align-items: center;
        gap: 20px;
    }
    .nav-link {
        color: var(--hub-muted);
        font-size: 13px;
    }
    .button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 36px;
        padding: 0 16px;
        border: 0;
        border-radius: 6px;
        background: var(--ink);
        color: #fff;
        font: 600 13px/1 var(--sans);
        white-space: nowrap;
    }
    .button:hover {
        background: var(--hub-accent);
        text-decoration: none;
    }

    main {
        max-width: var(--sheet);
        margin: 0 auto;
        padding: 0 var(--inset);
    }
    main p {
        margin: 0;
        text-wrap: pretty;
    }
    main p a {
        color: inherit;
        text-decoration: underline;
        text-decoration-color: var(--hub-accent);
        text-decoration-thickness: 1px;
        text-underline-offset: 3px;
    }
    main p a:hover {
        color: var(--hub-accent);
    }
    :focus-visible {
        outline: 2px solid var(--hub-accent);
        outline-offset: 2px;
    }
    p code {
        font: 0.87em var(--mono);
    }
    h1,
    h2 {
        margin: 0;
        font-family: 'Geist', var(--sans);
        font-weight: 600;
        text-wrap: balance;
    }
    h1 {
        max-width: 13em;
        font-size: clamp(36px, 4.6vw, 58px);
        line-height: 1.02;
        letter-spacing: -0.045em;
    }
    h2 {
        font-size: 28px;
        line-height: 1.15;
        letter-spacing: -0.03em;
    }
    figure {
        margin: 0;
    }
    .status {
        margin-top: 24px;
        padding: 8px 12px;
        border: 1px solid #e8d58a;
        border-radius: 6px;
        background: #fff8c5;
        color: #7c4a03;
        font: 13px/1.4 var(--sans);
    }

    .hero {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 340px;
        align-items: end;
        gap: 32px 64px;
        padding: 64px 0 36px;
    }
    .lead {
        max-width: 36em;
        margin-top: 20px;
        font-size: 17px;
    }
    .open-repo {
        font-family: var(--sans);
        font-size: 13px;
    }
    .open-repo label {
        display: block;
        margin-bottom: 8px;
        font-weight: 600;
    }
    .open-repo-row {
        display: flex;
        gap: 8px;
    }
    .open-repo input {
        flex: 1;
        min-width: 0;
        height: 36px;
        padding: 0 10px;
        border: 1px solid var(--edge);
        border-radius: 6px;
        background: var(--sheet-white);
        color: var(--ink);
        font: 13px var(--sans);
    }
    .open-repo-error {
        margin-top: 6px;
        color: var(--danger);
    }
    .examples {
        margin-top: 8px;
        color: var(--hub-muted);
    }

    .caption {
        margin-top: 12px;
        color: var(--hub-muted);
        font: 13px/1.5 var(--sans);
    }
    .facts {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 40px 64px;
        padding: 56px 0 72px;
    }
    .facts p,
    .text p,
    .section-head p {
        margin-top: 14px;
    }

    .split {
        display: grid;
        grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
        gap: 32px 64px;
        margin: 0 calc(var(--inset) * -1);
        padding: 72px var(--inset);
        border-top: 1px solid var(--rule);
    }
    .review-section {
        margin: 0 calc(var(--inset) * -1);
        padding: 72px var(--inset);
        border-top: 1px solid var(--rule);
    }
    .section-head {
        display: grid;
        grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
        gap: 14px 64px;
        margin-bottom: 32px;
    }
    .section-head p {
        margin-top: 0;
    }

    .panel,
    .thread,
    .terminal {
        border: 1px solid var(--edge);
        border-radius: 6px;
        background: var(--sheet-white);
        overflow: hidden;
    }
    figcaption {
        padding: 8px 14px;
        border-bottom: 1px solid var(--rule);
        color: var(--hub-muted);
        font: 12px/1.5 var(--sans);
    }
    pre {
        margin: 0;
        padding: 12px 0;
        overflow-x: auto;
        font: 12px/20px var(--mono);
    }
    pre code {
        display: block;
        width: max-content;
        min-width: 100%;
        font: inherit;
    }
    .line {
        display: block;
        padding: 0 14px;
        white-space: pre;
    }
    .changed {
        background: color-mix(in srgb, var(--hub-accent) 14%, transparent);
    }
    .before-after {
        display: grid;
        grid-column: 1 / -1;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
    }
    .nowrap {
        white-space: nowrap;
    }

    .shortcuts {
        display: grid;
        grid-template-columns: repeat(3, auto);
        justify-content: space-between;
        gap: 12px 32px;
        margin: 24px 0 0;
        padding: 0;
        list-style: none;
        font: 13px/1.5 var(--sans);
    }
    .shortcuts li {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .keys {
        display: inline-flex;
        gap: 4px;
    }
    kbd {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 24px;
        height: 24px;
        padding: 0 6px;
        border: 1px solid var(--edge);
        border-bottom-width: 2px;
        border-radius: 5px;
        background: var(--sheet-white);
        color: var(--ink);
        font: 600 12px var(--sans);
        white-space: nowrap;
    }
    .review-section .caption {
        margin-top: 20px;
    }

    .thread {
        font-family: var(--sans);
        font-size: 14px;
        line-height: 1.5;
    }
    .private {
        margin-right: 8px;
        padding: 2px 8px;
        border-radius: 4px;
        background: #f3e8ff;
        color: #6b21a8;
        font-weight: 600;
    }
    .note {
        padding: 12px 14px;
    }
    .note + .note {
        border-top: 1px solid var(--rule);
    }
    .note p {
        margin-top: 2px;
    }
    .terminal {
        align-self: start;
        border-color: var(--ink);
        background: var(--ink);
        color: #e6ecf8;
    }
    .terminal figcaption {
        border-color: #2c3a58;
        color: #a9b6d0;
    }
    .terminal code {
        padding: 0 14px;
    }
    .thread + .terminal {
        margin-top: 12px;
    }

    footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
        margin: 0 calc(var(--inset) * -1);
        padding: 36px var(--inset) 48px;
        border-top: 1px solid var(--rule);
    }

    @media (max-width: 860px) {
        .hero,
        .facts,
        .split,
        .before-after,
        .section-head {
            grid-template-columns: minmax(0, 1fr);
        }
        .shortcuts {
            grid-template-columns: repeat(2, auto);
        }
    }
    @media (max-width: 720px) {
        /* The ruled sheet and its margin rails need room; on a phone the page is the sheet. */
        .hub-page {
            --sheet: 100vw;
            --margin: 0px;
            --inset: 16px;
        }
        .hero {
            padding: 40px 0 28px;
        }
        .facts {
            padding: 40px 0 48px;
        }
        .split,
        .review-section {
            padding-block: 48px;
        }
        .nav-link {
            display: none;
        }
        h2 {
            font-size: 24px;
        }
    }
    @media (max-width: 520px) {
        .shortcuts {
            grid-template-columns: 1fr;
        }
    }
</style>
