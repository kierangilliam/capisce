<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { onDestroy } from 'svelte';
    import { xsrf_headers } from '@/lib/http';
    import { describe_staleness, fetch_merge_state, has_conflicts, pull_api_base } from '@/lib/merge_state';
    import { METHOD_LABELS, remember_merge_method, remembered_merge_method } from '@/lib/merge_method';
    import type { GitHubPullDetail, MergeMethod, PullMergeState, Repository } from '@/lib/types';

    let {
        repository,
        pull,
        merge_methods,
        unavailable_reason = null,
        on_fresh_state,
    }: {
        repository: Repository;
        pull: GitHubPullDetail;
        merge_methods: MergeMethod[];
        unavailable_reason?: string | null;
        on_fresh_state?: (state: PullMergeState) => void;
    } = $props();

    const CONFIRM_WINDOW_MS = 3500;
    const PENDING_RELOAD_MS = 4000;

    // svelte-ignore state_referenced_locally
    let method = $state<MergeMethod>(remembered_merge_method(merge_methods));
    let confirming = $state(false);
    let pending = $state(false);
    let error = $state<string | null>(null);
    let needs_reload = $state(false);
    let merged_locally = $state(false);
    let github_status = $state<'enqueued' | 'pending' | null>(null);
    let confirm_timer: ReturnType<typeof setTimeout> | null = null;
    let reload_timer: ReturnType<typeof setTimeout> | null = null;

    let merged = $derived(pull.merged || merged_locally);
    let conflicts = $derived(pull.state === 'open' && has_conflicts(pull));
    let disabled_reason = $derived.by(() => {
        if (unavailable_reason) return unavailable_reason;
        if (pull.state !== 'open') return 'This pull request is closed';
        if (pull.draft) return 'Draft pull requests can’t be merged';
        if (conflicts) return `This branch has conflicts with ${pull.base_ref} that must be resolved`;
        if (merge_methods.length === 0) return 'No merge methods are enabled for this repository';
        return null;
    });
    let button_title = $derived.by(() => {
        if (disabled_reason) return disabled_reason;
        if (confirming) return 'Click again to merge';
        if (pull.mergeable_state === 'blocked') return 'Branch protection may block this merge';
        return `${METHOD_LABELS[method]} into ${pull.base_ref}`;
    });

    function choose_method(next: MergeMethod): void {
        method = next;
        reset_confirm();
        remember_merge_method(next);
    }

    function reset_confirm(): void {
        confirming = false;
        if (confirm_timer) clearTimeout(confirm_timer);
        confirm_timer = null;
    }

    function handle_click(): void {
        if (disabled_reason || pending) return;
        if (!confirming) {
            error = null;
            needs_reload = false;
            confirming = true;
            confirm_timer = setTimeout(reset_confirm, CONFIRM_WINDOW_MS);
            void check_fresh();
            return;
        }
        reset_confirm();
        void merge();
    }

    // The page's pull data can be a minute old, and GitHub rebases/retargets stacked pull requests
    // when the ones below merge: re-check while the user decides whether to confirm.
    async function check_fresh(): Promise<void> {
        const fresh = await fetch_merge_state(repository, pull.number);
        if (!fresh) return;
        on_fresh_state?.(fresh);
        const stale = describe_staleness(pull, fresh);
        if (stale && confirming) {
            reset_confirm();
            error = `${stale} Reload to review before merging.`;
            needs_reload = true;
        }
    }

    async function merge(): Promise<void> {
        pending = true;
        error = null;
        try {
            const response = await fetch(`${pull_api_base(repository, pull.number)}/merge`, {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({ merge_method: method, sha: pull.head_sha, base_ref: pull.base_ref }),
            });
            const body = (await response.json().catch(() => null)) as {
                message?: string;
                merged?: boolean;
                status?: 'merged' | 'enqueued' | 'pending';
            } | null;
            if (!response.ok) {
                error = body?.message ?? `Merge failed (${response.status})`;
                needs_reload = response.status === 409;
                return;
            }
            if (body?.status === 'enqueued' || body?.status === 'pending') {
                github_status = body.status;
                reload_timer = setTimeout(() => router.reload(), PENDING_RELOAD_MS);
                return;
            }
            merged_locally = true;
            router.reload({ only: ['pull', 'stack', 'stack_merge'] });
        } catch {
            error = 'Merge failed: network error';
        } finally {
            pending = false;
        }
    }

    onDestroy(() => {
        reset_confirm();
        if (reload_timer) clearTimeout(reload_timer);
    });
