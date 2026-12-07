<script lang="ts">
    import {
        compute_ide_gutter,
        type LineRef,
        type PinnableItem,
        type SymbolDefinition,
        type SymbolInfo,
    } from '@/lib/diff';
    import { highlight_line } from '@/lib/highlight';
    import type { RenderedFile } from '@/lib/mapper/rust_to_python';
    import { relative_time } from '@/lib/scroll';
    import { highlight_code, peek_highlight } from '@/lib/syntax/highlighter';
    import { detect_language } from '@/lib/syntax/language';
    import { slice_html, type TokenLine } from '@/lib/syntax/tokens';
    import type { GitHubPullComment } from '@/lib/types';
    import { autofocus, comment_chip, type CommentChipTarget } from '@/lib/comment_chip';
    import CommentChip from '@/components/CommentChip.svelte';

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
        can_comment = false,
        on_add_comment,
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
        can_comment?: boolean;
        on_add_comment?: (input: { line: number; side: 'LEFT' | 'RIGHT'; body: string; in_reply_to?: number }) => Promise<void>;
        on_toggle_pin: (key: string) => void;
        on_symbol_hover?: (symbol: SymbolInfo, rect: DOMRect, pinned: boolean) => void;
        on_symbol_leave?: () => void;
        on_symbol_jump?: (def: SymbolDefinition) => void;
    } = $props();

    let hovered_item = $state<string | null>(null);
    let composing_line = $state<number | null>(null);
    let composer_text = $state('');
    let composer_saving = $state(false);
    let composer_error = $state<string | null>(null);
    let chip = $state<CommentChipTarget | null>(null);
    let replying_to = $state<number | null>(null);
    let reply_text = $state('');
    let reply_saving = $state(false);

    let using_pseudo = $derived(show_pseudocode && filename.endsWith('.rs') && new_rendered !== null);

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
    let syntax_lines = $state.raw<TokenLine[] | null>(null);

    $effect(() => {
        const lang = syntax_language;
        const code = head_raw;
        if (!lang || !code) {
            syntax_lines = null;
            return;
        }
        syntax_lines = peek_highlight(lang, code);
        let cancelled = false;
        void highlight_code(lang, code).then((result) => {
            if (!cancelled) syntax_lines = result;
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
            if (thread.root.line === null) continue;
            map.set(thread.root.line, [...(map.get(thread.root.line) ?? []), thread]);
        }
        return map;
    });

    function open_composer_from_chip() {
        if (!chip) return;
        composing_line = chip.line;
        composer_text = '';
        composer_error = null;
        chip = null;
    }

    async function submit_comment(line: number) {
        if (!composer_text.trim() || composer_saving || !on_add_comment) return;
        composer_saving = true;
        composer_error = null;
        try {
            await on_add_comment({ line, side: 'RIGHT', body: composer_text.trim() });
            composer_text = '';
            composing_line = null;
        } catch (err) {
            composer_error = err instanceof Error ? err.message : String(err);
        } finally {
            composer_saving = false;
        }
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

    function render_pin_rust(source: string): string {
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

<div class="ide-code-layout" class:has-pins={active_pins.length > 0}>
    <div class="ide-code-main">
        <table class="ide-table" use:comment_chip={{ enabled: can_comment, on_change: (target) => (chip = target) }}>
            <tbody onmouseleave={() => (hovered_item = null)}>
                {#each lines as line (line.display_number)}
                    {@const threads = threads_by_line.get(line.source_line) ?? []}
                    <tr
                        class="ide-row"
                        class:hovered-item={line.starts !== null && hovered_item === line.starts}
                        data-line={line.source_line}
                        data-display-line={line.display_number}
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
                            {line.display_number}
                        </td>
                        <td
                            class="ide-code"
                            class:chip-line={chip?.key === String(line.display_number)}
                            data-comment-cell={can_comment ? '' : undefined}
                            data-comment-key={line.display_number}
                            data-comment-line={line.source_line}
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
                                        &lt;&gt; {is_pinned ? 'Hide Rust' : 'Show Rust'}
                                    </button>
                                </span>
                            {/if}
                        </td>
                    </tr>
                    {#if threads.length > 0 || composing_line === line.source_line}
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
                                                                placeholder="Write a reply… (⌘Enter to post)"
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
                                    {#if composing_line === line.source_line}
                                        <div class="comment-card comment-form">
                                            <div class="comment-meta">
                                                <span class="muted-small">Comment on line {line.source_line}</span>
                                            </div>
                                            <textarea
                                                use:autofocus
                                                rows="3"
                                                placeholder="Leave a GitHub review comment… (⌘Enter to post)"
                                                bind:value={composer_text}
                                                onkeydown={(e) => {
                                                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                                        e.preventDefault();
                                                        void submit_comment(line.source_line);
                                                    }
                                                    if (e.key === 'Escape') composing_line = null;
                                                }}
                                            ></textarea>
                                            {#if composer_error}<p class="error-small">{composer_error}</p>{/if}
                                            <div class="comment-form-actions">
                                                <button type="button" class="comment-cancel" onclick={() => (composing_line = null)}>Cancel</button>
                                                <button
                                                    type="button"
                                                    class="comment-submit"
                                                    disabled={!composer_text.trim() || composer_saving}
                                                    onclick={() => void submit_comment(line.source_line)}
                                                >
                                                    {composer_saving ? 'Posting…' : 'Comment'}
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

    {#if active_pins.length > 0}
        <aside class="ide-pins-rail">
            {#each active_pins as item (item.key)}
                {@const pin_lines = item.source.split('\n')}
                <div class="pin-panel">
                    <div class="pin-header">
                        <span class="pin-label">Rust</span>
                        <span class="pin-name">{item.kind} {item.name}</span>
                        <button type="button" class="pin-close" onclick={() => on_toggle_pin(item.key)}>×</button>
                    </div>
                    <div class="pin-source">
                        <pre class="pin-numbers">{pin_lines.map((_, i) => item.start_line + i).join('\n')}</pre>
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        <pre class="pin-code">{@html render_pin_rust(item.source)}</pre>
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
</style>
