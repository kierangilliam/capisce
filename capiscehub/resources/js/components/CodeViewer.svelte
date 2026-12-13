<script lang="ts">
    import { tick, untrack } from 'svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import {
        clamp_line_range,
        format_line_hash,
        map_source_range_to_display,
        source_line_for_display_line,
        type LineRange,
    } from '@/lib/line_links';
    import { flavor } from '@/lib/flavor.svelte';
    import { zoomable_images } from '@/lib/lightbox.svelte';
    import { is_markdown_path, render_markdown, type MarkdownAssetContext } from '@/lib/markdown';
    import { FLAVOR_BLURBS, FLAVOR_LABELS, FLAVORS, source_language_label } from '@/lib/pseudocode';
    import { highlight_code, peek_highlight } from '@/lib/syntax/highlighter';
    import { detect_language } from '@/lib/syntax/language';
    import { slice_html, type TokenLine } from '@/lib/syntax/tokens';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target } from '@/lib/shortcuts';
    import type { BlobResponse, Comment, PseudocodeFlavor } from '@/lib/types';
    import { autofocus, comment_chip, type CommentChipTarget } from '@/lib/comment_chip';
    import AgentCommentHelp from '@/components/AgentCommentHelp.svelte';
    import CommentChip from '@/components/CommentChip.svelte';

    let {
        blob,
        loading,
        error,
        comments,
        can_comment = true,
        asset_context,
        selected_lines = null,
        on_select_lines,
        on_add_comment,
        on_resolve_comment,
        on_choose_flavor,
    }: {
        blob: BlobResponse | null;
        loading: boolean;
        error: string | null;
        comments: Comment[];
        can_comment?: boolean;
        asset_context?: MarkdownAssetContext;
        selected_lines?: LineRange | null;
        on_select_lines?: (range: LineRange | null) => void;
        on_add_comment: (line: number, body: string, parent_id?: number) => Promise<void>;
        on_resolve_comment: (comment_id: number) => Promise<void>;
        /** Given, the pseudocode bar offers the flavors. */
        on_choose_flavor?: (next: PseudocodeFlavor) => void;
    } = $props();

    let show_raw = $state(false);
    let composing_line = $state<number | null>(null);
    let chip = $state<CommentChipTarget | null>(null);
    let draft = $state('');
    let saving = $state(false);
    let anchor_source_line = $state<number | null>(null);
    let code_scroll_el = $state<HTMLDivElement | null>(null);
    let last_scrolled_key = '';
    let skip_next_scroll = false;
    let opened_path = '';

    // Only opening another file resets the view; the same file arriving in another flavor keeps it.
    $effect(() => {
        const path = blob?.path;
        if (path && path !== opened_path) {
            opened_path = path;
            const initial_lines = untrack(() => selected_lines);
            const has_transform = untrack(() => Boolean(blob?.transformed || blob?.rendered));
            show_raw = Boolean(initial_lines && is_markdown_path(path) && !has_transform);
            composing_line = null;
            chip = null;
            anchor_source_line = initial_lines?.start ?? null;
            last_scrolled_key = '';
        }
    });

    $effect(() => {
        if (selected_lines && blob && is_markdown_path(blob.path) && !blob.transformed && !blob.rendered) {
            show_raw = true;
        }
    });

    let server_rendered = $derived(blob?.rendered ?? null);
    let using_pseudocode = $derived(Boolean(blob && !show_raw && server_rendered));
    let effective_transformed = $derived(
        blob?.transformed ?? (server_rendered ? server_rendered.lines.map((line) => line.text).join('\n') : null),
    );
    let is_markdown = $derived(blob ? is_markdown_path(blob.path) && !effective_transformed : false);
    let rendered_markdown = $derived(
        blob && is_markdown && !show_raw ? render_markdown(blob.raw, asset_context) : '',
    );
    let displayed = $derived(blob ? (show_raw || !effective_transformed ? blob.raw : effective_transformed) : '');
    let lines = $derived(
        using_pseudocode && server_rendered
            ? server_rendered.lines.map((line) => line.text)
            : displayed
              ? displayed.split('\n')
              : [],
    );
    let syntax_language = $derived(
        blob && (show_raw || !effective_transformed) && !using_pseudocode ? detect_language(blob.path) : null,
    );
    // Only the worker result is written from the effect; a synchronous write during mount would re-run
    // every block of the file eagerly...
    let resolved_syntax = $state.raw<{ lang: string; code: string; lines: TokenLine[] | null } | null>(null);
    let syntax_lines = $derived.by((): TokenLine[] | null => {
        const lang = syntax_language;
        const code = displayed;
        if (!lang || !code) return null;
        if (resolved_syntax?.lang === lang && resolved_syntax.code === code) return resolved_syntax.lines;
        return peek_highlight(lang, code);
    });

    $effect(() => {
        const lang = syntax_language;
        const code = displayed;
        if (!lang || !code || peek_highlight(lang, code)) return;
        let cancelled = false;
        void highlight_code(lang, code).then((lines) => {
            if (!cancelled) resolved_syntax = { lang, code, lines };
        });
        return () => {
            cancelled = true;
        };
    });

    let highlighted_range = $derived.by((): LineRange | null => {
        if (!selected_lines || !blob || lines.length === 0) return null;
        if (using_pseudocode && server_rendered) {
            return map_source_range_to_display(selected_lines, server_rendered);
        }
        return clamp_line_range(selected_lines, lines.length);
    });

    $effect(() => {
        const path = blob?.path;
        const range = highlighted_range;
        const raw_mode = show_raw;
        const pseudo_mode = using_pseudocode;
        const markdown_preview = is_markdown && !raw_mode;

        if (!path || !range || markdown_preview) return;
        const scroll_key = `${path}:${raw_mode ? 'raw' : pseudo_mode ? 'pseudo' : 'text'}:${range.start}-${range.end}`;
        if (scroll_key === last_scrolled_key) return;
        last_scrolled_key = scroll_key;

        if (skip_next_scroll) {
            skip_next_scroll = false;
            return;
        }

        void tick().then(() => {
            const target = code_scroll_el?.querySelector<HTMLElement>(`tr[data-display-line="${range.start}"]`);
            target?.scrollIntoView({ block: 'center' });
        });
    });

    function is_highlighted(display_line: number): boolean {
        return Boolean(highlighted_range && display_line >= highlighted_range.start && display_line <= highlighted_range.end);
    }

    function line_source_number(display_line: number): number {
        return using_pseudocode ? source_line_for_display_line(display_line, server_rendered) : display_line;
    }

    function handle_line_click(event: MouseEvent, display_line: number) {
        event.preventDefault();
        const source_line = line_source_number(display_line);
        let next: LineRange;
        if (event.shiftKey) {
            const anchor = anchor_source_line ?? selected_lines?.start ?? source_line;
            next = {
                start: Math.min(anchor, source_line),
                end: Math.max(anchor, source_line),
            };
        } else {
            anchor_source_line = source_line;
            next = { start: source_line, end: source_line };
        }
        if (next.start !== selected_lines?.start || next.end !== selected_lines?.end) {
            skip_next_scroll = true;
        }
        on_select_lines?.(next);
    }

    function comments_for(line_number: number): Comment[] {
        return comments.filter((comment) => comment.line === line_number && !comment.resolved_at);
    }

    function open_composer_from_chip() {
        if (!chip) return;
        composing_line = chip.line;
        draft = '';
        chip = null;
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

    // Cmd/Ctrl+. flips between the rendered view (pseudocode / transform / markdown preview) and the raw file.
    function handle_window_keydown(event: KeyboardEvent) {
        if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key !== '.') return;
        if (is_typing_target(event.target) || !blob || !(effective_transformed || is_markdown)) return;
        event.preventDefault();
        show_raw = !show_raw;
    }
