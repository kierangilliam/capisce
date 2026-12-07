<script lang="ts">
    import {
        split_rows,
        type PinnableItem,
        type RichDiffHunk,
        type RichDiffLine,
        type SymbolDefinition,
        type SymbolInfo,
    } from '@/lib/diff';
    import { highlight_line } from '@/lib/highlight';
    import { relative_time } from '@/lib/scroll';
    import { highlight_code, peek_highlight } from '@/lib/syntax/highlighter';
    import { detect_language } from '@/lib/syntax/language';
    import { assign_hunk_tokens, hunk_side_texts, slice_html, type TokenLine } from '@/lib/syntax/tokens';
    import type { GitHubPullComment } from '@/lib/types';

    export type DiffLayout = 'split' | 'unified';
    type TableLayout = DiffLayout | 'single';

    type CodePiece =
        | { kind: 'plain'; html: string }
        | { kind: 'symbol'; text: string; symbol: SymbolInfo; ref_kind: string };

    type Side = { line: RichDiffLine; pieces: CodePiece[] } | null;

    type Row =
        | { kind: 'header'; key: string; hunk_key: string; header: string; additions: number; deletions: number }
        | {
              kind: 'line';
              key: string;
              hunk_key: string;
              left: Side;
              right: Side;
              item: string | null;
              pin: string | null;
              starts: string | null;
              is_changed: boolean;
              change_block_start: boolean;
          }
        | {
              kind: 'collapsed';
              key: string;
              review_key: string;
              label: string;
              additions: number;
              deletions: number;
          };

    type Segment = { pin: string | null; rows: Row[] };
    type CommentThread = { root: GitHubPullComment; replies: GitHubPullComment[] };

    let {
        hunks,
        filename = '',
        pseudocode = false,
        layout = 'split',
        narrow = false,
        symbols = {},
        items = {},
        pins = [],
        reviewed_items = [],
        hidden_items = [],
        comments = [],
        can_comment = false,
        on_add_comment,
        on_toggle_pin,
        on_toggle_reviewed_item,
        on_hide_reviewed_item,
        on_expand_reviewed_item,
        on_expand,
        on_symbol_hover,
        on_symbol_leave,
        on_symbol_jump,
    }: {
        hunks: RichDiffHunk[];
        filename?: string;
        pseudocode?: boolean;
        layout?: DiffLayout;
        narrow?: boolean;
        symbols?: Record<string, SymbolInfo>;
        items?: Record<string, PinnableItem>;
        pins?: string[];
        reviewed_items?: string[];
        hidden_items?: string[];
        comments?: GitHubPullComment[];
        can_comment?: boolean;
        on_add_comment?: (input: { line: number; side: 'LEFT' | 'RIGHT'; body: string; in_reply_to?: number }) => Promise<void>;
        on_toggle_pin: (key: string) => void;
        on_toggle_reviewed_item: (key: string) => void;
        on_hide_reviewed_item: (key: string) => void;
        on_expand_reviewed_item: (key: string) => void;
        on_expand?: () => void;
        on_symbol_hover?: (symbol: SymbolInfo, rect: DOMRect, pinned: boolean) => void;
        on_symbol_leave?: () => void;
        on_symbol_jump?: (def: SymbolDefinition) => void;
    } = $props();

    let hovered_item = $state<string | null>(null);
    let composing = $state<{ row_key: string; line: number; side: 'LEFT' | 'RIGHT' } | null>(null);
    let composer_text = $state('');
    let composer_saving = $state(false);
    let composer_error = $state<string | null>(null);

    let replying_to = $state<number | null>(null);
    let reply_text = $state('');
    let reply_saving = $state(false);
    let reply_error = $state<string | null>(null);

    function is_one_sided(list: RichDiffHunk[]): boolean {
        const all = list.flatMap((h) => h.lines);
        return all.length > 0 && (all.every((l) => l.kind === 'add') || all.every((l) => l.kind === 'delete'));
    }

    let effective_layout = $derived<TableLayout>(
        narrow ? 'unified' : is_one_sided(hunks) ? 'single' : layout,
    );
    let reviewed_set = $derived(new Set(reviewed_items));
    let collapsed_set = $derived(new Set(hidden_items));
    let shown_pins = $derived(new Set(pins.filter((key) => items[key] && !collapsed_set.has(key))));
    let beside = $derived(shown_pins.size > 0 && !narrow);
    let code_columns = $derived({ split: 4, unified: 3, single: 2 }[effective_layout]);
    let total_columns = $derived(code_columns + (beside ? 1 : 0));

    let threads_by_anchor = $derived.by(() => {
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
                const parent = roots.get(comment.in_reply_to_id);
                if (parent) parent.replies.push(comment);
            }
        }
        const by_anchor = new Map<string, CommentThread[]>();
        for (const thread of ordered) {
            if (thread.root.line === null) continue;
            const key = `${thread.root.side}:${thread.root.line}`;
            by_anchor.set(key, [...(by_anchor.get(key) ?? []), thread]);
        }
        return by_anchor;
    });

    type SideTokens = { old_tokens: TokenLine[] | null; new_tokens: TokenLine[] | null };

    let syntax_language = $derived(pseudocode || !filename ? null : detect_language(filename));
    let hunk_texts = $derived(syntax_language ? hunks.map((hunk) => hunk_side_texts(hunk.lines)) : []);
    let hunk_tokens = $state.raw<SideTokens[]>([]);

    $effect(() => {
        const lang = syntax_language;
        const texts = hunk_texts;
        if (!lang) {
            hunk_tokens = [];
            return;
        }
        hunk_tokens = texts.map(({ old_text, new_text }) => ({
            old_tokens: peek_highlight(lang, old_text),
            new_tokens: peek_highlight(lang, new_text),
        }));
        let cancelled = false;
        void Promise.all(
            texts.map(async ({ old_text, new_text }) => {
                const [old_tokens, new_tokens] = await Promise.all([
                    highlight_code(lang, old_text),
                    highlight_code(lang, new_text),
                ]);
                return { old_tokens, new_tokens };
            }),
        ).then((result) => {
            if (!cancelled) hunk_tokens = result;
        });
        return () => {
            cancelled = true;
        };
    });

    let line_tokens = $derived.by(() => {
        const map = new Map<RichDiffLine, TokenLine>();
        hunks.forEach((hunk, index) => {
            const side = hunk_tokens[index];
            if (side) assign_hunk_tokens(hunk.lines, side.old_tokens, side.new_tokens, map);
        });
        return map;
    });

    function build_pieces(line: RichDiffLine): CodePiece[] {
        const tokens = line_tokens.get(line);
        const pieces: CodePiece[] = [];
        let cursor = 0;
        for (const ref of line.refs) {
            const sym = symbols[ref.symbol];
            if (!sym || ref.start < cursor) continue;
            if (ref.start > cursor) {
                pieces.push({ kind: 'plain', html: slice_html(line.text, tokens, cursor, ref.start) });
            }
            pieces.push({
                kind: 'symbol',
                text: line.text.slice(ref.start, ref.end),
                symbol: sym,
                ref_kind: ref.kind,
            });
            cursor = ref.end;
        }
        if (cursor < line.text.length || pieces.length === 0) {
            pieces.push({ kind: 'plain', html: slice_html(line.text, tokens, cursor) || '&nbsp;' });
        }
        return pieces;
    }

    function innermost_pin(key: string | null): string | null {
        for (let current = key; current !== null; current = items[current]?.parent ?? null) {
            if (shown_pins.has(current)) return current;
        }
        return null;
    }

    function collapsed_owner(key: string | null, set: Set<string>): string | null {
        for (let current = key; current !== null; current = items[current]?.parent ?? null) {
            if (set.has(current)) return current;
        }
        return null;
    }

    let rows = $derived.by((): Row[] => {
        const started = new Set<string>();
        const make_side = (line: RichDiffLine | null): Side => (line ? { line, pieces: build_pieces(line) } : null);
        const raw: Row[] = [];

        hunks.forEach((hunk, hunk_index) => {
            const hunk_key = `hunk:${hunk_index}:${hunk.header}`;
            const pairs =
                effective_layout === 'split'
                    ? split_rows(hunk.lines)
                    : hunk.lines.map((line) => ({ left: line, right: line }));
            const additions = hunk.lines.filter((l) => l.kind === 'add').length;
            const deletions = hunk.lines.filter((l) => l.kind === 'delete').length;

            raw.push({ kind: 'header', key: `hunk-${hunk_index}`, hunk_key, header: hunk.header, additions, deletions });

            let prev_changed = false;
            pairs.forEach((pair, pair_index) => {
                const item = pair.right?.item ?? pair.left?.item ?? null;
                const starts = item !== null && items[item] && !started.has(item) ? item : null;
                if (item !== null) started.add(item);

                const left_side = effective_layout === 'split' ? make_side(pair.left) : null;
                const right_side = make_side(pair.right);
                const is_changed =
                    (left_side !== null && left_side.line.kind !== 'context') ||
                    (right_side !== null && right_side.line.kind !== 'context');
                const change_block_start = is_changed && !prev_changed;
                prev_changed = is_changed;

                raw.push({
                    kind: 'line',
                    key: `${hunk_index}-${pair_index}`,
                    hunk_key,
                    left: left_side,
                    right: right_side,
                    item,
                    pin: innermost_pin(item),
                    starts,
                    is_changed,
                    change_block_start,
                });
            });
        });

        if (collapsed_set.size === 0) return raw;

        const out: Row[] = [];
        let index = 0;
        while (index < raw.length) {
            const row = raw[index]!;
            if (row.kind === 'header' && collapsed_set.has(row.hunk_key)) {
                const hk = row.hunk_key;
                index++;
                while (index < raw.length && raw[index]?.kind === 'line' && (raw[index] as Extract<Row, { kind: 'line' }>).hunk_key === hk) {
                    index++;
                }
                out.push({
                    kind: 'collapsed',
                    key: `collapsed-${hk}`,
                    review_key: hk,
                    label: row.header,
                    additions: row.additions,
                    deletions: row.deletions,
                });
                continue;
            }
            if (row.kind === 'line') {
                const owner = collapsed_owner(row.item, collapsed_set);
                if (owner) {
                    let additions = 0;
                    let deletions = 0;
                    let end = index;
                    while (end < raw.length) {
                        const cand = raw[end];
                        if (!cand || cand.kind !== 'line') break;
                        const cand_owner = collapsed_owner(cand.item, collapsed_set);
                        if (cand_owner === owner) {
                            if (cand.right?.line.kind === 'add') additions++;
                            if (cand.left?.line.kind === 'delete' || cand.right?.line.kind === 'delete') deletions++;
                            end++;
                            continue;
                        }
                        break;
                    }
                    const meta = items[owner];
                    const kind_label = meta?.kind === 'function' ? 'fn' : (meta?.kind ?? 'item');
                    out.push({
                        kind: 'collapsed',
                        key: `collapsed-${owner}-${index}`,
                        review_key: owner,
                        label: meta ? `${kind_label} ${meta.name}` : owner,
                        additions,
                        deletions,
                    });
                    index = end;
                    continue;
                }
            }
            out.push(row);
            index++;
        }
        return out;
    });

    let reviewed_row_keys = $derived.by(() => {
        const result = new Set<string>();
        if (reviewed_set.size === 0) return result;
        for (const row of rows) {
            if (row.kind !== 'line') continue;
            if (reviewed_set.has(row.hunk_key) || collapsed_owner(row.item, reviewed_set)) {
                result.add(row.key);
            }
        }
        return result;
    });

    let segments = $derived.by((): Segment[] => {
        const segs: Segment[] = [];
        for (const row of rows) {
            const pin = row.kind === 'line' ? row.pin : null;
            const last = segs.at(-1);
            const is_break = row.kind !== 'line' || !last || last.pin !== pin || last.rows[0]?.kind !== 'line';
            if (is_break) segs.push({ pin, rows: [row] });
            else last.rows.push(row);
        }
        return segs;
    });

    function row_threads(row: Extract<Row, { kind: 'line' }>): CommentThread[] {
        const reveal_line =
            row.right && row.right.line.kind !== 'delete'
                ? (row.right.line.source_line ?? row.right.line.new_number)
                : null;
        const left_line =
            row.left && row.left.line.kind === 'delete'
                ? (row.left.line.source_line ?? row.left.line.old_number)
                : null;
        return [
            ...(left_line !== null ? (threads_by_anchor.get(`LEFT:${left_line}`) ?? []) : []),
            ...(reveal_line !== null ? (threads_by_anchor.get(`RIGHT:${reveal_line}`) ?? []) : []),
        ];
    }

    function row_has_comments(row: Row): boolean {
        if (row.kind !== 'line') return false;
        return composing?.row_key === row.key || row_threads(row).length > 0;
    }

    function marker_for(kind: RichDiffLine['kind']): string {
        if (kind === 'add') return '+';
        if (kind === 'delete') return '−';
        return ' ';
    }

    async function submit_new_comment() {
        if (!composing || !composer_text.trim() || composer_saving || !on_add_comment) return;
        composer_saving = true;
        composer_error = null;
        try {
            await on_add_comment({ line: composing.line, side: composing.side, body: composer_text.trim() });
            composer_text = '';
            composing = null;
        } catch (err) {
            composer_error = err instanceof Error ? err.message : String(err);
        } finally {
            composer_saving = false;
        }
    }

    async function submit_reply(thread: CommentThread) {
        if (!reply_text.trim() || reply_saving || !on_add_comment) return;
        reply_saving = true;
        reply_error = null;
        try {
            await on_add_comment({
                line: thread.root.line ?? 1,
                side: thread.root.side === 'LEFT' ? 'LEFT' : 'RIGHT',
                body: reply_text.trim(),
                in_reply_to: thread.root.id,
            });
            reply_text = '';
            replying_to = null;
        } catch (err) {
            reply_error = err instanceof Error ? err.message : String(err);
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

{#snippet code_pieces(pieces: CodePiece[])}
    {#each pieces as piece, idx (idx)}
        {#if piece.kind === 'plain'}
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {@html piece.html}
        {:else}
            <button
                type="button"
                class="symbol-ref {piece.ref_kind}-ref"
                onmouseenter={(e) => on_symbol_hover?.(piece.symbol, e.currentTarget.getBoundingClientRect(), false)}
                onmouseleave={() => on_symbol_leave?.()}
                onclick={(e) => handle_symbol_click(piece.symbol, e)}
            >{piece.text}</button>
        {/if}
    {/each}
{/snippet}

{#snippet item_action_bar(item_key: string)}
    {@const is_pinned = shown_pins.has(item_key)}
    {@const is_rev = reviewed_set.has(item_key)}
    <span class="row-actions">
        <button
            type="button"
            class="row-action"
            class:reviewed={is_rev}
            onclick={() => on_toggle_reviewed_item(item_key)}
        >
            ✓ {is_rev ? 'Reviewed' : 'Mark reviewed'}
        </button>
        <button
            type="button"
            class="row-action"
            onclick={() => on_hide_reviewed_item(item_key)}
        >
            {is_rev ? 'Hide' : 'Mark reviewed & hide'}
        </button>
        <button
            type="button"
            class="row-action pin-open"
            onclick={() => on_toggle_pin(item_key)}
        >
            &lt;&gt; {is_pinned ? 'Hide Rust' : 'Show Rust'}
        </button>
    </span>
{/snippet}

{#snippet pin_panel_view(item: PinnableItem)}
    {@const pin_lines = item.source.split('\n')}
    <div class="pin-panel">
        <div class="pin-header">
            <span class="pin-label">Rust</span>
            <span class="pin-name">{item.kind} {item.name}</span>
            <button
                type="button"
                class="pin-close"
                aria-label="Close Rust for {item.name}"
                onclick={() => on_toggle_pin(item.key)}
            >
                ×
            </button>
        </div>
        <div class="pin-source">
            <pre class="pin-numbers">{pin_lines.map((_, i) => item.start_line + i).join('\n')}</pre>
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            <pre class="pin-code">{@html render_pin_rust(item.source)}</pre>
        </div>
    </div>
{/snippet}

<table class="diff {effective_layout}" class:has-pins={beside}>
    <colgroup>
        {#if effective_layout === 'split'}
            <col class="num-col" />
            <col />
            <col class="num-col" />
            <col />
        {:else if effective_layout === 'unified'}
            <col class="num-col" />
            <col class="num-col" />
            <col />
        {:else}
            <col class="num-col" />
            <col />
        {/if}
        {#if beside}
            <col class="pin-col" />
        {/if}
    </colgroup>
    <tbody onmouseleave={() => (hovered_item = null)}>
        {#each segments as segment, seg_idx (seg_idx)}
            {@const pin_item = segment.pin ? items[segment.pin] : undefined}
            {@const span_rows = segment.rows.reduce((sum, r) => sum + 1 + (row_has_comments(r) ? 1 : 0), 0)}
            {#each segment.rows as row, row_idx (row.key)}
                {#if row.kind === 'header'}
                    {@const hunk_rev = reviewed_set.has(row.hunk_key)}
                    {@const gutter_span = effective_layout === 'unified' ? 2 : 1}
                    <tr class="hunk-row">
                        <td class="hunk-gutter" colspan={gutter_span}>
                            {#if on_expand}
                                <button
                                    type="button"
                                    class="hunk-expand"
                                    title="Show the whole file"
                                    aria-label="Show the whole file"
                                    onclick={on_expand}
                                >
                                    ⇕
                                </button>
                            {/if}
                        </td>
                        <td class="hunk-text" colspan={total_columns - gutter_span}>
                            <span class="hunk-bar">
                                <span class="hunk-label">{row.header}</span>
                                <span class="hunk-actions">
                                    <button
                                        type="button"
                                        class="hunk-action"
                                        class:reviewed={hunk_rev}
                                        onclick={() => on_toggle_reviewed_item(row.hunk_key)}
                                    >
                                        ✓ {hunk_rev ? 'Reviewed' : 'Mark reviewed'}
                                    </button>
                                    <button
                                        type="button"
                                        class="hunk-action"
                                        onclick={() => on_hide_reviewed_item(row.hunk_key)}
                                    >
                                        {hunk_rev ? 'Hide' : 'Mark reviewed & hide'}
                                    </button>
                                </span>
                            </span>
                        </td>
                    </tr>
                {:else if row.kind === 'collapsed'}
                    <tr class="reviewed-collapsed">
                        <td colspan={total_columns}>
                            <div class="reviewed-collapsed-bar">
                                <button
                                    type="button"
                                    class="reviewed-expand-main"
                                    onclick={() => on_expand_reviewed_item(row.review_key)}
                                >
                                    <span>▸</span>
                                    <span class="reviewed-check">✓</span>
                                    <span class="reviewed-label">{row.label}</span>
                                    <span class="reviewed-counts">
                                        {#if row.additions > 0}<span class="stat-add">+{row.additions}</span>{/if}
                                        {#if row.deletions > 0}<span class="stat-del">−{row.deletions}</span>{/if}
                                    </span>
                                </button>
                                <span class="reviewed-collapsed-actions">
                                    <button type="button" class="reviewed-link" onclick={() => on_expand_reviewed_item(row.review_key)}>Expand</button>
                                    <button type="button" class="reviewed-link" onclick={() => on_toggle_reviewed_item(row.review_key)}>Unmark</button>
                                </span>
                            </div>
                        </td>
                    </tr>
                {:else}
                    {@const is_rev_line = reviewed_row_keys.has(row.key)}
                    {@const button_on_right = row.right?.line.item === row.starts}
                    {@const reveal_line = row.right && row.right.line.kind !== 'delete' ? (row.right.line.source_line ?? row.right.line.new_number) : null}
                    {@const threads = row_threads(row)}
                    {@const show_composer = composing?.row_key === row.key}
                    <tr
                        class="line"
                        class:reviewed-line={is_rev_line}
                        class:hovered-item={row.starts !== null && hovered_item === row.starts}
                        data-line={reveal_line ?? undefined}
                        data-item={row.item ?? undefined}
                        data-starts={row.starts ?? undefined}
                        data-change-block={row.change_block_start ? 'true' : undefined}
                        onmouseenter={() => {
                            if (row.item) hovered_item = row.item;
                        }}
                    >
                        {#if effective_layout === 'split'}
                            <td class="num {row.left?.line.kind ?? 'empty'}">{row.left?.line.old_number ?? ''}</td>
                            <td class="code {row.left?.line.kind ?? 'empty'}">
                                {#if row.left}
                                    {@const left_target = row.left.line.source_line ?? row.left.line.old_number}
                                    {#if can_comment && left_target !== null}
                                        <button
                                            type="button"
                                            class="comment-add"
                                            title="Comment on line {left_target}"
                                            onclick={() => {
                                                composing = { row_key: row.key, line: left_target, side: 'LEFT' };
                                                composer_text = '';
                                                composer_error = null;
                                            }}
                                        >+</button>
                                    {/if}
                                    <span class="marker">{marker_for(row.left.line.kind)}</span>
                                    {@render code_pieces(row.left.pieces)}
                                    {#if !button_on_right && row.starts && row.left.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                            <td class="num {row.right?.line.kind ?? 'empty'}">{row.right?.line.new_number ?? ''}</td>
                            <td class="code {row.right?.line.kind ?? 'empty'}">
                                {#if row.right}
                                    {@const right_target = row.right.line.source_line ?? row.right.line.new_number}
                                    {#if can_comment && right_target !== null}
                                        <button
                                            type="button"
                                            class="comment-add"
                                            title="Comment on line {right_target}"
                                            onclick={() => {
                                                composing = { row_key: row.key, line: right_target, side: 'RIGHT' };
                                                composer_text = '';
                                                composer_error = null;
                                            }}
                                        >+</button>
                                    {/if}
                                    <span class="marker">{marker_for(row.right.line.kind)}</span>
                                    {@render code_pieces(row.right.pieces)}
                                    {#if button_on_right && row.starts && row.right.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                        {:else if effective_layout === 'single'}
                            {@const line_kind = row.right?.line.kind ?? 'empty'}
                            {@const side_name = row.right?.line.kind === 'delete' ? 'LEFT' : 'RIGHT'}
                            <td class="num {line_kind}">{row.right?.line.new_number ?? row.right?.line.old_number ?? ''}</td>
                            <td class="code {line_kind}">
                                {#if row.right}
                                    {@const target = row.right.line.source_line ?? row.right.line.new_number ?? row.right.line.old_number}
                                    {#if can_comment && target !== null}
                                        <button
                                            type="button"
                                            class="comment-add"
                                            title="Comment on line {target}"
                                            onclick={() => {
                                                composing = { row_key: row.key, line: target, side: side_name };
                                                composer_text = '';
                                                composer_error = null;
                                            }}
                                        >+</button>
                                    {/if}
                                    <span class="marker">{marker_for(row.right.line.kind)}</span>
                                    {@render code_pieces(row.right.pieces)}
                                    {#if row.starts && row.right.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                        {:else}
                            {@const line_kind = row.right?.line.kind ?? 'empty'}
                            {@const side_name = row.right?.line.kind === 'delete' ? 'LEFT' : 'RIGHT'}
                            <td class="num {line_kind}">{row.right?.line.old_number ?? ''}</td>
                            <td class="num {line_kind}">{row.right?.line.new_number ?? ''}</td>
                            <td class="code {line_kind}">
                                {#if row.right}
                                    {@const target = row.right.line.source_line ?? row.right.line.new_number ?? row.right.line.old_number}
                                    {#if can_comment && target !== null}
                                        <button
                                            type="button"
                                            class="comment-add"
                                            title="Comment on line {target}"
                                            onclick={() => {
                                                composing = { row_key: row.key, line: target, side: side_name };
                                                composer_text = '';
                                                composer_error = null;
                                            }}
                                        >+</button>
                                    {/if}
                                    <span class="marker">{marker_for(row.right.line.kind)}</span>
                                    {@render code_pieces(row.right.pieces)}
                                    {#if row.starts && row.right.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                        {/if}

                        {#if beside && row_idx === 0}
                            <td class={pin_item ? 'pin-cell' : 'pin-empty'} rowspan={span_rows}>
                                {#if pin_item}
                                    {@render pin_panel_view(pin_item)}
                                {/if}
                            </td>
                        {/if}
                    </tr>

                    {#if threads.length > 0 || show_composer}
                        <tr class="comment-row">
                            <td colspan={code_columns}>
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
                                                            {#if reply_error}<p class="error-small">{reply_error}</p>{/if}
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
                                                                reply_error = null;
                                                            }}
                                                        >
                                                            Reply…
                                                        </button>
                                                    {/if}
                                                </div>
                                            {/if}
                                        </div>
                                    {/each}

                                    {#if show_composer && composing}
                                        <div class="comment-card comment-form">
                                            <div class="comment-meta">
                                                <span class="muted-small">Comment on line {composing.line}</span>
                                            </div>
                                            <textarea
                                                rows="3"
                                                placeholder="Leave a GitHub review comment… (⌘Enter to post)"
                                                bind:value={composer_text}
                                                onkeydown={(e) => {
                                                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                                        e.preventDefault();
                                                        void submit_new_comment();
                                                    }
                                                    if (e.key === 'Escape') composing = null;
                                                }}
                                            ></textarea>
                                            {#if composer_error}<p class="error-small">{composer_error}</p>{/if}
                                            <div class="comment-form-actions">
                                                <button type="button" class="comment-cancel" onclick={() => (composing = null)}>Cancel</button>
                                                <button
                                                    type="button"
                                                    class="comment-submit"
                                                    disabled={!composer_text.trim() || composer_saving}
                                                    onclick={() => void submit_new_comment()}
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
                {/if}
            {/each}

            {#if !beside && pin_item}
                <tr class="pin-row">
                    <td colspan={code_columns}>
                        {@render pin_panel_view(pin_item)}
                    </td>
                </tr>
            {/if}
        {/each}
    </tbody>
</table>

<style>
    .diff {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        font: 12px/20px var(--mono);
    }
    .num-col {
        width: 48px;
    }
    .pin-col {
        width: 34%;
    }
    .num {
        padding: 0 8px;
        text-align: right;
        color: var(--muted);
        user-select: none;
        vertical-align: top;
    }
    .num.add { background: #ccffd8; color: #1a7f37; }
    .num.delete { background: #ffd7d5; color: #cf222e; }
    .num.empty { background: var(--surface-muted); }
    .code {
        position: relative;
        padding: 0 10px 0 22px;
        white-space: pre-wrap;
        word-break: break-word;
        overflow-wrap: anywhere;
        vertical-align: top;
    }
    .code.add { background: #e6ffec; }
    .code.delete { background: #ffebe9; }
    .code.empty { background: var(--surface-muted); }
    .marker {
        position: absolute;
        left: 8px;
        user-select: none;
        color: var(--muted);
    }
    .code.add .marker { color: #1a7f37; }
    .code.delete .marker { color: #cf222e; }
    .line.reviewed-line td {
        opacity: 0.45;
    }
    .line:global(.nav-highlight) td {
        box-shadow: inset 0 2px 0 #f59e0b, inset 0 -2px 0 #f59e0b;
    }
    .line:global(.revealed) td {
        background: #fff8c5 !important;
    }
    .hunk-row td {
        background: #ddf4ff;
        color: var(--muted);
        border-top: 1px solid var(--border-muted);
        border-bottom: 1px solid var(--border-muted);
    }
    .hunk-gutter {
        text-align: center;
        padding: 0;
    }
    .hunk-expand {
        width: 100%;
        height: 24px;
        border: none;
        background: none;
        color: var(--muted);
        cursor: pointer;
        font-size: 13px;
    }
    .hunk-expand:hover {
        background: #b6e3ff;
        color: var(--accent);
    }
    .hunk-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 2px 10px;
    }
    .hunk-actions {
        display: inline-flex;
        gap: 4px;
        opacity: 0;
        transition: opacity 0.1s;
    }
    .hunk-row:hover .hunk-actions,
    .hunk-action.reviewed {
        opacity: 1;
    }
    .hunk-action,
    .row-action {
        height: 22px;
        padding: 0 7px;
        border: 1px solid var(--border);
        border-radius: 5px;
        background: var(--surface);
        color: var(--text);
        font: 500 11px/1 var(--sans);
        cursor: pointer;
        white-space: nowrap;
    }
    .hunk-action:hover,
    .row-action:hover {
        background: var(--hover);
    }
    .hunk-action.reviewed,
    .row-action.reviewed {
        background: #dafbe1;
        border-color: #4ac26b;
        color: #1a7f37;
    }
    .row-action.pin-open {
        color: var(--accent);
    }
    .row-actions {
        display: none;
        position: absolute;
        right: 8px;
        bottom: calc(100% - 1px);
        z-index: 6;
        align-items: center;
        gap: 4px;
        padding-bottom: 3px;
    }
    .line.hovered-item .row-actions,
    .line:hover .row-actions {
        display: inline-flex;
    }
    .reviewed-collapsed td {
        padding: 0;
        background: var(--surface-muted);
        border-top: 1px solid var(--border-muted);
        border-bottom: 1px solid var(--border-muted);
    }
    .reviewed-collapsed-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 12px;
        font-family: var(--sans);
        font-size: 12px;
    }
    .reviewed-expand-main {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: none;
        background: none;
        color: var(--muted);
        cursor: pointer;
        padding: 0;
    }
    .reviewed-check { color: #1a7f37; font-weight: 700; }
    .reviewed-label { font-family: var(--mono); color: var(--text); }
    .reviewed-counts { display: inline-flex; gap: 4px; font-family: var(--mono); font-size: 11px; }
    .stat-add { color: #1a7f37; font-weight: 600; }
    .stat-del { color: var(--danger); font-weight: 600; }
    .reviewed-collapsed-actions { display: inline-flex; gap: 8px; }
    .reviewed-link {
        border: none;
        background: none;
        color: var(--accent);
        font-size: 12px;
        cursor: pointer;
    }
    .reviewed-link:hover { text-decoration: underline; }
    .comment-add {
        display: none;
        position: absolute;
        left: -9px;
        top: 1px;
        z-index: 4;
        width: 18px;
        height: 18px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: var(--accent);
        color: #fff;
        font: 700 13px/1 var(--sans);
        cursor: pointer;
    }
    .code:hover .comment-add {
        display: inline-flex;
        align-items: center;
        justify-content: center;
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
    .pin-cell {
        vertical-align: top;
        padding: 4px;
        background: var(--surface-muted);
        border-left: 1px solid var(--border);
    }
    .pin-empty {
        background: var(--surface-muted);
        border-left: 1px solid var(--border-muted);
    }
    .pin-panel {
        position: sticky;
        top: 52px;
        max-height: calc(100vh - 140px);
        overflow: auto;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--surface);
        box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
    }
    .pin-header {
        position: sticky;
        top: 0;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        background: var(--surface-muted);
        border-bottom: 1px solid var(--border);
        font: 600 11.5px var(--sans);
    }
    .pin-label {
        padding: 1px 6px;
        border-radius: 4px;
        background: #b45309;
        color: #fff;
        font-size: 10.5px;
    }
    .pin-name { flex: 1; font-family: var(--mono); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pin-close { border: none; background: none; color: var(--muted); cursor: pointer; font-size: 15px; line-height: 1; }
    .pin-source {
        display: grid;
        grid-template-columns: auto 1fr;
        font: 11.5px/18px var(--mono);
    }
    .pin-numbers {
        margin: 0;
        padding: 6px 8px;
        text-align: right;
        color: var(--muted);
        background: var(--surface-muted);
        user-select: none;
    }
    .pin-code {
        margin: 0;
        padding: 6px 10px;
        overflow-x: auto;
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
        border: 1px solid var(--border);
        border-radius: 8px;
        background: var(--surface);
        overflow: hidden;
    }
    .comment-entry { padding: 8px 12px; border-bottom: 1px solid var(--border-muted); }
    .comment-entry:last-child { border-bottom: none; }
    .comment-meta { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-size: 12px; }
    .avatar { width: 18px; height: 18px; border-radius: 50%; }
    .muted-small { color: var(--muted); font-size: 11.5px; }
    .comment-body { font-size: 13px; white-space: pre-wrap; line-height: 1.45; }
    .comment-reply-area { padding: 6px 12px; background: var(--surface-muted); }
    .comment-reply-trigger {
        width: 100%;
        text-align: left;
        padding: 5px 8px;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--surface);
        color: var(--muted);
        font-size: 12px;
        cursor: pointer;
    }
    .comment-form { padding: 8px 10px; }
    .comment-form textarea {
        width: 100%;
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: 6px;
        font: 13px/1.4 var(--sans);
        background: var(--surface);
    }
    .comment-form-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }
    .comment-cancel {
        padding: 4px 10px;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--surface);
        font-size: 12px;
        cursor: pointer;
    }
    .comment-submit {
        padding: 4px 10px;
        border: none;
        border-radius: 6px;
        background: var(--open);
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }
    .comment-submit:disabled { opacity: 0.5; cursor: default; }
    .error-small { color: var(--danger); font-size: 12px; margin: 4px 0 0; }
</style>
