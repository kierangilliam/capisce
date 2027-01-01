<script lang="ts">
    import {
        inline_changes,
        split_rows,
        type CharRange,
        type PinnableItem,
        type RichDiffHunk,
        type RichDiffLine,
        type SymbolDefinition,
        type SymbolInfo,
    } from '@/lib/diff';
    import { hanging_indent } from '@/lib/code_display';
    import { phone_code } from '@/lib/phone_code.svelte';
    import { highlight_line } from '@/lib/highlight';
    import { source_language_label } from '@/lib/pseudocode';
    import { relative_time } from '@/lib/scroll';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { highlight_code, peek_highlight } from '@/lib/syntax/highlighter';
    import { detect_language } from '@/lib/syntax/language';
    import { hunk_key as make_hunk_key } from '@/lib/style_hunks';
    import { assign_hunk_tokens, hunk_side_texts, mark_ranges, slice_html, type TokenLine } from '@/lib/syntax/tokens';
    import type { Comment, CommentSide, GitHubPullComment } from '@/lib/types';
    import { viewport } from '@/lib/viewport.svelte';
    import { autofocus, comment_chip, type CommentChipTarget } from '@/lib/comment_chip';
    import {
        anchor_key,
        comment_anchor,
        composer_label,
        first_row_by_anchor,
        private_threads_by_anchor,
        type CommentAnchor,
        type CommentDestination,
        type PrivateThread,
    } from '@/lib/pr_comments';
    import CommentChip from '@/components/CommentChip.svelte';
    import CommentComposer from '@/components/CommentComposer.svelte';
    import PrivateCommentThread from '@/components/PrivateCommentThread.svelte';

    export type DiffLayout = 'split' | 'unified';
    type TableLayout = DiffLayout | 'single';

    type CodePiece =
        | { kind: 'plain'; html: string }
        | { kind: 'symbol'; text: string; symbol: SymbolInfo; ref_kind: string; changed: boolean };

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
              /** Anchor of the left split cell; in unified / single layouts the one cell uses `right_anchor`. */
              left_anchor: CommentAnchor | null;
              right_anchor: CommentAnchor | null;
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
    type SideComments = { github: CommentThread[]; private: PrivateThread[] };
    type PrivateCommentInput = { line: number; side: CommentSide; body: string; parent_id?: number };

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
        style_hunks = [],
        hidden_items = [],
        comments = [],
        private_comments = [],
        can_comment = false,
        can_comment_private = false,
        on_add_comment,
        on_add_private_comment,
        on_resolve_private_comment,
        on_toggle_pin,
        on_toggle_reviewed_item,
        on_hide_reviewed_item,
        on_expand_reviewed_item,
        on_expand,
        more_below = true,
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
        /** Hunks the review settings mark reviewed because they only change CSS in style blocks. */
        style_hunks?: string[];
        hidden_items?: string[];
        comments?: GitHubPullComment[];
        private_comments?: Comment[];
        /** Whether GitHub review comments can be posted. */
        can_comment?: boolean;
        /** Whether private agent comments can be saved. */
        can_comment_private?: boolean;
        on_add_comment?: (input: { line: number; side: CommentSide; body: string; in_reply_to?: number }) => Promise<void>;
        on_add_private_comment?: (input: PrivateCommentInput) => Promise<void>;
        on_resolve_private_comment?: (comment_id: number) => Promise<void>;
        on_toggle_pin: (key: string) => void;
        on_toggle_reviewed_item: (key: string) => void;
        on_hide_reviewed_item: (key: string) => void;
        on_expand_reviewed_item: (key: string) => void;
        /** Gets the clicked hunk's header row, so the page can keep that spot in view. */
        on_expand?: (anchor: HTMLElement | null) => void;
        /** Whether the file goes on past the last hunk (unknown counts as yes), so it can be expanded down. */
        more_below?: boolean;
        on_symbol_hover?: (symbol: SymbolInfo, rect: DOMRect, pinned: boolean) => void;
        on_symbol_leave?: () => void;
        on_symbol_jump?: (def: SymbolDefinition) => void;
    } = $props();

    let language = $derived(source_language_label(filename));

    let hovered_item = $state<string | null>(null);
    let composing = $state<{ row_key: string; anchor: CommentAnchor } | null>(null);
    let can_start_comment = $derived(can_comment || can_comment_private);

    let chip = $state<CommentChipTarget | null>(null);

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
    // Phones get one number column at most, and none until the reader asks for it.
    let gutter_columns = $derived(
        effective_layout !== 'unified' ? 1 : !viewport.compact ? 2 : phone_code.numbers ? 1 : 0,
    );
    let code_columns = $derived(effective_layout === 'split' ? 4 : gutter_columns + 1);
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

    let private_threads = $derived(private_threads_by_anchor(private_comments));

    type SideTokens = { old_tokens: TokenLine[] | null; new_tokens: TokenLine[] | null };

    let syntax_language = $derived(pseudocode || !filename ? null : detect_language(filename));
    let hunk_texts = $derived(syntax_language ? hunks.map((hunk) => hunk_side_texts(hunk.lines)) : []);
    // Tokens that arrived from the worker for the current texts. The effect below never writes state
    // synchronously: an effect write during mount re-runs every block in the table eagerly, which made
    // the first render of a large PR take seconds...
    let resolved_tokens = $state.raw<{ texts: typeof hunk_texts; tokens: SideTokens[] } | null>(null);
    let hunk_tokens = $derived.by((): SideTokens[] => {
        const lang = syntax_language;
        if (!lang) return [];
        if (resolved_tokens?.texts === hunk_texts) return resolved_tokens.tokens;
        return hunk_texts.map(({ old_text, new_text }) => ({
            old_tokens: peek_highlight(lang, old_text),
            new_tokens: peek_highlight(lang, new_text),
        }));
    });

    $effect(() => {
        const lang = syntax_language;
        const texts = hunk_texts;
        if (!lang) return;
        if (texts.every(({ old_text, new_text }) => peek_highlight(lang, old_text) && peek_highlight(lang, new_text))) {
            return;
        }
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
            if (!cancelled) resolved_tokens = { texts, tokens: result };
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

    let line_changes = $derived.by(() => {
        const map = new Map<RichDiffLine, CharRange[]>();
        for (const hunk of hunks) {
            for (const [line, ranges] of inline_changes(hunk.lines)) map.set(line, ranges);
        }
        return map;
    });

    function build_pieces(line: RichDiffLine): CodePiece[] {
        const tokens = line_tokens.get(line);
        const changes = line_changes.get(line) ?? [];
        const mark_class = line.kind === 'add' ? 'word-add' : 'word-del';
        const plain = (start: number, end = line.text.length): CodePiece => {
            const local = changes
                .filter(([from, to]) => to > start && from < end)
                .map(([from, to]): CharRange => [Math.max(from, start) - start, Math.min(to, end) - start]);
            return { kind: 'plain', html: mark_ranges(slice_html(line.text, tokens, start, end), local, mark_class) };
        };
        const pieces: CodePiece[] = [];
        let cursor = 0;
        for (const ref of line.refs) {
            const sym = symbols[ref.symbol];
            if (!sym || ref.start < cursor) continue;
            if (ref.start > cursor) pieces.push(plain(cursor, ref.start));
            pieces.push({
                kind: 'symbol',
                text: line.text.slice(ref.start, ref.end),
                symbol: sym,
                ref_kind: ref.kind,
                changed: changes.some(([from, to]) => to > ref.start && from < ref.end),
            });
            cursor = ref.end;
        }
        if (cursor < line.text.length || pieces.length === 0) {
            const piece = plain(cursor);
            pieces.push(piece.kind === 'plain' && !piece.html ? { kind: 'plain', html: '&nbsp;' } : piece);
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
            const hunk_key = make_hunk_key(hunk_index, hunk.header);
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
                    // A context line's left cell anchors on the head side too (see comment_anchor).
                    left_anchor: comment_anchor(left_side?.line),
                    right_anchor: comment_anchor(right_side?.line),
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

    // Threads for an anchor show once, under the first row carrying it (pseudocode rows can share a source line).
    let anchor_owner_rows = $derived(
        first_row_by_anchor(
            rows.flatMap((row) =>
                row.kind === 'line'
                    ? [{ key: row.key, anchors: [row.left_anchor, row.right_anchor].filter((a) => a !== null) }]
                    : [],
            ),
        ),
    );

    function side_comments(row: Extract<Row, { kind: 'line' }>, side: CommentSide): SideComments {
        const result: SideComments = { github: [], private: [] };
        const seen = new Set<string>();
        for (const anchor of [row.left_anchor, row.right_anchor]) {
            if (!anchor || anchor.side !== side) continue;
            const key = anchor_key(anchor);
            if (seen.has(key) || anchor_owner_rows.get(key) !== row.key) continue;
            seen.add(key);
            result.github.push(...(threads_by_anchor.get(key) ?? []));
            result.private.push(...(private_threads.get(key) ?? []));
        }
        return result;
    }

    function composing_on(row: Extract<Row, { kind: 'line' }>, side: CommentSide): boolean {
        return composing?.row_key === row.key && composing.anchor.side === side;
    }

    function side_has_content(row: Extract<Row, { kind: 'line' }>, side: CommentSide): boolean {
        const found = side_comments(row, side);
        return composing_on(row, side) || found.github.length > 0 || found.private.length > 0;
    }

    function row_has_comments(row: Row): boolean {
        if (row.kind !== 'line') return false;
        return side_has_content(row, 'LEFT') || side_has_content(row, 'RIGHT');
    }

    function hang(line: RichDiffLine | undefined): string | undefined {
        return viewport.compact && phone_code.wrap && line ? `${hanging_indent(line.text)}ch` : undefined;
    }

    function marker_for(kind: RichDiffLine['kind']): string {
        if (kind === 'add') return '+';
        if (kind === 'delete') return '−';
        return ' ';
    }

    function comment_cell_attrs(key: string, anchor: CommentAnchor | null, column: string) {
        if (!can_start_comment || anchor === null) return {};
        return {
            'data-comment-cell': '',
            'data-comment-key': key,
            'data-comment-line': anchor.line,
            'data-comment-side': anchor.side,
            'data-comment-column': column,
        };
    }

    function open_composer_from_chip() {
        if (!chip) return;
        composing = {
            row_key: chip.key.slice(0, chip.key.lastIndexOf(':')),
            anchor: { line: chip.line, side: chip.side },
        };
        chip = null;
    }

    async function submit_new_comment(destination: CommentDestination, body: string) {
        if (!composing) return;
        const { line, side } = composing.anchor;
        if (destination === 'github') {
            if (!on_add_comment) return;
            await on_add_comment({ line, side, body });
        } else {
            if (!on_add_private_comment) return;
            await on_add_private_comment({ line, side, body });
        }
        composing = null;
    }

    async function reply_private(body: string, parent_id: number, root: Comment) {
        await on_add_private_comment?.({ line: root.line, side: root.side, body, parent_id });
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

{#snippet code_pieces(pieces: CodePiece[])}
    {#each pieces as piece, idx (idx)}
        {#if piece.kind === 'plain'}
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {@html piece.html}
        {:else}
            <button
                type="button"
                class="symbol-ref {piece.ref_kind}-ref"
                class:changed={piece.changed}
                onmouseenter={(e) => on_symbol_hover?.(piece.symbol, e.currentTarget.getBoundingClientRect(), false)}
                onmouseleave={() => on_symbol_leave?.()}
                onclick={(e) => handle_symbol_click(piece.symbol, e)}
            >{piece.text}</button>
        {/if}
    {/each}
{/snippet}

{#snippet expand_button(glyph: string, label: string)}
    {#if on_expand}
        <button
            type="button"
            class="hunk-expand"
            title={label}
            aria-label={label}
            onclick={(e) => on_expand?.(e.currentTarget.closest('tr'))}
        >
            {glyph}
        </button>
    {/if}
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
            &lt;&gt; {is_pinned ? `Hide ${language}` : `Show ${language}`}
        </button>
    </span>
{/snippet}

{#snippet pin_panel_view(item: PinnableItem)}
    {@const pin_lines = item.source.split('\n')}
    <div class="pin-panel">
        <div class="pin-header">
            <span class="pin-label">{language}</span>
            <span class="pin-name">{item.kind} {item.name}</span>
            <button
                type="button"
                class="pin-close"
                aria-label="Close {language} for {item.name}"
                onclick={() => on_toggle_pin(item.key)}
            >
                ×
            </button>
        </div>
        <div class="pin-source">
            <pre class="pin-numbers">{pin_lines.map((_, i) => item.start_line + i).join('\n')}</pre>
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            <pre class="pin-code">{@html render_pin_source(item.source)}</pre>
        </div>
    </div>
{/snippet}

{#snippet github_thread(thread: CommentThread)}
    <div class="comment-card">
        {#each [thread.root, ...thread.replies] as entry (entry.id)}
            <div class="comment-entry">
                <div class="comment-meta">
                    {#if entry.author_avatar_url}
                        <img class="avatar" src={entry.author_avatar_url} alt="" />
                    {/if}
                    <strong>{entry.author}</strong>
                    <span class="muted-small">{relative_time(entry.created_at)}</span>
                    <span class="github-badge">GitHub</span>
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
{/snippet}

{#snippet comment_stack(row: Extract<Row, { kind: 'line' }>, sides: CommentSide[])}
    <div class="comment-stack">
        {#each sides as side (side)}
            {@const found = side_comments(row, side)}
            {#each found.github as thread (thread.root.id)}
                {@render github_thread(thread)}
            {/each}
            {#each found.private as thread (thread.root.id)}
                <PrivateCommentThread
                    {thread}
                    on_reply={(body, parent_id) => reply_private(body, parent_id, thread.root)}
                    on_resolve={(id) => on_resolve_private_comment?.(id) ?? Promise.resolve()}
                />
            {/each}
            {#if composing && composing_on(row, side)}
                <CommentComposer
                    label={composer_label(composing.anchor, pseudocode ? language : null)}
                    can_agent={can_comment_private && Boolean(on_add_private_comment)}
                    can_github={can_comment && Boolean(on_add_comment)}
                    on_submit={submit_new_comment}
                    on_cancel={() => (composing = null)}
                />
            {/if}
        {/each}
    </div>
{/snippet}

<table
    class="diff {effective_layout}"
    class:has-pins={beside}
    class:phone={viewport.compact}
    class:no-gutter={gutter_columns === 0}
    class:no-wrap={!phone_code.wrap}
    use:comment_chip={{ enabled: can_start_comment, on_change: (target) => (chip = target) }}
>
    <colgroup>
        {#if effective_layout === 'split'}
            <col class="num-col" />
            <col />
            <col class="num-col" />
            <col />
        {:else if effective_layout === 'unified'}
            {#each { length: gutter_columns } as _, i (i)}<col class="num-col" />{/each}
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
                    <tr class="hunk-row">
                        {#if gutter_columns > 0}
                            <td class="hunk-gutter" colspan={gutter_columns}>{@render expand_button('⇕', 'Show the whole file')}</td>
                        {/if}
                        <td class="hunk-text" colspan={total_columns - gutter_columns}>
                            <span class="hunk-bar">
                                {#if gutter_columns === 0}{@render expand_button('⇕', 'Show the whole file')}{/if}
                                <span class="hunk-label">
                                    {row.header}
                                    {#if style_hunks.includes(row.hunk_key)}
                                        <span class="hunk-tag" title="Only changes CSS in a style block, so the review settings mark it reviewed">Style only</span>
                                    {/if}
                                </span>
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
                    {@const show_comments = row_has_comments(row)}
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
                            <td
                                class="code {row.left?.line.kind ?? 'empty'}"
                                class:chip-line={chip?.key === `${row.key}:L`}
                                {...comment_cell_attrs(`${row.key}:L`, row.left_anchor, 'L')}
                            >
                                {#if chip?.key === `${row.key}:L`}
                                    <CommentChip target={chip} on_open={open_composer_from_chip} />
                                {/if}
                                {#if row.left}
                                    <span class="marker">{marker_for(row.left.line.kind)}</span>
                                    {@render code_pieces(row.left.pieces)}
                                    {#if !button_on_right && row.starts && row.left.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                            <td class="num {row.right?.line.kind ?? 'empty'}">{row.right?.line.new_number ?? ''}</td>
                            <td
                                class="code {row.right?.line.kind ?? 'empty'}"
                                class:chip-line={chip?.key === `${row.key}:R`}
                                {...comment_cell_attrs(`${row.key}:R`, row.right_anchor, 'R')}
                            >
                                {#if chip?.key === `${row.key}:R`}
                                    <CommentChip target={chip} on_open={open_composer_from_chip} />
                                {/if}
                                {#if row.right}
                                    <span class="marker">{marker_for(row.right.line.kind)}</span>
                                    {@render code_pieces(row.right.pieces)}
                                    {#if button_on_right && row.starts && row.right.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                        {:else if effective_layout === 'single'}
                            {@const line_kind = row.right?.line.kind ?? 'empty'}
                            <td class="num {line_kind}">{row.right?.line.new_number ?? row.right?.line.old_number ?? ''}</td>
                            <td
                                class="code {line_kind}"
                                class:chip-line={chip?.key === `${row.key}:U`}
                                {...comment_cell_attrs(`${row.key}:U`, row.right_anchor, 'U')}
                            >
                                {#if chip?.key === `${row.key}:U`}
                                    <CommentChip target={chip} on_open={open_composer_from_chip} />
                                {/if}
                                {#if row.right}
                                    <span class="marker">{marker_for(row.right.line.kind)}</span>
                                    {@render code_pieces(row.right.pieces)}
                                    {#if row.starts && row.right.line.item === row.starts}
                                        {@render item_action_bar(row.starts)}
                                    {/if}
                                {/if}
                            </td>
                        {:else}
                            {@const line_kind = row.right?.line.kind ?? 'empty'}
                            {#if gutter_columns === 2}
                                <td class="num {line_kind}">{row.right?.line.old_number ?? ''}</td>
                                <td class="num {line_kind}">{row.right?.line.new_number ?? ''}</td>
                            {:else if gutter_columns === 1}
                                <td class="num {line_kind}">{row.right?.line.new_number ?? row.right?.line.old_number ?? ''}</td>
                            {/if}
                            <td
                                class="code {line_kind}"
                                style:--hang={hang(row.right?.line)}
                                class:chip-line={chip?.key === `${row.key}:U`}
                                {...comment_cell_attrs(`${row.key}:U`, row.right_anchor, 'U')}
                            >
                                {#if chip?.key === `${row.key}:U`}
                                    <CommentChip target={chip} on_open={open_composer_from_chip} />
                                {/if}
                                {#if row.right}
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

                    {#if show_comments}
                        <tr class="comment-row">
                            {#if effective_layout === 'split'}
                                <td colspan="2" class="comment-side">{@render comment_stack(row, ['LEFT'])}</td>
                                <td colspan="2" class="comment-side">{@render comment_stack(row, ['RIGHT'])}</td>
                            {:else}
                                <td colspan={code_columns}>{@render comment_stack(row, ['LEFT', 'RIGHT'])}</td>
                            {/if}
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
        {#if on_expand && more_below && hunks.length > 0}
            <tr class="hunk-row expand-down-row">
                {#if gutter_columns > 0}
                    <td class="hunk-gutter" colspan={gutter_columns}>{@render expand_button('⇣', 'Show the rest of the file')}</td>
                {/if}
                <td class="hunk-text" colspan={total_columns - gutter_columns}>
                    {#if gutter_columns === 0}
                        <span class="hunk-bar">{@render expand_button('⇣', 'Show the rest of the file')}</span>
                    {/if}
                </td>
            </tr>
        {/if}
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
    .code :global(mark.word-add),
    .code.add .symbol-ref.changed {
        background: #abf2bc;
        color: inherit;
    }
    .code :global(mark.word-del),
    .code.delete .symbol-ref.changed {
        background: #ffb3ad;
        color: inherit;
    }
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
    .hunk-actions:has(.hunk-action.reviewed) {
        opacity: 1;
    }
    .hunk-tag {
        margin-left: 8px;
        padding: 1px 7px;
        border-radius: 2em;
        background: var(--surface);
        color: var(--muted);
        font: 500 11px/1.5 var(--sans);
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
    .code.chip-line {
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
    .comment-row td.comment-side + td.comment-side {
        border-left: 1px solid var(--border-muted);
    }
    .github-badge {
        margin-left: auto;
        padding: 0 6px;
        border-radius: 2em;
        background: var(--surface-muted);
        color: var(--muted);
        font-size: 10.5px;
    }
    /* Keep the native selection highlight inside the split column the drag started in. */
    .diff.split:global([data-select-column='L']) td.code[data-comment-column='R'],
    .diff.split:global([data-select-column='R']) td.code[data-comment-column='L'] {
        user-select: none;
    }
    .comment-row td {
        padding: 8px 16px;
        vertical-align: top;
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

    /*
     * Phones. Without wrapping the table grows as wide as its longest line and its scroller (the page's
     * `.diff-body`, a size container) pans it; everything that isn't code stays one screen wide and in view.
     */
    .diff.phone { tab-size: 4; }
    .diff.phone .num-col { width: 40px; }
    .diff.phone .num { padding: 0 6px; }
    .diff.no-gutter .code { padding-left: 16px; }
    .diff.no-gutter .marker { left: 4px; }
    .diff.phone.no-wrap {
        width: max-content;
        min-width: 100%;
        table-layout: auto;
    }
    .diff.no-wrap .code { white-space: pre; }
    .diff.no-wrap .num { position: sticky; left: 0; z-index: 1; }
    .diff.no-wrap .num.context { background: var(--surface); }
    .diff.phone:not(.no-wrap) .code {
        padding-left: calc(22px + var(--hang, 0ch));
        text-indent: calc(-1 * var(--hang, 0ch));
    }
    .diff.phone.no-gutter:not(.no-wrap) .code { padding-left: calc(16px + var(--hang, 0ch)); }
    .diff.phone .code :global(button),
    .diff.phone .marker,
    .diff.phone .row-actions { text-indent: 0; }
    .diff.phone .row-actions { right: auto; left: 8px; }
    .diff.phone .hunk-text { padding: 0; }
    .diff.phone .hunk-gutter { position: sticky; left: 0; z-index: 1; }
    .diff.phone .hunk-bar {
        position: sticky;
        left: 40px;
        width: calc(100cqw - 40px);
        min-height: 28px;
    }
    .diff.phone.no-gutter .hunk-bar { left: 0; width: 100cqw; padding-left: 0; }
    .diff.phone .hunk-bar .hunk-expand { flex: none; width: 36px; }
    .diff.phone .hunk-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .diff.phone .hunk-row:not(:hover) .hunk-actions:not(:has(.hunk-action.reviewed)) { display: none; }
    .diff.phone .reviewed-collapsed-bar,
    .diff.phone .pin-panel { position: sticky; left: 0; width: 100cqw; }
    .diff.phone .comment-row td { padding: 8px; }
    .diff.phone .comment-stack { position: sticky; left: 8px; width: calc(100cqw - 16px); }
</style>