</script>

<svelte:window onkeydown={handle_window_keydown} />

{#if loading}
    <p class="note">Loading file…</p>
{:else if error}
    <p class="note error">{error}</p>
{:else if blob}
    {#if effective_transformed}
        <div class="transform-bar">
            <span>{blob.transformed ? 'Rendered via .capisce/hub transform' : 'Pseudocode'}</span>
            <span class="bar-actions">
                {#if server_rendered && !blob.transformed && !show_raw && on_choose_flavor}
                    <span class="flavor-switch" role="radiogroup" aria-label="Pseudocode flavor">
                        {#each FLAVORS as choice (choice)}
                            <button
                                type="button"
                                role="radio"
                                aria-checked={flavor.current === choice}
                                class:on={flavor.current === choice}
                                title={FLAVOR_BLURBS[choice]}
                                onclick={() => on_choose_flavor(choice)}
                            >
                                {FLAVOR_LABELS[choice]}
                            </button>
                        {/each}
                    </span>
                {/if}
                <button
                    type="button"
                    class="toggle-raw"
                    title="Toggle raw view ({shortcut_label('mod+.')})"
                    onclick={() => (show_raw = !show_raw)}
                >
                    {show_raw ? 'Show Pseudocode' : server_rendered && !blob.transformed ? `Show ${source_language_label(blob.path)}` : 'Show Raw'}
                    <ShortcutHint combo="mod+." placement="inline" />
                </button>
            </span>
        </div>
    {:else if is_markdown}
        <div class="transform-bar">
            <span>Markdown</span>
            <button
                type="button"
                class="toggle-raw"
                title="Toggle raw view ({shortcut_label('mod+.')})"
                onclick={() => (show_raw = !show_raw)}
            >
                {show_raw ? 'Preview' : 'Raw'}
                <ShortcutHint combo="mod+." placement="inline" />
            </button>
        </div>
    {/if}
    {#if blob.transform_error}
        <p class="note error">Transform error: {blob.transform_error}</p>
    {/if}
    {#if is_markdown && !show_raw}
        <div class="markdown-scroll">
            <article class="markdown-body" use:zoomable_images>
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                {@html rendered_markdown}
            </article>
        </div>
    {:else}
        <div class="code-scroll" bind:this={code_scroll_el}>
            <table class="code-table" use:comment_chip={{ enabled: can_comment, on_change: (target) => (chip = target) }}>
                <tbody>
                    {#each lines as line_text, index (index)}
                        {@const line_number = index + 1}
                        {@const source_line = line_source_number(line_number)}
                        {@const line_comments = comments_for(line_number)}
                        <tr
                            class="code-row"
                            class:highlighted={is_highlighted(line_number)}
                            data-display-line={line_number}
                            data-source-line={source_line}
                        >
                            <td class="gutter">
                                <a
                                    class="line-link"
                                    href={format_line_hash({ start: source_line, end: source_line })}
                                    title={using_pseudocode && source_line !== line_number
                                        ? `Line ${line_number} (source L${source_line}) — click to link, Shift+click for range`
                                        : `Line ${source_line} — click to link, Shift+click for range`}
                                    onclick={(event) => handle_line_click(event, line_number)}
                                >
                                    {line_number}
                                </a>
                            </td>
                            <td
                                class="code-cell"
                                class:chip-line={chip?.key === String(line_number)}
                                data-comment-cell={can_comment ? '' : undefined}
                                data-comment-key={line_number}
                                data-comment-line={line_number}
                            >
                                {#if chip?.key === String(line_number)}
                                    <CommentChip target={chip} label="Note for agent" on_open={open_composer_from_chip} />
                                {/if}
                                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                                {@html slice_html(line_text, syntax_lines?.[index]) || '&nbsp;'}
                            </td>
                        </tr>
                        {#if line_comments.length > 0 || composing_line === line_number}
                            <tr class="comment-row">
                                <td colspan="2">
                                    <div class="comment-stack">
                                        {#each line_comments as comment (comment.id)}
                                            <div class="comment-card">
                                                <div class="comment-meta">
                                                    <span class="badge-group">
                                                        <span class="badge">{comment.author_kind === 'agent' ? 'Agent' : 'Private note'}</span>
                                                        <AgentCommentHelp />
                                                    </span>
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
                                                <div class="composer-head">
                                                    <span class="badge"><span aria-hidden="true">🔒</span> Private · for your agent</span>
                                                    <AgentCommentHelp />
                                                </div>
                                                <textarea
                                                    use:autofocus
                                                    rows="2"
                                                    placeholder="Leave a private comment for your agent… ({shortcut_label('mod+enter')} to save)"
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
    .bar-actions {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .flavor-switch {
        display: inline-flex;
        padding: 2px;
        border-radius: 2em;
        background: var(--f-panel-2);
    }
    .flavor-switch button {
        padding: 1px 9px;
        border: 0;
        border-radius: 2em;
        background: none;
        color: var(--muted);
        font-size: 12px;
    }
    .flavor-switch button:hover {
        color: var(--text);
    }
    .flavor-switch button.on {
        background: var(--surface);
        color: var(--text);
        font-weight: 600;
        box-shadow: 0 1px 2px #0b0c0e1a;
    }
    .toggle-raw {
        padding: 2px 8px;
        border: 1px solid var(--border);
        border-radius: 2em;
        background: var(--surface);
        font-size: 12px;
    }
    .markdown-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 28px 36px 48px;
        background: var(--surface);
    }
    .markdown-body {
        max-width: 820px;
        font-size: 15px;
        line-height: 1.65;
        color: var(--text);
    }
    .markdown-body :global(h1),
    .markdown-body :global(h2),
    .markdown-body :global(h3),
    .markdown-body :global(h4) {
        margin: 1.4em 0 0.6em;
        line-height: 1.25;
        font-weight: 600;
    }
    .markdown-body :global(h1) {
        font-size: 28px;
        padding-bottom: 0.3em;
        border-bottom: 1px solid var(--border-muted);
        margin-top: 0;
    }
    .markdown-body :global(h2) {
        font-size: 21px;
        padding-bottom: 0.25em;
        border-bottom: 1px solid var(--border-muted);
    }
    .markdown-body :global(h3) { font-size: 17px; }
    .markdown-body :global(p) { margin: 0 0 1em; }
    .markdown-body :global(ul),
    .markdown-body :global(ol) {
        margin: 0 0 1em;
        padding-left: 1.6em;
    }
    .markdown-body :global(li) { margin-bottom: 0.25em; }
    .markdown-body :global(code) {
        padding: 0.15em 0.35em;
        border-radius: 4px;
        background: var(--surface-muted);
        font-family: var(--mono);
        font-size: 0.88em;
    }
    .markdown-body :global(pre) {
        overflow-x: auto;
        padding: 12px 14px;
        margin: 0 0 1em;
        border: 1px solid var(--border-muted);
        border-radius: var(--radius);
        background: var(--surface-muted);
        font-family: var(--mono);
        font-size: 12.5px;
        line-height: 1.5;
    }
    .markdown-body :global(pre code) {
        padding: 0;
        background: transparent;
        font-size: inherit;
    }
    .markdown-body :global(blockquote) {
        margin: 0 0 1em;
        padding: 0 1em;
        border-left: 3px solid var(--border);
        color: var(--muted);
    }
    .markdown-body :global(table) {
        border-collapse: collapse;
        margin: 0 0 1em;
        width: 100%;
    }
    .markdown-body :global(th),
    .markdown-body :global(td) {
        padding: 6px 12px;
        border: 1px solid var(--border);
        text-align: left;
    }
    .markdown-body :global(th) { background: var(--surface-muted); font-weight: 600; }
    .markdown-body :global(img) { max-width: 100%; height: auto; }
    .markdown-body :global(img:not(a img)) { cursor: zoom-in; }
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
    .line-link {
        display: block;
        color: inherit;
        text-decoration: none;
        cursor: pointer;
    }
    .line-link:hover {
        color: var(--accent);
        text-decoration: none;
    }
    .code-row.highlighted {
        background: #fff8c5;
    }
    .code-row.highlighted .gutter {
        background: #fae17d;
        color: var(--text);
        font-weight: 600;
    }
    .code-cell {
        position: relative;
        padding: 0 12px;
        white-space: pre-wrap;
        word-break: break-word;
    }
    .code-cell.chip-line {
        box-shadow: inset 3px 0 0 var(--accent);
    }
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
    .badge-group,
    .composer-head {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    .composer-head {
        display: flex;
        margin-bottom: 6px;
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
