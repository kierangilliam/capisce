<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { onDestroy } from 'svelte';
    import { xsrf_headers } from '@/lib/http';
    import { METHOD_LABELS, remember_merge_method, remembered_merge_method } from '@/lib/merge_method';
    import { fetch_merge_state, pull_api_base, same_stack } from '@/lib/merge_state';
    import { stack_merge_summary } from '@/lib/stack_merge';
    import type {
        GitHubPullDetail,
        MergeMethod,
        PullMergeState,
        PullStack,
        Repository,
        StackMerge,
        StackMergeStepStatus,
    } from '@/lib/types';

    let {
        repository,
        pull,
        stack,
        merge_methods,
        delete_branch_on_merge = false,
        initial_run = null,
        unavailable_reason = null,
        on_fresh_state,
    }: {
        repository: Repository;
        pull: GitHubPullDetail;
        stack: PullStack;
        merge_methods: MergeMethod[];
        delete_branch_on_merge?: boolean;
        initial_run?: StackMerge | null;
        unavailable_reason?: string | null;
        on_fresh_state?: (state: PullMergeState) => void;
    } = $props();

    const CONFIRM_WINDOW_MS = 8000;
    const POLL_MS = 1500;
    // A finished run stays on screen after a reload for this long, so a failure isn't lost.
    const RECENT_RUN_MS = 15 * 60 * 1000;
    const STEP_ICONS: Record<StackMergeStepStatus, string> = {
        pending: '○',
        merging: '◐',
        merged: '✓',
        enqueued: '⧗',
        failed: '✕',
    };

    // svelte-ignore state_referenced_locally
    let method = $state<MergeMethod>(remembered_merge_method(merge_methods));
    // svelte-ignore state_referenced_locally
    let delete_branches = $state(delete_branch_on_merge);
    let confirming = $state(false);
    let starting = $state(false);
    let error = $state<string | null>(null);
    let needs_reload = $state(false);
    // svelte-ignore state_referenced_locally
    let run = $state<StackMerge | null>(visible_initial_run(initial_run));
    let confirm_timer: ReturnType<typeof setTimeout> | null = null;
    let poll_timer: ReturnType<typeof setTimeout> | null = null;

    let chain = $derived(stack.pulls.slice(0, stack.position));
    let summary = $derived(stack_merge_summary(chain, stack.base_branch, method));
    let running = $derived(run !== null && (run.status === 'queued' || run.status === 'running'));
    let disabled_reason = $derived.by(() => {
        if (unavailable_reason) return unavailable_reason;
        if (pull.state !== 'open') return 'This pull request is closed';
        if (chain.some((entry) => entry.draft)) return 'Draft pull requests in the stack can’t be merged';
        if (merge_methods.length === 0) return 'No merge methods are enabled for this repository';
        return null;
    });

    function visible_initial_run(candidate: StackMerge | null): StackMerge | null {
        if (!candidate) return null;
        if (candidate.status === 'queued' || candidate.status === 'running') return candidate;
        const age = Date.now() - new Date(candidate.updated_at).getTime();
        return candidate.status === 'failed' && age < RECENT_RUN_MS ? candidate : null;
    }

    function reset_confirm(): void {
        confirming = false;
        if (confirm_timer) clearTimeout(confirm_timer);
        confirm_timer = null;
    }

    function handle_click(): void {
        if (disabled_reason || starting || running) return;
        if (!confirming) {
            error = null;
            needs_reload = false;
            run = null;
            confirming = true;
            confirm_timer = setTimeout(reset_confirm, CONFIRM_WINDOW_MS);
            void check_fresh();
            return;
        }
        reset_confirm();
        void start();
    }

    async function check_fresh(): Promise<void> {
        const fresh = await fetch_merge_state(repository, pull.number);
        if (!fresh) return;
        on_fresh_state?.(fresh);
        if (confirming && (fresh.head_sha !== pull.head_sha || (fresh.stack !== undefined && !same_stack(stack, fresh.stack)))) {
            reset_confirm();
            error = 'The stack changed on GitHub since this page loaded. Reload to review it before merging.';
            needs_reload = true;
        }
    }

    function choose_method(next: MergeMethod): void {
        method = next;
        remember_merge_method(next);
        extend_confirm();
    }

    function extend_confirm(): void {
        if (!confirming) return;
        if (confirm_timer) clearTimeout(confirm_timer);
        confirm_timer = setTimeout(reset_confirm, CONFIRM_WINDOW_MS);
    }

    async function start(): Promise<void> {
        starting = true;
        error = null;
        try {
            const response = await fetch(`${pull_api_base(repository, pull.number)}/stack-merge`, {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({
                    merge_method: method,
                    delete_branches,
                    pulls: chain.map((entry) => ({ number: entry.number, head_sha: entry.head_sha })),
                }),
            });
            const body = (await response.json().catch(() => null)) as
                | (StackMerge & { message?: string; stack_merge?: StackMerge })
                | null;
            if (!response.ok || !body) {
                error = body?.message ?? `Stack merge failed (${response.status})`;
                // Another stack merge is still running: follow its progress rather than offering a reload.
                if (body?.stack_merge) {
                    track(body.stack_merge);
                    return;
                }
                needs_reload = response.status === 409;
                return;
            }
            track(body);
        } catch {
            error = 'Stack merge failed: network error';
        } finally {
            starting = false;
        }
    }

    function track(next: StackMerge): void {
        run = next;
        if (poll_timer) clearTimeout(poll_timer);
        poll_timer = null;
        if (next.status === 'queued' || next.status === 'running') {
            poll_timer = setTimeout(() => void poll(next.id), POLL_MS);
            return;
        }
        // A finished run replaces any "still running" notice from following someone else's run.
        error = null;
        if (next.status !== 'failed') {
            router.reload();
        }
    }

    async function poll(id: number): Promise<void> {
        try {
            const response = await fetch(`/api/stack-merges/${id}`, { headers: { accept: 'application/json' } });
            if (response.ok) {
                track((await response.json()) as StackMerge);
                return;
            }
        } catch {
            // Keep polling through a dropped request; the job keeps running server-side.
        }
        poll_timer = setTimeout(() => void poll(id), POLL_MS * 2);
    }

    $effect(() => {
        const current = run;
        if (current && (current.status === 'queued' || current.status === 'running') && !poll_timer) {
            poll_timer = setTimeout(() => void poll(current.id), POLL_MS);
        }
    });

    onDestroy(() => {
        reset_confirm();
        if (poll_timer) clearTimeout(poll_timer);
    });
