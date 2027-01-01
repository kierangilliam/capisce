<script lang="ts">
    import {
        compute_ide_gutter,
        type LineRef,
        type PinnableItem,
        type SymbolDefinition,
        type SymbolInfo,
    } from '@/lib/diff';
    import { hanging_indent } from '@/lib/code_display';
    import { phone_code } from '@/lib/phone_code.svelte';
    import { highlight_line } from '@/lib/highlight';
    import type { RenderedFile } from '@/lib/rendered';
    import { relative_time } from '@/lib/scroll';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { highlight_code, peek_highlight } from '@/lib/syntax/highlighter';
    import { detect_language } from '@/lib/syntax/language';
    import { slice_html, type TokenLine } from '@/lib/syntax/tokens';
    import type { Comment, CommentSide, GitHubPullComment } from '@/lib/types';
    import { viewport } from '@/lib/viewport.svelte';
    import { autofocus, comment_chip, type CommentChipTarget } from '@/lib/comment_chip';
    import {
        anchor_key,
        composer_label,
        first_row_by_anchor,
        private_threads_by_anchor,
        type CommentDestination,
    } from '@/lib/pr_comments';
    import { source_language_label } from '@/lib/pseudocode';
    import { change_block_starts } from '@/lib/review_nav';
    import CommentChip from '@/components/CommentChip.svelte';
    import CommentComposer from '@/components/CommentComposer.svelte';
    import PrivateCommentThread from '@/components/PrivateCommentThread.svelte';

    type CodePiece =
        | { kind: 'plain'; html: string }
        | { kind: 'symbol'; text: string; symbol: SymbolInfo; ref_kind: string };

    type IdeLine = {
        display_number: number;
        source_line: number;
        text: string;
        pieces: CodePiece[];
        item: string | null;
        starts: string | null;
        gutter: 'add' | 'modify' | null;
        deleted_after: boolean;
    };

    type CommentThread = { root: GitHubPullComment; replies: GitHubPullComment[] };

    let {
        filename,
        base_raw,
        head_raw,
        old_rendered = null,
        new_rendered = null,
        show_pseudocode = true,
        symbols = {},
        pins = [],
        comments = [],
        private_comments = [],
        can_comment = false,
        can_comment_private = false,
        on_add_comment,
        on_add_private_comment,
        on_resolve_private_comment,
        on_toggle_pin,
        on_symbol_hover,
        on_symbol_leave,
        on_symbol_jump,
    }: {
        filename: string;
        base_raw: string;
        head_raw: string;
        old_rendered?: RenderedFile | null;
        new_rendered?: RenderedFile | null;
        show_pseudocode?: boolean;
        symbols?: Record<string, SymbolInfo>;
        pins?: string[];
        comments?: GitHubPullComment[];
        private_comments?: Comment[];
        /** Whether GitHub review comments can be posted. */
        can_comment?: boolean;
        /** Whether private agent comments can be saved. */
        can_comment_private?: boolean;
        on_add_comment?: (input: { line: number; side: CommentSide; body: string; in_reply_to?: number }) => Promise<void>;
        on_add_private_comment?: (input: { line: number; side: CommentSide; body: string; parent_id?: number }) => Promise<void>;
        on_resolve_private_comment?: (comment_id: number) => Promise<void>;
        on_toggle_pin: (key: string) => void;
        on_symbol_hover?: (symbol: SymbolInfo, rect: DOMRect, pinned: boolean) => void;
        on_symbol_leave?: () => void;
        on_symbol_jump?: (def: SymbolDefinition) => void;
    } = $props();

    let hovered_item = $state<string | null>(null);
    // Keyed by display line: several pseudocode lines can map to the same source line.
    let composing = $state<{ display_number: number; line: number } | null>(null);
    let can_start_comment = $derived(can_comment || can_comment_private);
    let chip = $state<CommentChipTarget | null>(null);
    let replying_to = $state<number | null>(null);
    let reply_text = $state('');
    let reply_saving = $state(false);

    let using_pseudo = $derived(show_pseudocode && new_rendered !== null);
    let language = $derived(source_language_label(filename));

    let pinnable_items = $derived.by((): { map: Record<string, PinnableItem>; by_id: Map<number, string> } => {
        if (!using_pseudo || !new_rendered) return { map: {}, by_id: new Map() };
        const raw_lines = head_raw.split('\n');
        const by_id = new Map<number, string>();
        const map: Record<string, PinnableItem> = {};
        const counts = new Map<string, number>();

        for (const item of new_rendered.items) {
            const base_key = `new:${item.kind} ${item.name}`;
            const n = counts.get(base_key) ?? 0;
            counts.set(base_key, n + 1);
            const key = n === 0 ? base_key : `${base_key}#${n + 1}`;
            by_id.set(item.id, key);
        }
        for (const item of new_rendered.items) {
            const key = by_id.get(item.id)!;
            const parent = item.parent !== null ? (by_id.get(item.parent) ?? null) : null;
            map[key] = {
                key,
                kind: item.kind,
                name: item.name,
                start_line: item.start_line,
                source: raw_lines.slice(Math.max(0, item.start_line - 1), item.end_line).join('\n'),
                parent,
            };
        }
        return { map, by_id };
    });

    let gutter_map = $derived.by(() => {
        const old_text = using_pseudo && old_rendered
            ? old_rendered.lines.map((l) => l.text).join('\n')
            : base_raw;
        const new_text = using_pseudo && new_rendered
            ? new_rendered.lines.map((l) => l.text).join('\n')
            : head_raw;
        return compute_ide_gutter(old_text, new_text);
    });

    let syntax_language = $derived(using_pseudo ? null : detect_language(filename));
    // Only the worker result is written from the effect; a synchronous write during mount would re-run
    // every block of the file eagerly...
    let resolved_syntax = $state.raw<{ lang: string; code: string; lines: TokenLine[] | null } | null>(null);
    let syntax_lines = $derived.by((): TokenLine[] | null => {
        const lang = syntax_language;
        const code = head_raw;
        if (!lang || !code) return null;
        if (resolved_syntax?.lang === lang && resolved_syntax.code === code) return resolved_syntax.lines;
        return peek_highlight(lang, code);
    });

    $effect(() => {
        const lang = syntax_language;
        const code = head_raw;
        if (!lang || !code || peek_highlight(lang, code)) return;
        let cancelled = false;
        void highlight_code(lang, code).then((lines) => {
            if (!cancelled) resolved_syntax = { lang, code, lines };
        });
        return () => {
            cancelled = true;
        };
    });

    function build_pieces(text: string, refs: LineRef[]): CodePiece[] {
        const pieces: CodePiece[] = [];
        let cursor = 0;
        for (const ref of refs) {
            const sym = symbols[ref.symbol];
            if (!sym || ref.start < cursor) continue;
            if (ref.start > cursor) {
                pieces.push({ kind: 'plain', html: highlight_line(text.slice(cursor, ref.start)) });
            }
            pieces.push({
                kind: 'symbol',
                text: text.slice(ref.start, ref.end),
                symbol: sym,
                ref_kind: ref.kind,
            });
            cursor = ref.end;
        }
        if (cursor < text.length || pieces.length === 0) {
            pieces.push({ kind: 'plain', html: highlight_line(text.slice(cursor)) || '&nbsp;' });
        }
        return pieces;
    }

    let lines = $derived.by((): IdeLine[] => {
        const started = new Set<string>();
        if (using_pseudo && new_rendered) {
            return new_rendered.lines.map((pl, idx) => {
                const display_number = idx + 1;
                const item_key = pl.item !== null ? (pinnable_items.by_id.get(pl.item) ?? null) : null;
                const starts = item_key && pinnable_items.map[item_key] && !started.has(item_key) ? item_key : null;
                if (item_key) started.add(item_key);
                const refs: LineRef[] = pl.refs.map((r) => ({
                    start: r.start,
                    end: r.end,
                    symbol: r.name,
                    kind: r.kind,
                }));
                return {
                    display_number,
                    source_line: pl.source_line,
                    text: pl.text,
                    pieces: build_pieces(pl.text, refs),
                    item: item_key,
                    starts,
                    gutter: gutter_map.line_kind[display_number] ?? null,
                    deleted_after: gutter_map.deleted_after.has(display_number),
                };
            });
        }
        const raw_lines = head_raw ? head_raw.split('\n') : [];
        return raw_lines.map((text, idx) => {
            const display_number = idx + 1;
            return {
                display_number,
                source_line: display_number,
                text,
                pieces: [{ kind: 'plain', html: slice_html(text, syntax_lines?.[idx]) || '&nbsp;' }],
                item: null,
                starts: null,
                gutter: gutter_map.line_kind[display_number] ?? null,
                deleted_after: gutter_map.deleted_after.has(display_number),
            };
        });
    });

    // Rows that start a run of changed lines: the Shift+J/K targets in the IDE view.
    let change_block_lines = $derived.by(() => {
        const starts = change_block_starts(lines.map((line) => line.gutter !== null || line.deleted_after));
        return new Set(starts.map((index) => lines[index]!.display_number));
    });

    // Threads on a source line show once, under the first (pseudocode) line that maps to it.
    let thread_owner_lines = $derived(
        first_row_by_anchor(
            lines.map((line) => ({
                key: String(line.display_number),
                anchors: [{ side: 'RIGHT' as const, line: line.source_line }],
            })),
        ),
    );

    let private_threads = $derived(private_threads_by_anchor(private_comments));

    function owns_threads(line: IdeLine): boolean {
        return thread_owner_lines.get(anchor_key({ side: 'RIGHT', line: line.source_line })) === String(line.display_number);
    }

    let active_pins = $derived(pins.map((k) => pinnable_items.map[k]).filter((v): v is PinnableItem => Boolean(v)));

    let threads_by_line = $derived.by(() => {
        const roots = new Map<number, CommentThread>();
        const ordered: CommentThread[] = [];
        for (const comment of comments) {
            if (!comment.in_reply_to_id) {
                const thread: CommentThread = { root: comment, replies: [] };
                roots.set(comment.id, thread);
                ordered.push(thread);
            }
        }
        for (const comment of comments) {
            if (comment.in_reply_to_id) {
                roots.get(comment.in_reply_to_id)?.replies.push(comment);
            }
        }
        const map = new Map<number, CommentThread[]>();
        for (const thread of ordered) {
            if (thread.root.line === null || thread.root.side === 'LEFT') continue;
            map.set(thread.root.line, [...(map.get(thread.root.line) ?? []), thread]);
        }
        return map;
    });

    function open_composer_from_chip() {
        if (!chip) return;
        composing = { display_number: Number(chip.key), line: chip.line };
        chip = null;
    }

    async function submit_comment(destination: CommentDestination, body: string) {
        if (!composing) return;
        const input = { line: composing.line, side: 'RIGHT' as const, body };
        if (destination === 'github') {
            if (!on_add_comment) return;
            await on_add_comment(input);
        } else {
            if (!on_add_private_comment) return;
            await on_add_private_comment(input);
        }
        composing = null;
    }

    async function submit_reply(thread: CommentThread) {
        if (!reply_text.trim() || reply_saving || !on_add_comment) return;
        reply_saving = true;
        try {
            await on_add_comment({
                line: thread.root.line ?? 1,
                side: 'RIGHT',
                body: reply_text.trim(),
                in_reply_to: thread.root.id,
            });
            reply_text = '';
            replying_to = null;
        } finally {
            reply_saving = false;
        }
    }

    function render_pin_source(source: string): string {
        return source
            .split('\n')
            .map((line) => highlight_line(line) || ' ')
            .join('\n');
    }

    function handle_symbol_click(sym: SymbolInfo, event: MouseEvent) {
        if (sym.definitions.length === 1 && sym.definitions[0] && on_symbol_jump) {
            on_symbol_jump(sym.definitions[0]);
        } else if (on_symbol_hover) {
            on_symbol_hover(sym, (event.currentTarget as HTMLElement).getBoundingClientRect(), true);
        }
    }
