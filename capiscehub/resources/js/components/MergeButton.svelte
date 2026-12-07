<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { onDestroy } from 'svelte';
    import { xsrf_headers } from '@/lib/http';
    import type { GitHubPullDetail, MergeMethod, Repository } from '@/lib/types';

    let {
        repository,
        pull,
        merge_methods,
        unavailable_reason = null,
    }: {
        repository: Repository;
        pull: GitHubPullDetail;
        merge_methods: MergeMethod[];
        unavailable_reason?: string | null;
    } = $props();

    const CONFIRM_WINDOW_MS = 3500;
    const METHOD_STORAGE_KEY = 'capisce:merge_method';
    const METHOD_LABELS: Record<MergeMethod, string> = {
        merge: 'Merge commit',
        squash: 'Squash and merge',
        rebase: 'Rebase and merge',
    };

    let method = $state<MergeMethod>(initial_method());
    let confirming = $state(false);
    let pending = $state(false);
    let error = $state<string | null>(null);
    let merged_locally = $state(false);
    let confirm_timer: ReturnType<typeof setTimeout> | null = null;

    let merged = $derived(pull.merged || merged_locally);
    let disabled_reason = $derived.by(() => {
        if (unavailable_reason) return unavailable_reason;
        if (pull.state !== 'open') return 'This pull request is closed';
        if (pull.draft) return 'Draft pull requests can’t be merged';
        if (pull.mergeable === false || pull.mergeable_state === 'dirty') {
            return 'This branch has conflicts that must be resolved';
        }
        if (merge_methods.length === 0) return 'No merge methods are enabled for this repository';
        return null;
    });
    let button_title = $derived.by(() => {
        if (disabled_reason) return disabled_reason;
        if (confirming) return 'Click again to merge';
        if (pull.mergeable_state === 'blocked') return 'Branch protection may block this merge';
        return `${METHOD_LABELS[method]} into ${pull.base_ref}`;
    });

    function initial_method(): MergeMethod {
        let stored: string | null = null;
        try {
            stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(METHOD_STORAGE_KEY);
        } catch {
            stored = null;
        }
        const remembered = merge_methods.find((m) => m === stored);
        return remembered ?? merge_methods[0] ?? 'merge';
    }

    function choose_method(next: MergeMethod): void {
        method = next;
        reset_confirm();
        try {
            localStorage.setItem(METHOD_STORAGE_KEY, next);
        } catch {
            // Storage can be unavailable (private mode); the choice still applies to this page.
        }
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
            confirming = true;
            confirm_timer = setTimeout(reset_confirm, CONFIRM_WINDOW_MS);
            return;
        }
        reset_confirm();
        void merge();
    }

    async function merge(): Promise<void> {
        pending = true;
        error = null;
        try {
            const response = await fetch(
                `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${pull.number}/merge`,
                {
                    method: 'POST',
                    headers: xsrf_headers({ 'content-type': 'application/json' }),
                    body: JSON.stringify({ merge_method: method, sha: pull.head_sha }),
                },
            );
            if (!response.ok) {
                const body = (await response.json().catch(() => null)) as { message?: string } | null;
                error = body?.message ?? `Merge failed (${response.status})`;
                return;
            }
            merged_locally = true;
            router.reload({ only: ['pull', 'stack'] });
        } catch {
            error = 'Merge failed: network error';
        } finally {
            pending = false;
        }
    }

    onDestroy(reset_confirm);
</script>

{#if merged}
    <span class="merged-badge" title="Merged into {pull.base_ref}">Merged</span>
{:else}
    <div class="merge-control">
        {#if error}
            <span class="merge-error" role="alert" title={error}>{error}</span>
        {/if}
        <div class="merge-split" class:confirming>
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
        min-width: 0;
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
