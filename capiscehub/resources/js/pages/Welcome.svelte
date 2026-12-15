<script lang="ts">
    import { inertia, router } from '@inertiajs/svelte';
    import type { User } from '@/lib/types';

    let { status, user }: { status?: string | null; user?: User | null } = $props();

    let repo_input = $state('');
    let repo_error = $state('');

    let demo_show_raw = $state(false);
    let demo_files = $state([
        { path: 'README.md', read: true, changed: false, auto: false },
        { path: 'sys/kern/src/task.rs', read: true, changed: true, auto: false },
        { path: 'sys/kern/src/syscall.rs', read: false, changed: false, auto: false },
        { path: 'Cargo.lock', read: true, changed: false, auto: true },
    ]);

    let demo_read_count = $derived(demo_files.filter((file) => file.read && !file.changed).length);
    let demo_percent = $derived(Math.round((demo_read_count / demo_files.length) * 100));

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

    const SETUP_PROMPT =
        'Set me up with Capisce Hub using the capisce:hub skill from github.com/kierangilliam/capisce. Install the capisce skills to my local skills directory first.';
    let copy_label = $state<'Copy' | 'Copied' | 'Couldn’t copy'>('Copy');
    let copy_reset: ReturnType<typeof setTimeout> | undefined;

    async function copy_setup_prompt() {
        try {
            await navigator.clipboard.writeText(SETUP_PROMPT);
            copy_label = 'Copied';
        } catch {
            copy_label = 'Couldn’t copy';
        }
        clearTimeout(copy_reset);
        copy_reset = setTimeout(() => (copy_label = 'Copy'), 1600);
    }

    function toggle_demo_file(index: number) {
        demo_files = demo_files.map((file, current) => {
            if (current !== index || file.auto) return file;
            return { ...file, read: !file.read, changed: false };
        });
    }
</script>

<svelte:head>
    <title>Capisce Hub</title>
</svelte:head>

