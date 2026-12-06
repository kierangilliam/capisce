<script lang="ts">
    import { highlight_line } from '@/lib/highlight';
    import type { BlobResponse, Comment } from '@/lib/types';

    let {
        blob,
        loading,
        error,
        comments,
        on_add_comment,
        on_resolve_comment,
    }: {
        blob: BlobResponse | null;
        loading: boolean;
        error: string | null;
        comments: Comment[];
        on_add_comment: (line: number, body: string, parent_id?: number) => Promise<void>;
        on_resolve_comment: (comment_id: number) => Promise<void>;
    } = $props();

    let show_raw = $state(false);
    let composing_line = $state<number | null>(null);
    let draft = $state('');
    let saving = $state(false);

    let displayed = $derived(blob ? (show_raw || !blob.transformed ? blob.raw : blob.transformed) : '');
    let lines = $derived(displayed ? displayed.split('\n') : []);

    function comments_for(line_number: number): Comment[] {
        return comments.filter((comment) => comment.line === line_number && !comment.resolved_at);
    }

    async function submit_comment(line: number, parent_id?: number) {
        if (!draft.trim() || saving) return;
        saving = true;
        try {
            await on_add_comment(line, draft.trim(), parent_id);
            draft = '';
            composing_line = null;
        } finally {
            saving = false;
        }
    }
</script>

{#if loading}
    <p class="note">Loading file…</p>
{:else if error}
    <p class="note error">{error}</p>
{:else if blob}
    {#if blob.transformed}
        <div class="transform-bar">
            <span>Rendered via <code>.capisce</code> transform</span>
            <button type="button" class="toggle-raw" onclick={() => (show_raw = !show_raw)}>
                {show_raw ? 'Show Pseudocode' : 'Show Raw'}
            </button>
        </div>
    {/if}
    {#if blob.transform_error}
        <p class="note error">Transform error: {blob.transform_error}</p>
    {/if}
    <div class="code-scroll">
        <table class="code-table">
            <tbody>
                {#each lines as line_text, index (index)}
                    {@const line_number = index + 1}
                    {@const line_comments = comments_for(line_number)}
                    <tr class="code-row">
                        <td class="gutter">{line_number}</td>
                        <td class="code-cell">
                            <button
                                type="button"
                                class="comment-btn"
                                title="Leave a private note for your agent on line {line_number}"
                                onclick={() => {
                                    composing_line = line_number;
                                    draft = '';
                                }}
                            >
                                +
                            </button>
                            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                            {@html highlight_line(line_text) || '&nbsp;'}
                        </td>
                    </tr>
                    {#if line_comments.length > 0 || composing_line === line_number}
                        <tr class="comment-row">
                            <td colspan="2">
                                <div class="comment-stack">
                                    {#each line_comments as comment (comment.id)}
                                        <div class="comment-card">
                                            <div class="comment-meta">
                                                <span class="badge">{comment.author_kind === 'agent' ? 'Agent' : 'Private note'}</span>
                                                <button
                                                    type="button"
                                                    class="resolve-btn"
                                                    onclick={() => void on_resolve_comment(comment.id)}
                                                >
                                                    Resolve
                                                </button>
                                            </div>
                                            <div class="comment-body">{comment.body}</div>
                                        </div>
                                    {/each}
                                    {#if composing_line === line_number}
                                        <div class="comment-card composer">
                                            <textarea
                                                rows="2"
                                                placeholder="Leave a private comment for your agent… (⌘Enter to save)"
                                                bind:value={draft}
                                                onkeydown={(event) => {
                                                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                                                        event.preventDefault();
                                                        void submit_comment(line_number);
                                                    }
                                                    if (event.key === 'Escape') composing_line = null;
                                                }}
                                            ></textarea>
                                            <div class="composer-actions">
                                                <button type="button" class="cancel-btn" onclick={() => (composing_line = null)}>
                                                    Cancel
                                                </button>
                                                <button
                                                    type="button"
                                                    class="save-btn"
                                                    disabled={!draft.trim() || saving}
                                                    onclick={() => void submit_comment(line_number)}
                                                >
                                                    {saving ? 'Saving…' : 'Save for agent'}
                                                </button>
                                            </div>
                                        </div>
                                    {/if}
                                </div>
                            </td>
                        </tr>
                    {/if}
                {/each}
            </tbody>
        </table>
    </div>
{/if}

<style>
    .note { padding: 16px; margin: 0; color: var(--muted); }
    .note.error { color: var(--danger); }
    .transform-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 12px;
        background: var(--surface-muted);
        border-bottom: 1px solid var(--border-muted);
        font-size: 12px;
        color: var(--muted);
    }
    .toggle-raw {
        padding: 2px 8px;
        border: 1px solid var(--border);
        border-radius: 2em;
        background: var(--surface);
        font-size: 12px;
    }
    .code-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
    }
    .code-table {
        width: 100%;
        border-collapse: collapse;
        font: 12px/20px var(--mono);
    }
    .gutter {
        width: 48px;
        padding: 0 10px 0 8px;
        text-align: right;
        color: var(--muted);
        user-select: none;
        vertical-align: top;
    }
    .code-cell {
        position: relative;
        padding: 0 12px;
        white-space: pre-wrap;
        word-break: break-word;
    }
    .comment-btn {
        display: none;
        position: absolute;
        left: -10px;
        top: 1px;
        width: 18px;
        height: 18px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: var(--accent);
        color: #fff;
        font: 700 13px/1 var(--sans);
    }
    .code-row:hover .comment-btn { display: inline-flex; align-items: center; justify-content: center; }
    .comment-row td {
        padding: 8px 16px;
        background: var(--surface-muted);
        border-top: 1px solid var(--border-muted);
        border-bottom: 1px solid var(--border-muted);
    }
    .comment-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: 680px;
        font-family: var(--sans);
    }
    .comment-card {
        padding: 10px 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
    }
    .comment-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 4px;
    }
    .badge {
        padding: 1px 7px;
        border-radius: 2em;
        background: #ddf4ff;
        color: var(--accent);
        font-size: 11px;
        font-weight: 600;
    }
    .resolve-btn {
        border: none;
        background: none;
        color: var(--accent);
        font-size: 12px;
    }
    .comment-body { font-size: 13px; white-space: pre-wrap; }
    .composer textarea {
        width: 100%;
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        font: 13px/1.4 var(--sans);
    }
    .composer-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 8px;
    }
    .cancel-btn {
        padding: 4px 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font-size: 12px;
    }
    .save-btn {
        padding: 4px 10px;
        border: none;
        border-radius: var(--radius);
        background: var(--open);
        color: #fff;
        font-size: 12px;
        font-weight: 600;
    }
</style>