</script>

{#if merged}
    <span class="merged-badge" title="Merged into {pull.base_ref}">Merged</span>
{:else if github_status}
    <span class="merged-badge waiting" title="GitHub accepted the merge and is finishing it">
        {github_status === 'enqueued' ? 'In merge queue' : 'Merging on GitHub…'}
    </span>
{:else}
    <div class="merge-control">
        {#if error}
            <span class="merge-error" role="alert" title={error}>{error}</span>
            {#if needs_reload}
                <button type="button" class="reload-btn" onclick={() => router.reload()}>Reload</button>
            {/if}
        {/if}
        <div class="merge-split" class:confirming class:conflicts>
            <button
                type="button"
                class="merge-btn"
                class:confirming
                disabled={Boolean(disabled_reason) || pending}
                title={button_title}
                onclick={handle_click}
            >
                {#if pending}
                    Merging…
                {:else if conflicts}
                    Conflicts
                {:else if confirming}
                    Confirm {method === 'merge' ? 'merge' : method}
                {:else}
                    {method === 'merge' ? 'Merge' : method === 'squash' ? 'Squash' : 'Rebase'}
                {/if}
            </button>
            {#if merge_methods.length > 1}
                <select
                    class="merge-method"
                    aria-label="Merge method"
                    title="Merge method"
                    disabled={Boolean(disabled_reason) || pending}
                    value={method}
                    onchange={(e) => choose_method((e.currentTarget as HTMLSelectElement).value as MergeMethod)}
                >
                    {#each merge_methods as option (option)}
                        <option value={option}>{METHOD_LABELS[option]}</option>
                    {/each}
                </select>
            {/if}
        </div>
    </div>
{/if}

<style>
    .merge-control {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
    }
    .merge-split {
        display: inline-flex;
        height: 28px;
        border-radius: var(--radius);
    }
    .merge-btn,
    .merge-method {
        height: 28px;
        border: 1px solid transparent;
        background: var(--open);
        color: #fff;
        font: inherit;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
    }
    .merge-btn {
        padding: 0 10px;
        border-radius: var(--radius);
    }
    .merge-split:has(.merge-method) .merge-btn {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
    }
    .merge-method {
        width: 22px;
        padding: 0 4px;
        border-left-color: #ffffff59;
        border-radius: 0 var(--radius) var(--radius) 0;
        appearance: none;
        background-image: linear-gradient(45deg, transparent 50%, #fff 50%),
            linear-gradient(135deg, #fff 50%, transparent 50%);
        background-position:
            9px 12px,
            13px 12px;
        background-size: 4px 4px;
        background-repeat: no-repeat;
        color: transparent;
    }
    .merge-method option {
        color: var(--text);
        background: var(--surface);
    }
    .merge-btn:hover:not(:disabled),
    .merge-method:hover:not(:disabled) {
        filter: brightness(0.92);
    }
    .merge-btn.confirming,
    .merge-split.confirming .merge-method {
        background-color: var(--attention);
    }
    .merge-btn:disabled,
    .merge-method:disabled {
        background-color: var(--surface-muted);
        border-color: var(--border);
        color: var(--muted);
        cursor: not-allowed;
    }
    .merge-split.conflicts .merge-btn,
    .merge-split.conflicts .merge-method {
        border-color: var(--danger);
        background-color: var(--surface);
    }
    .merge-split.conflicts .merge-btn {
        color: var(--danger);
    }
    .merge-split.conflicts .merge-method {
        background-image: linear-gradient(45deg, transparent 50%, var(--danger) 50%),
            linear-gradient(135deg, var(--danger) 50%, transparent 50%);
        color: transparent;
    }
    .merge-method:disabled {
        background-image: linear-gradient(45deg, transparent 50%, var(--muted) 50%),
            linear-gradient(135deg, var(--muted) 50%, transparent 50%);
        color: transparent;
    }
    .merge-error {
        max-width: 260px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--danger);
        font-size: 12px;
    }
    .reload-btn {
        height: 24px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--text);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
    }
    .merged-badge.waiting {
        background: var(--attention);
    }
    .merged-badge {
        display: inline-flex;
        align-items: center;
        height: 28px;
        padding: 0 10px;
        border-radius: var(--radius);
        background: #8250df;
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
    }
</style>