<div class="hub-page">
    <header class="hub-nav">
        <div class="hub-nav-inner">
            <a use:inertia href="/" class="brand">Capisce Hub</a>
            <div class="nav-right">
                <a href="https://capisce.software" class="nav-link">capisce.software</a>
                {#if user}
                    <a use:inertia href="/repositories" class="nav-cta">Go to console</a>
                {:else}
                    <a href="/auth/github/redirect" class="nav-cta">Sign in / Sign up</a>
                {/if}
            </div>
        </div>
    </header>

    <main class="document">
        {#if status}
            <p class="status">{status}</p>
        {/if}

        <p class="lead">
            <a href="https://capisce.software">Capisce</a> Hub is a hosted code and pull request reader built for
            understanding a codebase—with instant IDE browsing on <code>main</code>, custom
            <code>.capisce/</code> views, comprehension tracking, and private notes for your coding agents.
        </p>

        <form class="open-repo" onsubmit={open_public_repo}>
            <span class="panel-label">Open any public repository</span>
            <div class="open-repo-row">
                <span class="url-prefix">hub.capisce.software/</span>
                <input
                    type="text"
                    placeholder="oxidecomputer/hubris"
                    aria-label="GitHub repository owner and name or URL"
                    bind:value={repo_input}
                />
                <button type="submit">Open</button>
            </div>
            {#if repo_error}
                <p class="open-repo-error">{repo_error}</p>
            {/if}
            <div class="examples">
                Try:
                <a use:inertia href="/oxidecomputer/hubris">oxidecomputer/hubris</a>
                ·
                <a use:inertia href="/kierangilliam/capisce">kierangilliam/capisce</a>
            </div>
        </form>

        <div class="setup-prompt">
            <span class="panel-label">Set it up with your agent</span>
            <button
                type="button"
                class="setup-prompt-copy"
                class:copied={copy_label !== 'Copy'}
                title="Copy to clipboard"
                aria-label="Copy the setup prompt"
                onclick={() => void copy_setup_prompt()}
            >
                <code>{SETUP_PROMPT}</code>
                <span class="copy-label" aria-live="polite">{copy_label}</span>
            </button>
            <p class="setup-prompt-note">
                Paste it into Claude Code or another coding agent. It connects the MCP, sets your preferences, and
                walks you through self-hosting if you'd rather run your own.
            </p>
        </div>

        <p class="section-heading"><strong>Drop into any repository</strong></p>
        <p>
            Replace <code>github.com</code> with <code>hub.capisce.software</code> on any public repository. You land
            straight in an IDE view on the default branch, opened to the rendered <code>README.md</code>, with the
            repository’s open pull requests one click away in the top right.
        </p>

        <figure class="wide-panel">
            <div class="panel-bar">
                <span class="panel-bar-title">hub.capisce.software/oxidecomputer/hubris</span>
                <span class="panel-bar-actions">
                    <span class="chip">main</span>
                    <a use:inertia href="/oxidecomputer/hubris/pulls" class="chip accent">Pull requests</a>
                </span>
            </div>
            <div class="mini-ide">
                <div class="mini-tree">
                    <div class="tree-item active">README.md</div>
                    <div class="tree-item">sys/kern/src/task.rs</div>
                    <div class="tree-item">sys/kern/src/syscall.rs</div>
                    <div class="tree-item muted">Cargo.lock</div>
                </div>
                <div class="mini-doc">
                    <div class="mini-doc-title">Hubris</div>
                    <p>
                        A microcontroller operating system designed for deeply-embedded systems with reliability
                        requirements.
                    </p>
                    <p class="mini-doc-muted">
                        Click any file in the explorer to open a tab, or click <strong>Pull requests</strong> in the
                        upper right to inspect open work.
                    </p>
                </div>
            </div>
        </figure>

        <p class="section-heading"><strong>Comprehension across <code>main</code></strong></p>
        <p>
            Most code review tools forget what you read as soon as a pull request merges. Capisce Hub tracks which
            files you have read on <code>main</code>, flags files that changed since you last read them, and lets
            <code>.capisce/config.toml</code> mark lockfiles and generated code viewed automatically.
        </p>

        <figure class="wide-panel">
            <div class="panel-bar">
                <span class="panel-bar-title">Comprehension · main</span>
                <span class="panel-bar-title"><strong>{demo_percent}%</strong> ({demo_read_count}/{demo_files.length})</span>
            </div>
            <div class="demo-list">
                {#each demo_files as file, index (file.path)}
                    <button
                        type="button"
                        class="demo-file"
                        class:is-read={file.read && !file.changed}
                        onclick={() => toggle_demo_file(index)}
                    >
                        <input
                            type="checkbox"
                            checked={file.read && !file.changed}
                            disabled={file.auto}
                            tabindex="-1"
                        />
                        <span class="demo-path">{file.path}</span>
                        {#if file.auto}
                            <span class="demo-tag">auto-viewed</span>
                        {:else if file.changed}
                            <span class="demo-tag warn">changed since read</span>
                        {:else if file.read}
                            <span class="demo-tag ok">read</span>
                        {:else}
                            <span class="demo-tag">unread</span>
                        {/if}
                    </button>
                {/each}
            </div>
        </figure>

        <p class="section-heading"><strong>Custom <code>.capisce/</code> transforms</strong></p>
        <p>
            Repositories can ship small JavaScript transforms in <code>.capisce/</code> to compress boilerplate into
            readable pseudo-code. Each transform runs inside an isolated sandbox, and you can toggle back to the raw
            source at any time.
        </p>

        <figure class="wide-panel">
            <div class="panel-bar">
                <span class="panel-bar-title">
                    {demo_show_raw ? 'Raw Rust · instances.rs' : 'Pseudocode · instances.rs (.capisce transform)'}
                </span>
                <button type="button" class="chip button" onclick={() => (demo_show_raw = !demo_show_raw)}>
                    {demo_show_raw ? 'Show Pseudocode' : 'Show Raw'}
                </button>
            </div>
            {#if demo_show_raw}
                <pre class="demo-code"><code>pub async fn create_instance(
    State(store): State&lt;Arc&lt;Mutex&lt;Store&gt;&gt;&gt;,
    Path(project): Path&lt;String&gt;,
    Json(req): Json&lt;NewInstance&gt;,
) -&gt; Result&lt;Json&lt;Instance&gt;, ApiError&gt; &#123;
    let mut guard = store.lock().map_err(|_| ApiError::Internal)?;
    guard.check_quota(&amp;project, req.vcpus)?;
    let instance = guard.insert_instance(&amp;project, req)?;
    Ok(Json(instance))
&#125;</code></pre>
            {:else}
                <pre class="demo-code"><code>fn create_instance(project, req):
    lock store
    check_quota(project, req.vcpus)
    return insert_instance(project, req)</code></pre>
            {/if}
        </figure>

        <p class="section-heading"><strong>Private agent comments &amp; MCP</strong></p>
        <p>
            Click any line to leave a private note for your coding agent without posting noisy comments on GitHub.
            Point your agent at Capisce Hub’s built-in MCP endpoint so it can fetch your open notes, reply, and resolve
            them as it updates the branch.
        </p>

        <figure class="wide-panel">
            <div class="panel-bar">
                <span class="panel-bar-title">Private note · sys/kern/src/task.rs:42</span>
                <span class="panel-bar-title">MCP · POST /api/mcp</span>
            </div>
            <div class="demo-comment-wrap">
                <div class="demo-comment">
                    <span class="demo-badge">Private note</span>
                    <p>Can we split the priority check into a helper so the scheduler loop stays flat?</p>
                </div>
                <div class="demo-comment agent">
                    <span class="demo-badge">Agent</span>
                    <p>Extracted <code>select_runnable_task</code> and kept the fast path allocation-free.</p>
                </div>
            </div>
        </figure>

        <div class="footer-cta">
            {#if user}
                <a use:inertia href="/repositories" class="nav-cta">Go to console</a>
            {:else}
                <a href="/auth/github/redirect" class="nav-cta">Sign in with GitHub</a>
            {/if}
            <a href="https://github.com/kierangilliam/capisce" class="footer-link">Source on GitHub</a>
        </div>
    </main>
</div>

<style>
    .hub-page {
        --paper: #f8fafc;
        --ink: #13203a;
        --hub-muted: #5f6b80;
        --rule: #d6deea;
        --rail: #cfd8e6;
        --ground: #edf1f7;
        --code-bg: #f1f4f9;
        --hub-accent: #2457d6;
        --raised: #eff3f8;
        --edge: #c2cddf;
        --sheet: min(1160px, calc(100vw - 88px));
        --margin: 36px;
        --serif: "Libre Baskerville", Baskerville, "Baskerville Old Face", Georgia, serif;

        min-height: 100vh;
        color: var(--ink);
        font: 15.5px/1.6 var(--serif);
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
        background: rgba(248, 250, 252, 0.92);
        backdrop-filter: blur(8px);
        font-family: var(--sans);
    }
    .hub-nav-inner {
        max-width: var(--sheet);
        margin: 0 auto;
        height: 54px;
        padding: 0 20px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
    }
    .brand {
        font: 600 15px/1.2 'Geist', var(--sans);
        letter-spacing: -0.02em;
        color: var(--ink);
        text-decoration: none;
    }
    .nav-right {
        display: flex;
        align-items: center;
        gap: 16px;
    }
    .nav-link {
        font-size: 13px;
        color: var(--hub-muted);
    }
    .nav-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 32px;
        padding: 0 14px;
        border-radius: 4px;
        background: var(--ink);
        color: #fff;
        font: 600 13px/1 var(--sans);
        text-decoration: none;
    }
    .nav-cta:hover {
        background: var(--hub-accent);
        text-decoration: none;
    }

    .document {
        max-width: 700px;
        margin: 0 auto;
        padding: 48px 20px 88px;
    }
    .lead {
        font-size: 17px;
        margin: 0 0 24px;
    }
    .document p {
        margin: 0 0 0.9em;
    }
    .document a:not(.nav-cta):not(.chip) {
        color: inherit;
        text-decoration: underline;
        text-underline-offset: 2px;
        text-decoration-thickness: 1px;
    }
    .document code {
        font: 0.84em var(--mono);
    }
    .status {
        padding: 8px 12px;
        margin-bottom: 20px;
        border: 1px solid var(--rule);
        background: #fff8c5;
        color: #7c4a03;
        font: 13px/1.4 var(--sans);
    }

    .open-repo {
        margin: 24px 0 36px;
        border: 1px solid var(--rule);
        background: var(--paper);
    }
    .panel-label {
        display: block;
        padding: 6px 12px;
        background: var(--raised);
        border-bottom: 1px solid var(--rule);
        color: var(--hub-muted);
        font: 500 11px/1.4 var(--mono);
        letter-spacing: 0.08em;
        text-transform: uppercase;
    }
    .open-repo-row {
        display: flex;
        align-items: center;
        gap: 0;
        padding: 10px 12px;
        font-family: var(--mono);
    }
    .url-prefix {
        font-size: 13px;
        color: var(--hub-muted);
        white-space: nowrap;
    }
    .open-repo-row input {
        flex: 1;
        min-width: 0;
        height: 32px;
        padding: 0 8px;
        border: none;
        border-bottom: 1px solid var(--rule);
        background: transparent;
        font: 13px var(--mono);
        color: var(--ink);
        outline: none;
    }
    .open-repo-row input:focus {
        border-bottom-color: var(--hub-accent);
    }
    .open-repo-row button {
        margin-left: 10px;
        height: 32px;
        padding: 0 14px;
        border: 1px solid var(--ink);
        border-radius: 3px;
        background: var(--ink);
        color: #fff;
        font: 600 12px var(--sans);
    }
    .open-repo-row button:hover {
        background: var(--hub-accent);
        border-color: var(--hub-accent);
    }
    .open-repo-error {
        margin: 0;
        padding: 0 12px 8px;
        color: var(--danger);
        font: 12px var(--sans);
    }
    .setup-prompt {
        margin: -12px 0 36px;
        border: 1px solid var(--rule);
        background: var(--paper);
    }
    .setup-prompt-copy {
        position: relative;
        display: block;
        width: 100%;
        padding: 12px 84px 12px 12px;
        border: none;
        border-bottom: 1px solid var(--rule);
        background: var(--code-bg);
        text-align: left;
        cursor: pointer;
        transition: box-shadow 0.15s;
    }
    .setup-prompt-copy:hover,
    .setup-prompt-copy:focus-visible {
        box-shadow: inset 0 0 0 1px var(--hub-accent);
        outline: none;
    }
    .setup-prompt-copy code {
        display: block;
        color: var(--ink);
        font: 13px/1.55 var(--mono);
        white-space: pre-wrap;
    }
    .copy-label {
        position: absolute;
        top: 50%;
        right: 12px;
        transform: translateY(-50%);
        padding: 1px 7px;
        border: 1px solid var(--rule);
        border-radius: 2px;
        background: var(--paper);
        color: var(--hub-muted);
        font: 500 10.5px/1.5 var(--mono);
        letter-spacing: 0.08em;
        text-transform: uppercase;
    }
    .setup-prompt-copy:hover .copy-label,
    .setup-prompt-copy.copied .copy-label {
        color: var(--hub-accent);
        border-color: var(--hub-accent);
    }
    .document .setup-prompt-note {
        margin: 0;
        padding: 8px 12px;
        color: var(--hub-muted);
        font: 12px/1.5 var(--sans);
    }
    .examples {
        padding: 8px 12px;
        border-top: 1px solid var(--rule);
        background: var(--code-bg);
        font: 12px var(--mono);
        color: var(--hub-muted);
    }

    .section-heading {
        margin-top: 36px;
        margin-bottom: 8px;
    }
    .section-heading strong {
        font: 600 1.35em/1.3 'Geist', system-ui, -apple-system, 'Segoe UI', sans-serif;
        letter-spacing: -0.02em;
    }

    .wide-panel {
        width: min(860px, calc(100vw - 32px));
        margin: 16px 0 32px 50%;
        transform: translateX(-50%);
        border: 1px solid var(--rule);
        background: var(--paper);
        box-shadow: 0 1px 0 rgb(19 32 58 / 0.06), 0 10px 28px -14px rgb(19 32 58 / 0.25);
    }
    .panel-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 7px 12px;
        background: var(--raised);
        border-bottom: 1px solid var(--rule);
        font: 500 11px/1.4 var(--mono);
        color: var(--hub-muted);
    }
    .panel-bar-actions {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .chip {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border: 1px solid var(--rule);
        border-radius: 2em;
        background: var(--paper);
        color: var(--ink);
        font: 500 11px/1.4 var(--mono);
        text-decoration: none;
    }
    .chip.accent {
        border-color: #93b4f8;
        background: #e8f0fe;
        color: var(--hub-accent);
    }
    .chip.button {
        cursor: pointer;
    }

    .mini-ide {
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        font-family: var(--sans);
    }
    .mini-tree {
        padding: 10px;
        border-right: 1px solid var(--rule);
        background: var(--code-bg);
        font: 12px/1.8 var(--mono);
    }
    .tree-item {
        padding: 2px 8px;
        border-radius: 3px;
        color: var(--ink);
    }
    .tree-item.active {
        background: var(--paper);
        box-shadow: inset 3px 0 0 var(--hub-accent);
        font-weight: 600;
    }
    .tree-item.muted {
        color: var(--hub-muted);
    }
    .mini-doc {
        padding: 18px 22px;
        font-size: 14px;
        line-height: 1.55;
    }
    .mini-doc-title {
        font-size: 19px;
        font-weight: 700;
        padding-bottom: 6px;
        margin-bottom: 10px;
        border-bottom: 1px solid var(--rule);
    }
    .mini-doc-muted {
        color: var(--hub-muted);
        font-size: 13px;
    }

    .demo-list {
        display: flex;
        flex-direction: column;
    }
    .demo-file {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 10px 14px;
        border: none;
        border-bottom: 1px solid var(--rule);
        background: var(--paper);
        text-align: left;
        font: 13px var(--mono);
        color: var(--ink);
    }
    .demo-file:last-child { border-bottom: none; }
    .demo-file:hover { background: var(--code-bg); }
    .demo-file.is-read .demo-path { color: var(--hub-muted); }
    .demo-path { flex: 1; }
    .demo-tag {
        padding: 1px 8px;
        border-radius: 2em;
        background: var(--code-bg);
        color: var(--hub-muted);
        font-size: 11px;
    }
    .demo-tag.ok { background: #dafbe1; color: #1a7f37; }
    .demo-tag.warn { background: #fff8c5; color: #9a6700; }

    .demo-code {
        margin: 0;
        padding: 16px 18px;
        overflow-x: auto;
        background: var(--code-bg);
        font: 12.5px/1.55 var(--mono);
        color: var(--ink);
    }

    .demo-comment-wrap {
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        background: var(--code-bg);
        font-family: var(--sans);
    }
    .demo-comment {
        padding: 10px 12px;
        border: 1px solid var(--rule);
        border-radius: 4px;
        background: var(--paper);
        font-size: 13.5px;
    }
    .demo-comment.agent {
        margin-left: 24px;
        border-left: 3px solid var(--hub-accent);
    }
    .demo-comment p {
        margin: 6px 0 0;
    }
    .demo-badge {
        display: inline-block;
        padding: 1px 7px;
        border-radius: 2em;
        background: #e8f0fe;
        color: var(--hub-accent);
        font: 600 11px/1.4 var(--sans);
    }

    .footer-cta {
        margin-top: 40px;
        padding-top: 24px;
        border-top: 1px solid var(--rule);
        display: flex;
        align-items: center;
        gap: 18px;
        font-family: var(--sans);
    }
    .footer-link {
        font-size: 13px;
        color: var(--hub-muted);
    }

    .brand,
    .nav-cta,
    .chip {
        white-space: nowrap;
    }
    .panel-bar-title {
        min-width: 0;
    }
    .panel-bar-actions {
        flex-shrink: 0;
    }

    @media (max-width: 720px) {
        /* The ruled sheet and its margin rails need room; on a phone the page is the sheet. */
        .hub-page {
            --sheet: 100vw;
            --margin: 0px;
        }
        .document {
            padding: 32px 16px 64px;
        }
        .hub-nav-inner {
            padding: 0 16px;
            gap: 12px;
        }
        .nav-right {
            gap: 12px;
        }
        .wide-panel {
            width: calc(100vw - 24px);
        }
        .panel-bar {
            flex-wrap: wrap;
            row-gap: 6px;
        }
        .panel-bar-title {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .mini-ide { grid-template-columns: 1fr; }
        .mini-tree { border-right: none; border-bottom: 1px solid var(--rule); }
        .mini-doc { padding: 14px 16px; }
        .url-prefix { display: none; }
        .demo-comment.agent { margin-left: 12px; }
        .footer-cta { flex-wrap: wrap; }
    }
    @media (max-width: 420px) {
        .nav-link { display: none; }
    }
</style>
