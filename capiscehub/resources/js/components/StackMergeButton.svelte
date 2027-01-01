<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { onDestroy } from 'svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import Popover from '@/components/focus/Popover.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import Spinner from '@/components/focus/Spinner.svelte';
    import { xsrf_headers } from '@/lib/http';
    import { METHOD_LABELS, remember_merge_method, remembered_merge_method } from '@/lib/merge_method';
    import { fetch_merge_state, pull_api_base, same_stack } from '@/lib/merge_state';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { stack_merge_summary } from '@/lib/stack_merge';
    import { viewport } from '@/lib/viewport.svelte';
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

    const POLL_MS = 1000;
    // A finished run stays on screen after a reload for this long, so a failure isn't lost.
    const RECENT_RUN_MS = 15 * 60 * 1000;
    const STEP_LABELS: Record<StackMergeStepStatus, string> = {
        pending: 'Waiting',
        merging: 'Merging',
        merged: 'Merged',
        enqueued: 'In merge queue',
        failed: 'Failed',
    };

    // svelte-ignore state_referenced_locally
    let method = $state<MergeMethod>(remembered_merge_method(merge_methods));
    // svelte-ignore state_referenced_locally
    let delete_branches = $state(delete_branch_on_merge);
    let confirming = $state(false);
    // svelte-ignore state_referenced_locally
    let panel_open = $state(false);
    let anchor = $state<HTMLButtonElement | null>(null);
    let elapsed = $state(0);
    let elapsed_timer: ReturnType<typeof setInterval> | null = null;
    let starting = $state(false);
    let error = $state<string | null>(null);
    let needs_reload = $state(false);
    // svelte-ignore state_referenced_locally
    let run = $state<StackMerge | null>(visible_initial_run(initial_run));
    let poll_timer: ReturnType<typeof setTimeout> | null = null;

    let chain = $derived(stack.pulls.slice(0, stack.position));
    let summary = $derived(stack_merge_summary(chain, stack.base_branch, method));
    let running = $derived(run !== null && (run.status === 'queued' || run.status === 'running'));
    let done_steps = $derived(run ? run.steps.filter((step) => step.status === 'merged' || step.status === 'enqueued').length : 0);
    let disabled_reason = $derived.by(() => {
        if (unavailable_reason) return unavailable_reason;
        if (pull.state !== 'open') return 'This pull request is closed';
        if (chain.some((entry) => entry.draft)) return 'Draft pull requests in the stack can’t be merged';
        if (merge_methods.length === 0) return 'No merge methods are enabled for this repository';
        return null;
    });

    // Phones have no tooltip: a blocked Merge still opens there, to say why.
    let blocked = $derived(viewport.compact ? disabled_reason : null);

    function visible_initial_run(candidate: StackMerge | null): StackMerge | null {
        if (!candidate) return null;
        if (candidate.status === 'queued' || candidate.status === 'running') return candidate;
        const age = Date.now() - new Date(candidate.updated_at).getTime();
        return candidate.status === 'failed' && age < RECENT_RUN_MS ? candidate : null;
    }

    function reset_confirm(): void {
        confirming = false;
    }

    /** Cmd/Ctrl+M: the first press opens the confirmation, the second starts the run. */
    export function press_shortcut(): boolean {
        if (running || starting || (disabled_reason && !blocked && !run)) return false;
        if (!panel_open) {
            handle_click();
            return true;
        }
        if (confirming && !needs_reload && !disabled_reason) void start();
        return true;
    }

    // Opens the panel: a confirmation before a run, the run's progress during and after one.
    function handle_click(): void {
        if (disabled_reason && !blocked && !run) return;
        panel_open = !panel_open;
        if (!panel_open || starting || running || run || blocked) return;
        error = null;
        needs_reload = false;
        confirming = true;
        void check_fresh();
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
    }

    async function start(): Promise<void> {
        confirming = false;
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
        panel_open = true;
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

    // A visible clock keeps a long merge from looking stuck.
    $effect(() => {
        if (!running && !starting) return;
        const started = Date.now();
        elapsed = 0;
        elapsed_timer = setInterval(() => (elapsed = Math.round((Date.now() - started) / 1000)), 1000);
        return () => {
            if (elapsed_timer) clearInterval(elapsed_timer);
            elapsed_timer = null;
        };
    });

    $effect(() => {
        const current = run;
        if (current && (current.status === 'queued' || current.status === 'running') && !poll_timer) {
            poll_timer = setTimeout(() => void poll(current.id), POLL_MS);
        }
    });

    onDestroy(() => {
        if (poll_timer) clearTimeout(poll_timer);
    });
</script>

<button
    bind:this={anchor}
    type="button"
    class="stack-merge-btn"
    class:open={panel_open}
    class:running={running || starting}
    class:blocked={Boolean(disabled_reason) && !run}
    disabled={Boolean(disabled_reason) && !blocked && !run}
    title={disabled_reason ?? `Merge stack up to here: ${summary} (${shortcut_label('safe+m')}, twice)`}
    aria-haspopup="dialog"
    aria-expanded={panel_open}
    onclick={handle_click}
>
    {#if running}
        <Spinner size={13} /> Merging stack {Math.min(done_steps + 1, run?.steps.length ?? 1)}/{run?.steps.length}
    {:else if starting}
        <Spinner size={13} /> Starting…
    {:else if run?.status === 'failed'}
        <Icon name="warn" size={15} /> Stack merge stopped
    {:else}
        <Icon name="layers" size={15} /> Merge stack
    {/if}
    {#if !panel_open && !running && !starting}<ShortcutHint combo="safe+m" placement="bottom" />{/if}
</button>

<Popover {anchor} bind:open={panel_open} label={run ? 'Stack merge progress' : 'Merge stack'} width={380}>
    <div class="sp">
        {#if running || starting}
            <div class="sp-bar" aria-hidden="true">
                <div style="width: {run ? Math.max(6, (done_steps / run.steps.length) * 100) : 6}%"></div>
            </div>
        {/if}
        {#if run}
            <div class="sp-head">
                <strong>
                    {#if run.status === 'merged'}
                        Merged {run.steps.length} PRs into <code>{run.base_branch}</code>
                    {:else if run.status === 'enqueued'}
                        Added to <code>{run.base_branch}</code>’s merge queue
                    {:else if run.status === 'failed'}
                        Stack merge stopped
                    {:else}
                        Merging {run.steps.length} PRs into <code>{run.base_branch}</code>
                    {/if}
                </strong>
                {#if running}<small>{done_steps} of {run.steps.length} done · {elapsed}s</small>{/if}
            </div>
            <ol class="sp-steps">
                {#each run.steps as step (step.number)}
                    <li class="sp-step {step.status}">
                        <span class="sp-icon" title={STEP_LABELS[step.status]}>
                            {#if step.status === 'merging'}
                                <Spinner size={14} label="Merging" />
                            {:else if step.status === 'merged'}
                                <Icon name="check" size={14} />
                            {:else if step.status === 'failed'}
                                <Icon name="x" size={14} />
                            {:else if step.status === 'enqueued'}
                                <Icon name="clock" size={14} />
                            {/if}
                        </span>
                        <span class="sp-title"><span class="num">#{step.number}</span> {step.title}</span>
                        <span class="sp-state">{STEP_LABELS[step.status]}</span>
                    </li>
                {/each}
            </ol>
            {#if run.message}
                <p class="sp-error" role="alert">{run.message}</p>
            {/if}
        {:else}
            <div class="sp-head">
                <strong>Merge {chain.length} PRs into <code>{stack.base_branch}</code></strong>
                <small>Bottom first, stopping at the first one that can’t merge</small>
            </div>
            <ol class="sp-steps">
                {#each chain as entry, index (entry.number)}
                    <li class="sp-step plan">
                        <span class="sp-icon">{index + 1}</span>
                        <span class="sp-title"><span class="num">#{entry.number}</span> {entry.title}</span>
                    </li>
                {/each}
            </ol>
            {#if blocked}
                <p class="sp-blocked">{blocked}.</p>
            {:else}
            {#if merge_methods.length > 1}
                <div class="sp-seg" role="radiogroup" aria-label="Stack merge method">
                    {#each merge_methods as option (option)}
                        <button
                            type="button"
                            role="radio"
                            aria-checked={method === option}
                            class:on={method === option}
                            disabled={starting}
                            onclick={() => choose_method(option)}
                        >
                            {METHOD_LABELS[option].replace(' and merge', '')}
                        </button>
                    {/each}
                </div>
            {/if}
            <label class="sp-check">
                <input type="checkbox" bind:checked={delete_branches} />
                Delete merged branches
            </label>
            {/if}
        {/if}
        {#if error}
            <p class="sp-error" role="alert">{error}</p>
        {/if}
        <div class="sp-actions">
            {#if running || starting}
                <p class="sp-foot" aria-live="polite">
                    {starting ? 'Starting the merge…' : 'Runs on the server: you can close this or leave the page.'}
                </p>
            {:else if run || needs_reload}
                {#if needs_reload || run?.status === 'failed'}
                    <button type="button" class="sp-secondary" onclick={() => router.reload()}>Reload</button>
                {/if}
                <button
                    type="button"
                    class="sp-secondary"
                    onclick={() => {
                        run = null;
                        error = null;
                        panel_open = false;
                    }}
                >
                    Dismiss
                </button>
            {:else if !blocked}
                <button type="button" class="sp-confirm" disabled={!confirming || Boolean(disabled_reason)} onclick={() => void start()}>
                    Merge {chain.length} PRs
                    {#if !viewport.compact}<kbd class="sp-kbd">{shortcut_label('safe+m')}</kbd>{/if}
                </button>
            {/if}
        </div>
    </div>
</Popover>

<style>
    .stack-merge-btn {
        position: relative;
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 7px;
        height: 34px;
        padding: 0 12px;
        border: 0;
        border-radius: 9px;
        background: var(--f-panel);
        color: var(--text);
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
        transition: background 0.15s;
    }
    .stack-merge-btn:hover:not(:disabled),
    .stack-merge-btn.open {
        background: var(--f-panel-2);
    }
    .stack-merge-btn.running {
        background: #f3e8ff;
        color: #7e22ce;
    }
    .stack-merge-btn.blocked {
        color: var(--muted);
    }
    .stack-merge-btn:disabled {
        cursor: not-allowed;
    }
    .sp {
        position: relative;
        padding: 16px;
        font-size: 13.5px;
    }
    .sp-bar {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        height: 3px;
        background: #f3e8ff;
    }
    .sp-bar div {
        height: 100%;
        background: #9333ea;
        transition: width 0.5s ease;
        background-image: linear-gradient(90deg, #9333ea, #c084fc, #9333ea);
        background-size: 200% 100%;
        animation: sp-sheen 1.4s linear infinite;
    }
    @keyframes sp-sheen {
        to {
            background-position: -200% 0;
        }
    }
    .sp-head strong {
        display: block;
        font-size: 15px;
    }
    .sp-head code {
        font-size: 13px;
    }
    .sp-head small {
        color: var(--muted);
        font-size: 12px;
    }
    .sp-steps {
        margin: 12px 0 0;
        padding: 0;
        list-style: none;
    }
    .sp-step {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 34px;
        padding: 0 2px;
    }
    .sp-step + .sp-step {
        border-top: 1px solid var(--f-line-soft);
    }
    .sp-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: var(--f-panel);
        color: var(--muted);
        font-size: 11px;
        font-weight: 700;
    }
    .sp-step.merging .sp-icon {
        background: #f3e8ff;
        color: #9333ea;
    }
    .sp-step.merged .sp-icon {
        background: var(--f-green-soft);
        color: var(--f-green);
    }
    .sp-step.enqueued .sp-icon {
        background: #fff8c5;
        color: var(--attention);
    }
    .sp-step.failed .sp-icon {
        background: #ffebe9;
        color: var(--danger);
    }
    .sp-title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .sp-step.pending .sp-title {
        color: var(--muted);
    }
    .sp-state {
        color: var(--muted);
        font-size: 12px;
    }
    .sp-step.merging .sp-state {
        color: #9333ea;
        font-weight: 600;
    }
    .num {
        color: var(--muted);
        font-family: var(--mono);
        font-size: 12px;
    }
    .sp-seg {
        display: flex;
        margin-top: 14px;
        padding: 2px;
        border-radius: 10px;
        background: var(--f-panel);
    }
    .sp-seg button {
        flex: 1;
        height: 32px;
        border: 0;
        border-radius: 8px;
        background: none;
        font: inherit;
        font-size: 13px;
        font-weight: 500;
    }
    .sp-seg button.on {
        background: #fff;
        font-weight: 600;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14);
    }
    .sp-check {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 12px;
        font-size: 13px;
    }
    .sp-blocked {
        margin: 12px 0 0;
        color: var(--muted);
    }
    .sp-error {
        margin: 12px 0 0;
        padding: 8px 10px;
        border-radius: 8px;
        background: #ffebe9;
        color: var(--danger);
        font-size: 12.5px;
    }
    .sp-actions {
        display: flex;
        gap: 8px;
        margin-top: 14px;
    }
    .sp-confirm,
    .sp-secondary {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 40px;
        padding: 0 14px;
        border: 0;
        border-radius: 10px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
    }
    .sp-kbd {
        margin-left: 6px;
        padding: 1px 6px;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.2);
        font: 600 11px var(--sans);
    }
    .sp-confirm {
        flex: 1;
        background: var(--f-ink);
        color: #fff;
    }
    .sp-confirm:disabled {
        opacity: 0.6;
    }
    .sp-secondary {
        flex: 1;
        background: var(--f-panel);
    }
    .sp-foot {
        margin: 0;
        color: var(--muted);
        font-size: 12px;
    }
    @media (max-width: 720px) {
        .sp {
            padding: 14px 18px 18px;
        }
        .sp-step {
            min-height: 44px;
            font-size: 15px;
        }
        .sp-confirm,
        .sp-secondary {
            height: 50px;
            border-radius: 14px;
            font-size: 16px;
        }
    }
</style>