</script>

<div class="stack-merge">
    <button
        type="button"
        class="stack-merge-btn"
        class:confirming
        disabled={Boolean(disabled_reason) || starting || running}
        title={disabled_reason ?? (confirming ? 'Click again to start' : `Merge stack up to here: ${summary}`)}
        aria-label="Merge stack up to here"
        onclick={handle_click}
    >
        {#if running}
            Merging stack…
        {:else if starting}
            Starting…
        {:else if confirming}
            Confirm
        {:else}
            Merge stack
        {/if}
    </button>

    {#if confirming}
        <div class="stack-merge-panel" role="dialog" aria-label="Confirm stack merge">
            <p class="summary">{summary}</p>
            <ol class="steps">
                {#each chain as entry (entry.number)}
                    <li><span class="num">#{entry.number}</span> {entry.title}</li>
                {/each}
            </ol>
            <div class="options">
                {#if merge_methods.length > 1}
                    <select
                        aria-label="Stack merge method"
                        value={method}
                        onchange={(e) => choose_method((e.currentTarget as HTMLSelectElement).value as MergeMethod)}
                    >
                        {#each merge_methods as option (option)}
                            <option value={option}>{METHOD_LABELS[option]}</option>
                        {/each}
                    </select>
                {/if}
                <label>
                    <input type="checkbox" bind:checked={delete_branches} onchange={extend_confirm} />
                    Delete merged branches
                </label>
            </div>
            <p class="hint">Click <strong>Confirm</strong> again to start. It stops at the first PR that can’t merge.</p>
        </div>
    {:else if run || error}
        <div class="stack-merge-panel" role="status">
            {#if run}
                <p class="summary">
                    {#if run.status === 'merged'}
                        Merged {run.steps.length} PRs into <code>{run.base_branch}</code>.
                    {:else if run.status === 'enqueued'}
                        Added to <code>{run.base_branch}</code>’s merge queue.
                    {:else if run.status === 'failed'}
                        Stack merge stopped.
                    {:else}
                        Merging {run.steps.length} PRs into <code>{run.base_branch}</code>…
                    {/if}
                </p>
                <ol class="steps">
                    {#each run.steps as step (step.number)}
                        <li class="step {step.status}">
                            <span class="icon" aria-hidden="true">{STEP_ICONS[step.status]}</span>
                            <span class="num">#{step.number}</span>
                            {step.title}
                        </li>
                    {/each}
                </ol>
                {#if run.message}
                    <p class="message" role="alert">{run.message}</p>
                {/if}
            {/if}
            {#if error}
                <p class="message" role="alert">{error}</p>
            {/if}
            {#if !running}
                <div class="actions">
                    {#if needs_reload || run?.status === 'failed'}
                        <button type="button" class="link-btn" onclick={() => router.reload()}>Reload</button>
                    {/if}
                    <button
                        type="button"
                        class="link-btn"
                        onclick={() => {
                            run = null;
                            error = null;
                        }}
                    >
                        Dismiss
                    </button>
                </div>
            {/if}
        </div>
    {/if}
</div>

<style>
    .stack-merge {
        position: relative;
        display: inline-flex;
        flex-shrink: 0;
    }
    .stack-merge-btn {
        height: 28px;
        padding: 0 10px;
        border: 1px solid #d8b4fe;
        border-radius: var(--radius);
        background: #faf5ff;
        color: #7e22ce;
        font: inherit;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
    }
    .stack-merge-btn:hover:not(:disabled) {
        filter: brightness(0.96);
    }
    .stack-merge-btn.confirming {
        border-color: transparent;
        background: var(--attention);
        color: #fff;
    }
    .stack-merge-btn:disabled {
        background: var(--surface-muted);
        border-color: var(--border);
        color: var(--muted);
        cursor: not-allowed;
    }
    .stack-merge-panel {
        position: absolute;
        top: calc(100% + 6px);
        right: 0;
        z-index: 60;
        width: 340px;
        padding: 10px 12px;
        border: 1px solid var(--border);
        border-radius: 10px;
        background: var(--surface);
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
        font-size: 12.5px;
        color: var(--text);
    }
    .summary {
        margin: 0 0 8px;
        font-weight: 600;
    }
    .steps {
        margin: 0 0 8px;
        padding: 0;
        list-style: none;
    }
    .steps li {
        display: flex;
        gap: 6px;
        align-items: baseline;
        padding: 2px 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .num {
        font-family: var(--mono);
        color: var(--muted);
    }
    .icon {
        width: 12px;
        text-align: center;
    }
    .step.merged .icon {
        color: var(--open);
    }
    .step.merging .icon,
    .step.enqueued .icon {
        color: var(--attention);
    }
    .step.failed .icon,
    .step.failed .num {
        color: var(--danger);
    }
    .options {
        display: flex;
        align-items: center;
        gap: 12px;
        margin-bottom: 6px;
    }
    .options select {
        height: 24px;
        font: inherit;
        font-size: 12px;
    }
    .options label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }
    .hint {
        margin: 0;
        color: var(--muted);
        font-size: 11.5px;
    }
    .message {
        margin: 0 0 6px;
        color: var(--danger);
    }
    .actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
    }
    .link-btn {
        border: none;
        background: none;
        color: var(--accent);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
        padding: 0;
    }
</style>
