<script lang="ts">
    import AgentCommentHelp from '@/components/AgentCommentHelp.svelte';
    import { autofocus } from '@/lib/comment_chip';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import {
        initial_destination,
        read_destination,
        write_destination,
        type CommentDestination,
    } from '@/lib/pr_comments';

    // New-comment composer for PR diffs: a private note for your agent (default) or a GitHub review comment.
    let {
        label,
        can_agent,
        can_github,
        github_unavailable_reason = 'Sign in and connect GitHub to post review comments',
        on_submit,
        on_cancel,
    }: {
        label: string;
        can_agent: boolean;
        can_github: boolean;
        github_unavailable_reason?: string;
        on_submit: (destination: CommentDestination, body: string) => Promise<void>;
        on_cancel: () => void;
    } = $props();

    let destination = $state<CommentDestination | null>(null);
    let text = $state('');
    let saving = $state(false);
    let error = $state<string | null>(null);

    $effect.pre(() => {
        if (destination === null || (destination === 'agent' ? !can_agent : !can_github)) {
            destination = initial_destination(read_destination(), { agent: can_agent, github: can_github });
        }
    });

    // aria-disabled (not disabled) so the title explaining why still shows on hover.
    function choose(next: CommentDestination) {
        if (next === 'agent' ? !can_agent : !can_github) return;
        destination = next;
        write_destination(next);
    }

    async function submit() {
        if (!destination || !text.trim() || saving) return;
        saving = true;
        error = null;
        try {
            await on_submit(destination, text.trim());
            text = '';
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        } finally {
            saving = false;
        }
    }
</script>

<div class="composer" class:agent={destination === 'agent'}>
    <div class="composer-head">
        <span class="composer-label">{label}</span>
        <span class="spacer"></span>
        <div class="destination" role="radiogroup" aria-label="Where to post this comment">
            <button
                type="button"
                role="radio"
                aria-checked={destination === 'agent'}
                class:selected={destination === 'agent'}
                aria-disabled={!can_agent}
                title={can_agent ? 'Private note for your agent, kept in Capisce' : 'Sign in to leave private agent comments'}
                onclick={() => choose('agent')}
            >
                <span aria-hidden="true">🔒</span> Agent (private)
            </button>
            <button
                type="button"
                role="radio"
                aria-checked={destination === 'github'}
                class:selected={destination === 'github'}
                aria-disabled={!can_github}
                title={can_github ? 'Public review comment on GitHub' : github_unavailable_reason}
                onclick={() => choose('github')}
            >
                GitHub (public)
            </button>
        </div>
        <AgentCommentHelp />
    </div>
    <textarea
        use:autofocus
        rows="3"
        placeholder={destination === 'github'
            ? `Leave a GitHub review comment… (${shortcut_label('mod+enter')} to post)`
            : `Leave a private comment for your agent… (${shortcut_label('mod+enter')} to save)`}
        bind:value={text}
        onkeydown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
            }
            if (event.key === 'Escape') on_cancel();
        }}
    ></textarea>
    {#if error}<p class="error">{error}</p>{/if}
    <div class="actions">
        <button type="button" class="cancel" onclick={on_cancel}>Cancel</button>
        <button type="button" class="submit" disabled={!destination || !text.trim() || saving} onclick={() => void submit()}>
            {#if saving}
                {destination === 'github' ? 'Posting…' : 'Saving…'}
            {:else}
                {destination === 'github' ? 'Comment on GitHub' : 'Save for agent'}
            {/if}
        </button>
    </div>
</div>

<style>
    .composer {
        padding: 8px 10px;
        border: 1px solid var(--border);
        border-radius: 8px;
        background: var(--surface);
        font-family: var(--sans);
    }
    .composer.agent {
        border-color: #d8b4fe;
    }
    .composer-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-bottom: 6px;
        font-size: 12px;
    }
    .composer-label {
        color: var(--muted);
        font-size: 11.5px;
    }
    .spacer {
        flex: 1;
    }
    .destination {
        display: inline-flex;
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
    }
    .destination button {
        padding: 2px 8px;
        border: none;
        background: var(--surface);
        color: var(--muted);
        font: 500 11.5px/18px var(--sans);
        cursor: pointer;
    }
    .destination button + button {
        border-left: 1px solid var(--border);
    }
    .destination button.selected {
        background: #f3e8ff;
        color: #6b21a8;
        font-weight: 600;
    }
    .destination button.selected:last-child {
        background: #ddf4ff;
        color: var(--accent);
    }
    .destination button[aria-disabled='true'] {
        cursor: not-allowed;
        opacity: 0.55;
    }
    textarea {
        width: 100%;
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: 6px;
        font: 13px/1.4 var(--sans);
    }
    .error {
        margin: 4px 0 0;
        color: var(--danger);
        font-size: 12px;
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
        background: var(--open);
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }
    .composer.agent .submit {
        background: #7c3aed;
    }
    .submit:disabled {
        cursor: not-allowed;
        opacity: 0.6;
    }
</style>
