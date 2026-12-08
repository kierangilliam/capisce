<script lang="ts">
    import AgentCommentHelp from '@/components/AgentCommentHelp.svelte';
    import { autofocus } from '@/lib/comment_chip';
    import type { PrivateThread } from '@/lib/pr_comments';
    import { relative_time } from '@/lib/scroll';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';

    // A private agent comment thread inline in a PR diff: never on GitHub, resolvable here or by the agent.
    let {
        thread,
        on_reply,
        on_resolve,
    }: {
        thread: PrivateThread;
        on_reply: (body: string, parent_id: number) => Promise<void>;
        on_resolve: (comment_id: number) => Promise<void>;
    } = $props();

    let replying = $state(false);
    let text = $state('');
    let busy = $state(false);
    let error = $state<string | null>(null);

    async function run(action: () => Promise<void>) {
        if (busy) return;
        busy = true;
        error = null;
        try {
            await action();
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
        }
    }

    function reply() {
        if (!text.trim()) return;
        void run(async () => {
            await on_reply(text.trim(), thread.root.id);
            text = '';
            replying = false;
        });
    }
</script>

<div class="private-thread">
    <div class="thread-head">
        <span class="badge"><span aria-hidden="true">🔒</span> Private · for your agent</span>
        <AgentCommentHelp />
        <span class="spacer"></span>
        <button type="button" class="resolve" disabled={busy} onclick={() => void run(() => on_resolve(thread.root.id))}>
            Resolve
        </button>
    </div>
    {#each [thread.root, ...thread.replies] as entry (entry.id)}
        <div class="entry">
            <div class="meta">
                <strong>{entry.author_kind === 'agent' ? 'Agent' : 'You'}</strong>
                <span class="muted">{relative_time(entry.created_at)}</span>
            </div>
            <div class="body">{entry.body}</div>
        </div>
    {/each}
    <div class="reply-area">
        {#if replying}
            <textarea
                use:autofocus
                rows="2"
                placeholder="Reply privately… ({shortcut_label('mod+enter')} to save)"
                bind:value={text}
                onkeydown={(event) => {
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        reply();
                    }
                    if (event.key === 'Escape') replying = false;
                }}
            ></textarea>
            <div class="actions">
                <button type="button" class="cancel" onclick={() => (replying = false)}>Cancel</button>
                <button type="button" class="submit" disabled={!text.trim() || busy} onclick={reply}>
                    {busy ? 'Saving…' : 'Reply'}
                </button>
            </div>
        {:else}
            <button
                type="button"
                class="reply-trigger"
                onclick={() => {
                    replying = true;
                    text = '';
                }}
            >
                Reply privately…
            </button>
        {/if}
        {#if error}<p class="error">{error}</p>{/if}
    </div>
</div>

<style>
    .private-thread {
        border: 1px solid #d8b4fe;
        border-left: 3px solid #7c3aed;
        border-radius: 8px;
        background: var(--surface);
        font-family: var(--sans);
    }
    .thread-head {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px 0;
    }
    .badge {
        padding: 1px 7px;
        border-radius: 2em;
        background: #f3e8ff;
        color: #6b21a8;
        font-size: 11px;
        font-weight: 600;
    }
    .spacer {
        flex: 1;
    }
    .resolve {
        border: none;
        background: none;
        color: var(--accent);
        font-size: 12px;
        cursor: pointer;
    }
    .entry {
        padding: 6px 12px;
        border-bottom: 1px solid var(--border-muted);
    }
    .meta {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 2px;
        font-size: 12px;
    }
    .muted {
        color: var(--muted);
        font-size: 11.5px;
    }
    .body {
        font-size: 13px;
        white-space: pre-wrap;
    }
    .reply-area {
        padding: 6px 12px;
        border-radius: 0 0 8px 8px;
        background: var(--surface-muted);
    }
    .reply-trigger {
        width: 100%;
        padding: 5px 8px;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--surface);
        color: var(--muted);
        font-size: 12px;
        text-align: left;
        cursor: pointer;
    }
    textarea {
        width: 100%;
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: 6px;
        font: 13px/1.4 var(--sans);
    }
    .actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
        margin-top: 6px;
    }
    .cancel {
        padding: 4px 10px;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--surface);
        font-size: 12px;
        cursor: pointer;
    }
    .submit {
        padding: 4px 10px;
        border: none;
        border-radius: 6px;
        background: #7c3aed;
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }
    .error {
        margin: 4px 0 0;
        color: var(--danger);
        font-size: 12px;
    }
</style>
