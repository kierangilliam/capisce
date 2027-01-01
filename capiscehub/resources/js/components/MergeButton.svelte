<script lang="ts">
    import { router } from '@inertiajs/svelte';
    import { onDestroy } from 'svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import Popover from '@/components/focus/Popover.svelte';
    import Spinner from '@/components/focus/Spinner.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { xsrf_headers } from '@/lib/http';
    import { describe_staleness, fetch_merge_state, has_conflicts, pull_api_base } from '@/lib/merge_state';
    import { METHOD_LABELS, remember_merge_method, remembered_merge_method } from '@/lib/merge_method';
    import { viewport } from '@/lib/viewport.svelte';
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

    const PENDING_RELOAD_MS = 4000;
    const METHOD_NOTES: Record<MergeMethod, string> = {
        merge: 'Keeps every commit, adds a merge commit',
        squash: 'Combines all commits into one',
        rebase: 'Replays each commit onto the base',
    };

    // svelte-ignore state_referenced_locally
    let method = $state<MergeMethod>(remembered_merge_method(merge_methods));
    let confirming = $state(false);
    let pending = $state(false);
    let elapsed = $state(0);
    let elapsed_timer: ReturnType<typeof setInterval> | null = null;
    let anchor = $state<HTMLButtonElement | null>(null);
    let checking = $state(false);
    let error = $state<string | null>(null);
    let needs_reload = $state(false);
    let merged_locally = $state(false);
    let github_status = $state<'enqueued' | 'pending' | null>(null);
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
    // Phones have no tooltip: a blocked Merge still opens there, to say why.
    let blocked = $derived(viewport.compact ? disabled_reason : null);
    let button_title = $derived.by(() => {
        if (disabled_reason) return disabled_reason;
        if (pull.mergeable_state === 'blocked') return 'Branch protection may block this merge';
        return `${METHOD_LABELS[method]} into ${pull.base_ref} (${shortcut_label('safe+m')}, twice)`;
    });

    function choose_method(next: MergeMethod): void {
        method = next;
        remember_merge_method(next);
    }

    /**
     * The merge shortcut (⌥M / Alt+M, or Cmd/Ctrl+M where not reserved): the first press opens
     * the popover and checks GitHub, the second merges, the same two steps as clicking Merge and
     * then the confirm button. Returns whether it acted.
     */
    export function press_shortcut(): boolean {
        if (merged || github_status || (disabled_reason && !blocked)) return false;
        if (!confirming) {
            handle_click();
            return true;
        }
        if (pending || needs_reload || checking || blocked) return true;
        void merge();
        return true;
    }

    // Opens the merge popover; the merge itself starts from its confirm button.
    function handle_click(): void {
        if (disabled_reason && !blocked) return;
        confirming = !confirming;
        if (!confirming || pending || blocked) return;
        error = null;
        needs_reload = false;
        void check_fresh();
    }

    // The page's pull data can be a minute old, and GitHub rebases/retargets stacked pull requests
    // when the ones below merge: re-check while the user decides whether to confirm.
    async function check_fresh(): Promise<void> {
        checking = true;
        const fresh = await fetch_merge_state(repository, pull.number).finally(() => (checking = false));
        if (!fresh) return;
        on_fresh_state?.(fresh);
        const stale = describe_staleness(pull, fresh);
        if (stale && confirming) {
            error = `${stale} Reload to review before merging.`;
            needs_reload = true;
        }
    }

    async function merge(): Promise<void> {
        pending = true;
        error = null;
        elapsed = 0;
        elapsed_timer = setInterval(() => (elapsed += 1), 1000);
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
            confirming = false;
            router.reload({ only: ['pull', 'stack', 'stack_merge'] });
        } catch {
            error = 'Merge failed: network error';
        } finally {
            pending = false;
            if (elapsed_timer) clearInterval(elapsed_timer);
            elapsed_timer = null;
        }
    }

    onDestroy(() => {
        if (reload_timer) clearTimeout(reload_timer);
        if (elapsed_timer) clearInterval(elapsed_timer);
    });