</script>

<div
    class="ide-code-layout"
    class:has-pins={active_pins.length > 0}
    class:phone={viewport.compact}
    class:no-numbers={!phone_code.numbers}
    class:no-wrap={!phone_code.wrap}
>
    <div class="ide-code-main">
        <table class="ide-table" use:comment_chip={{ enabled: can_start_comment, on_change: (target) => (chip = target) }}>
            <tbody onmouseleave={() => (hovered_item = null)}>
                {#each lines as line (line.display_number)}
                    {@const owns = owns_threads(line)}
                    {@const threads = owns ? (threads_by_line.get(line.source_line) ?? []) : []}
                    {@const private_list = owns ? (private_threads.get(anchor_key({ side: 'RIGHT', line: line.source_line })) ?? []) : []}
                    {@const show_composer = composing?.display_number === line.display_number}
                    <tr
                        class="ide-row"
                        class:hovered-item={line.starts !== null && hovered_item === line.starts}
                        data-line={line.source_line}
                        data-display-line={line.display_number}
                        data-change-block={change_block_lines.has(line.display_number) ? 'true' : undefined}
                        onmouseenter={() => {
                            if (line.item) hovered_item = line.item;
                        }}
                    >
                        <td
                            class="ide-gutter"
                            class:gutter-add={line.gutter === 'add'}
                            class:gutter-modify={line.gutter === 'modify'}
                            class:gutter-delete-after={line.deleted_after}
                            title={line.gutter === 'add'
                                ? 'Added line'
                                : line.gutter === 'modify'
                                  ? 'Modified line'
                                  : line.deleted_after
                                    ? 'Deleted lines below'
                                    : undefined}
                        >
                            {#if phone_code.numbers}{line.display_number}{/if}
                        </td>
                        <td
                            class="ide-code"
                            style:--hang={viewport.compact && phone_code.wrap ? `${hanging_indent(line.text)}ch` : undefined}
                            class:chip-line={chip?.key === String(line.display_number)}
                            data-comment-cell={can_start_comment ? '' : undefined}
                            data-comment-key={line.display_number}
                            data-comment-line={line.source_line}
                            data-comment-side="RIGHT"
                        >
                            {#if chip?.key === String(line.display_number)}
                                <CommentChip target={chip} on_open={open_composer_from_chip} />
                            {/if}
                            {#each line.pieces as piece, idx (idx)}
                                {#if piece.kind === 'plain'}
                                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                                    {@html piece.html}
                                {:else}
                                    <button
                                        type="button"
                                        class="symbol-ref {piece.ref_kind}-ref"
                                        onmouseenter={(e) =>
                                            on_symbol_hover?.(piece.symbol, e.currentTarget.getBoundingClientRect(), false)}
                                        onmouseleave={() => on_symbol_leave?.()}
                                        onclick={(e) => handle_symbol_click(piece.symbol, e)}
                                    >{piece.text}</button>
                                {/if}
                            {/each}
                            {#if line.starts}
                                {@const is_pinned = pins.includes(line.starts)}
                                <span class="row-actions">
                                    <button
                                        type="button"
                                        class="row-action pin-open"
                                        onclick={() => on_toggle_pin(line.starts!)}
                                    >
                                        &lt;&gt; {is_pinned ? `Hide ${language}` : `Show ${language}`}
                                    </button>
                                </span>
                            {/if}
                        </td>
                    </tr>
                    {#if threads.length > 0 || private_list.length > 0 || show_composer}
                        <tr class="comment-row">
                            <td colspan="2">
                                <div class="comment-stack">
                                    {#each threads as thread (thread.root.id)}
                                        <div class="comment-card">
                                            {#each [thread.root, ...thread.replies] as entry (entry.id)}
                                                <div class="comment-entry">
                                                    <div class="comment-meta">
                                                        {#if entry.author_avatar_url}
                                                            <img class="avatar" src={entry.author_avatar_url} alt="" />
                                                        {/if}
                                                        <strong>{entry.author}</strong>
                                                        <span class="muted-small">{relative_time(entry.created_at)}</span>
                                                    </div>
                                                    <div class="comment-body">{entry.body}</div>
                                                </div>
                                            {/each}
                                            {#if can_comment}
                                                <div class="comment-reply-area">
                                                    {#if replying_to === thread.root.id}
                                                        <div class="comment-form">
                                                            <textarea
                                                                use:autofocus
                                                                rows="2"
                                                                placeholder="Write a reply… ({shortcut_label('mod+enter')} to post)"
                                                                bind:value={reply_text}
                                                                onkeydown={(e) => {
                                                                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                                                        e.preventDefault();
                                                                        void submit_reply(thread);
                                                                    }
                                                                    if (e.key === 'Escape') replying_to = null;
                                                                }}
                                                            ></textarea>
                                                            <div class="comment-form-actions">
                                                                <button type="button" class="comment-cancel" onclick={() => (replying_to = null)}>Cancel</button>
                                                                <button
                                                                    type="button"
                                                                    class="comment-submit"
                                                                    disabled={!reply_text.trim() || reply_saving}
                                                                    onclick={() => void submit_reply(thread)}
                                                                >
                                                                    {reply_saving ? 'Posting…' : 'Reply'}
                                                                </button>
                                                            </div>
                                                        </div>
                                                    {:else}
                                                        <button
                                                            type="button"
                                                            class="comment-reply-trigger"
                                                            onclick={() => {
                                                                replying_to = thread.root.id;
                                                                reply_text = '';
                                                            }}
                                                        >
                                                            Reply…
                                                        </button>
                                                    {/if}
                                                </div>
                                            {/if}
                                        </div>
                                    {/each}
                                    {#each private_list as thread (thread.root.id)}
                                        <PrivateCommentThread
                                            {thread}
                                            on_reply={(body, parent_id) =>
                                                on_add_private_comment?.({ line: thread.root.line, side: 'RIGHT', body, parent_id }) ??
                                                Promise.resolve()}
                                            on_resolve={(id) => on_resolve_private_comment?.(id) ?? Promise.resolve()}
                                        />
                                    {/each}
                                    {#if show_composer && composing}
                                        <CommentComposer
                                            label={composer_label({ side: 'RIGHT', line: composing.line }, using_pseudo ? language : null)}
                                            can_agent={can_comment_private && Boolean(on_add_private_comment)}
                                            can_github={can_comment && Boolean(on_add_comment)}
                                            on_submit={submit_comment}
                                            on_cancel={() => (composing = null)}
                                        />
                                    {/if}
                                </div>
                            </td>
                        </tr>
                    {/if}
                {/each}
            </tbody>
        </table>
    </div>

    {#if active_pins.length > 0}
        <aside class="ide-pins-rail">
            {#each active_pins as item (item.key)}
                {@const pin_lines = item.source.split('\n')}
                <div class="pin-panel">
                    <div class="pin-header">
                        <span class="pin-label">{language}</span>
                        <span class="pin-name">{item.kind} {item.name}</span>
                        <button type="button" class="pin-close" onclick={() => on_toggle_pin(item.key)}>×</button>
                    </div>
                    <div class="pin-source">
                        <pre class="pin-numbers">{pin_lines.map((_, i) => item.start_line + i).join('\n')}</pre>
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        <pre class="pin-code">{@html render_pin_source(item.source)}</pre>
                    </div>
                </div>
            {/each}
        </aside>
    {/if}
</div>

<style>
    .ide-code-layout {
        display: flex;
        min-height: 100%;
        background: var(--surface);
    }
    .ide-code-main {
        flex: 1;
        min-width: 0;
    }
    .ide-table {
        width: 100%;
        border-collapse: collapse;
        font: 12.5px/21px var(--mono);
    }
    .ide-row:hover {
        background: #f6f8fa;
    }
    .ide-row:global(.revealed) td {
        background: #fff8c5 !important;
    }
    .ide-gutter {
        position: relative;
        width: 56px;
        padding: 0 12px 0 10px;
        text-align: right;
        color: var(--muted);
        user-select: none;
        vertical-align: top;
        border-left: 3px solid transparent;
    }
    .ide-gutter.gutter-add {
        border-left-color: #2da44e;
        background: #e6ffec66;
    }
    .ide-gutter.gutter-modify {
        border-left-color: #0969da;
        background: #ddf4ff66;
    }
    .ide-gutter.gutter-delete-after::after {
        content: '';
        position: absolute;
        left: -3px;
        bottom: -4px;
        width: 0;
        height: 0;
        border-top: 4px solid transparent;
        border-bottom: 4px solid transparent;
        border-left: 6px solid #cf222e;
        z-index: 2;
    }
    .ide-code {
        position: relative;
        padding: 0 16px 0 12px;
        white-space: pre-wrap;
        word-break: break-word;
        vertical-align: top;
    }
    .ide-code.chip-line {
        box-shadow: inset 3px 0 0 var(--accent);
    }
    .symbol-ref {
        display: inline;
        padding: 0;
        margin: 0;
        border: none;
        background: none;
        font: inherit;
        color: #953800;
        text-decoration: underline;
        text-decoration-style: dotted;
        text-underline-offset: 2px;
        cursor: pointer;
    }
    .symbol-ref.function-ref { color: #8250df; }
    .symbol-ref:hover { background: #fff8c5; border-radius: 2px; }
    .row-actions {
        display: none;
        position: absolute;
        right: 12px;
        top: 0;
        z-index: 5;
        gap: 4px;
    }
    .ide-row.hovered-item .row-actions,
    .ide-row:hover .row-actions {
        display: inline-flex;
    }
    .row-action {
        height: 20px;
        padding: 0 7px;
        border: 1px solid var(--border);
        border-radius: 5px;
        background: var(--surface);
        color: var(--accent);
        font: 500 11px/1 var(--sans);
        cursor: pointer;
    }
    .ide-pins-rail {
        width: 38%;
        max-width: 520px;
        padding: 10px;
        border-left: 1px solid var(--border);
        background: var(--surface-muted);
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .pin-panel {
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--surface);
        overflow: hidden;
    }
    .pin-header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        background: var(--surface-muted);
        border-bottom: 1px solid var(--border);
        font: 600 11.5px var(--sans);
    }
    .pin-label { padding: 1px 6px; border-radius: 4px; background: #b45309; color: #fff; font-size: 10.5px; }
    .pin-name { flex: 1; font-family: var(--mono); }
    .pin-close { border: none; background: none; color: var(--muted); cursor: pointer; font-size: 15px; }
    .pin-source { display: grid; grid-template-columns: auto 1fr; font: 11.5px/18px var(--mono); }
    .pin-numbers { margin: 0; padding: 6px 8px; text-align: right; color: var(--muted); background: var(--surface-muted); user-select: none; }
    .pin-code { margin: 0; padding: 6px 10px; overflow-x: auto; }
    .comment-row td {
        padding: 8px 16px;
        background: var(--surface-muted);
        border-top: 1px solid var(--border-muted);
        border-bottom: 1px solid var(--border-muted);
    }
    .comment-stack { display: flex; flex-direction: column; gap: 8px; max-width: 680px; font-family: var(--sans); }
    .comment-card { border: 1px solid var(--border); border-radius: 8px; background: var(--surface); overflow: hidden; }
    .comment-entry { padding: 8px 12px; border-bottom: 1px solid var(--border-muted); }
    .comment-entry:last-child { border-bottom: none; }
    .comment-meta { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-size: 12px; }
    .avatar { width: 18px; height: 18px; border-radius: 50%; }
    .muted-small { color: var(--muted); font-size: 11.5px; }
    .comment-body { font-size: 13px; white-space: pre-wrap; }
    .comment-reply-area { padding: 6px 12px; background: var(--surface-muted); }
    .comment-reply-trigger { width: 100%; text-align: left; padding: 5px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--muted); font-size: 12px; cursor: pointer; }
    .comment-form { padding: 8px 10px; }
    .comment-form textarea { width: 100%; padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; font: 13px/1.4 var(--sans); }
    .comment-form-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }
    .comment-cancel { padding: 4px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); font-size: 12px; cursor: pointer; }
    .comment-submit { padding: 4px 10px; border: none; border-radius: 6px; background: var(--open); color: #fff; font-size: 12px; font-weight: 600; cursor: pointer; }
    .error-small { color: var(--danger); font-size: 12px; margin: 4px 0 0; }

    /* Phones: see PrDiffTable. The gutter keeps its change bars when the numbers are off. */
    .phone { flex-direction: column; }
    .phone .ide-code-main { flex: none; overflow-x: auto; overscroll-behavior-x: contain; container-type: inline-size; }
    .phone .ide-table { tab-size: 4; }
    .phone .ide-gutter { width: 40px; padding: 0 6px; }
    .phone.no-numbers .ide-gutter { width: 6px; padding: 0; }
    .phone .ide-code { padding-left: calc(8px + var(--hang, 0ch)); text-indent: calc(-1 * var(--hang, 0ch)); }
    .phone .ide-code :global(button),
    .phone .row-actions { text-indent: 0; }
    .phone.no-wrap .ide-table { width: max-content; min-width: 100%; }
    .phone.no-wrap .ide-code { white-space: pre; }
    .phone.no-wrap .ide-gutter { position: sticky; left: 0; z-index: 1; background-color: var(--surface); }
    .phone.no-wrap .ide-gutter.gutter-add { background-color: #f5fff7; }
    .phone.no-wrap .ide-gutter.gutter-modify { background-color: #f1fbff; }
    .phone .comment-row td { padding: 8px; }
    .phone .comment-stack { position: sticky; left: 8px; width: calc(100cqw - 16px); }
    .phone .ide-pins-rail { width: auto; max-width: none; border-top: 1px solid var(--border); border-left: 0; }
</style>