</script>

{#if merged}
    <span class="merged-badge" title="Merged into {pull.base_ref}"><Icon name="check" size={15} /> Merged</span>
{:else if github_status}
    <span class="merged-badge waiting" title="GitHub accepted the merge and is finishing it">
        <Spinner size={12} />
        {github_status === 'enqueued' ? 'In merge queue' : 'Merging on GitHub…'}
    </span>
{:else}
    <button
        bind:this={anchor}
        type="button"
        class="merge-btn"
        class:conflicts
        class:open={confirming}
        class:pending
        class:blocked={Boolean(disabled_reason)}
        disabled={Boolean(disabled_reason) && !blocked}
        title={button_title}
        aria-haspopup="dialog"
        aria-expanded={confirming}
        onclick={handle_click}
    >
        {#if pending}
            <Spinner size={13} /> Merging…
        {:else if conflicts}
            Conflicts
        {:else}
            Merge <Icon name="down" size={15} />
        {/if}
        {#if !confirming}<ShortcutHint combo="safe+m" placement="bottom" />{/if}
    </button>
    <Popover {anchor} bind:open={confirming} label="Merge pull request">
        <div class="mp">
            {#if pending}<div class="mp-progress" aria-hidden="true"></div>{/if}
            <div class="mp-head">
                <strong>Merge into <code>{pull.base_ref}</code></strong>
                <small>#{pull.number} · {pull.head_ref}</small>
            </div>
            {#if blocked && !error}
                <p class="mp-blocked">{blocked}.</p>
            {:else}
            {#if merge_methods.length > 1}
                <div class="mp-methods" role="radiogroup" aria-label="Merge method">
                    {#each merge_methods as option (option)}
                        <button
                            type="button"
                            class="mp-method"
                            class:sel={method === option}
                            role="radio"
                            aria-checked={method === option}
                            disabled={pending}
                            onclick={() => choose_method(option)}
                        >
                            <span class="mp-radio" aria-hidden="true"></span>
                            <span>
                                {METHOD_LABELS[option]}
                                <small>{METHOD_NOTES[option]}</small>
                            </span>
                        </button>
                    {/each}
                </div>
            {/if}
            {#if pull.mergeable_state === 'blocked' && !error}
                <p class="mp-note">Branch protection may block this merge.</p>
            {/if}
            {#if error}
                <p class="mp-error" role="alert">{error}</p>
            {/if}
            <div class="mp-actions">
                {#if needs_reload}
                    <button type="button" class="mp-secondary" onclick={() => router.reload()}>Reload</button>
                {/if}
                <button type="button" class="mp-confirm" disabled={pending || needs_reload} onclick={() => void merge()}>
                    {#if pending}
                        <Spinner size={14} />
                        {elapsed < 3 ? `Merging into ${pull.base_ref}…` : `Still merging… ${elapsed}s`}
                    {:else}
                        {METHOD_LABELS[method]}
                        {#if !viewport.compact}<kbd class="mp-kbd">{shortcut_label('safe+m')}</kbd>{/if}
                    {/if}
                </button>
            </div>
            <p class="mp-foot" aria-live="polite">
                {#if pending}
                    GitHub is merging. This usually takes a few seconds.
                {:else if checking}
                    <Spinner size={10} /> Checking GitHub for changes…
                {:else}
                    Checked against GitHub just now.{#if !viewport.compact}{' '}Press {shortcut_label('safe+m')} again to merge.{/if}
                {/if}
            </p>
            {/if}
        </div>
    </Popover>
{/if}

<style>
    .merge-btn {
        position: relative;
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 6px;
        height: 34px;
        padding: 0 10px 0 14px;
        border: 0;
        border-radius: 9px;
        background: var(--f-green);
        color: #fff;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
        transition: background 0.15s, box-shadow 0.15s;
    }
    .merge-btn:hover:not(.blocked),
    .merge-btn.open:not(.blocked) {
        background: #116b32;
    }
    .merge-btn.open {
        box-shadow: 0 0 0 3px var(--f-green-soft);
    }
    .merge-btn.pending {
        padding-right: 14px;
    }
    .merge-btn.blocked {
        background: var(--f-panel);
        color: var(--muted);
    }
    .merge-btn:disabled {
        cursor: not-allowed;
    }
    .merge-btn.conflicts.blocked {
        padding-right: 14px;
        background: #fff;
        box-shadow: inset 0 0 0 1.5px var(--danger);
        color: var(--danger);
    }
    .mp {
        position: relative;
        padding: 16px;
        font-size: 13.5px;
    }
    .mp-progress {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        height: 3px;
        overflow: hidden;
        background: var(--f-green-soft);
    }
    .mp-progress::after {
        content: '';
        position: absolute;
        inset: 0 auto 0 0;
        width: 40%;
        background: var(--f-green);
        animation: mp-slide 1.1s ease-in-out infinite;
    }
    @keyframes mp-slide {
        from {
            transform: translateX(-100%);
        }
        to {
            transform: translateX(250%);
        }
    }
    .mp-head strong {
        display: block;
        font-size: 15px;
    }
    .mp-head code {
        font-size: 13px;
    }
    .mp-head small {
        color: var(--muted);
        font-size: 12px;
    }
    .mp-methods {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 12px -6px 0;
    }
    .mp-method {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 8px 8px;
        border: 0;
        border-radius: 10px;
        background: none;
        text-align: left;
        font-size: 13.5px;
    }
    .mp-method:hover:not(:disabled) {
        background: var(--f-panel);
    }
    .mp-method small {
        display: block;
        color: var(--muted);
        font-size: 12px;
    }
    .mp-method.sel {
        font-weight: 600;
    }
    .mp-method.sel small {
        font-weight: 400;
    }
    .mp-radio {
        flex: none;
        width: 16px;
        height: 16px;
        margin-top: 2px;
        border: 1.5px solid #c4c6cc;
        border-radius: 50%;
        transition: border 0.15s;
    }
    .mp-method.sel .mp-radio {
        border: 5px solid var(--f-ink);
    }
    .mp-blocked {
        margin: 12px 0 0;
        color: var(--muted);
    }
    .mp-note {
        margin: 10px 0 0;
        color: var(--attention);
        font-size: 12.5px;
    }
    .mp-error {
        margin: 12px 0 0;
        padding: 8px 10px;
        border-radius: 8px;
        background: #ffebe9;
        color: var(--danger);
        font-size: 12.5px;
    }
    .mp-actions {
        display: flex;
        gap: 8px;
        margin-top: 14px;
    }
    .mp-confirm,
    .mp-secondary {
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
    .mp-confirm {
        flex: 1;
        background: var(--f-green);
        color: #fff;
    }
    .mp-confirm:hover:not(:disabled) {
        background: #116b32;
    }
    .mp-confirm:disabled {
        opacity: 0.75;
        cursor: default;
    }
    .mp-secondary {
        background: var(--f-panel);
    }
    .mp-kbd {
        padding: 1px 6px;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.2);
        font: 600 11px var(--sans);
    }
    .mp-foot {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 10px 0 0;
        color: var(--muted);
        font-size: 11.5px;
    }
    .merged-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 34px;
        padding: 0 12px;
        border-radius: 9px;
        background: #8250df;
        color: #fff;
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
    }
    .merged-badge.waiting {
        background: var(--attention);
    }
    @media (max-width: 720px) {
        .mp {
            padding: 14px 18px 18px;
        }
        .mp-method {
            padding: 10px 8px;
            font-size: 15px;
        }
        .mp-confirm,
        .mp-secondary {
            height: 50px;
            border-radius: 14px;
            font-size: 16px;
        }
    }
</style>
