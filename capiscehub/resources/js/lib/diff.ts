import { createTwoFilesPatch, diffArrays, diffLines, diffWordsWithSpace } from 'diff';
import type { PrintedLine, RefKind, RenderedFile, RenderedItem } from './rendered';

export type DiffLine = {
    kind: 'hunk' | 'add' | 'del' | 'context';
    old_line: number | null;
    new_line: number | null;
    text: string;
};

export type LineRef = {
    start: number;
    end: number;
    symbol: string;
    kind: RefKind;
};

export type RichDiffLine = {
    kind: 'add' | 'delete' | 'context';
    old_number: number | null;
    new_number: number | null;
    text: string;
    source_line: number | null;
    refs: LineRef[];
    item: string | null;
};

export type RichDiffHunk = {
    header: string;
    lines: RichDiffLine[];
};

export type PinnableItem = {
    key: string;
    kind: string;
    name: string;
    start_line: number;
    source: string;
    parent: string | null;
};

export type SymbolDefinition = {
    path: string;
    line: number;
    pseudocode: string;
    github_url: string;
};

export type SymbolInfo = {
    name: string;
    definitions: SymbolDefinition[];
};

export type BuiltFileDiff = {
    hunks: RichDiffHunk[];
    items: Record<string, PinnableItem>;
    pseudocode?: boolean;
    /** Set when the pseudocode diff came out empty and the raw patch is shown instead. */
    pseudocode_unchanged?: boolean;
    /** Hunks that only change <style> blocks, when the repository marks those reviewed. */
    style_hunks?: string[];
};

export type SplitRow = {
    left: RichDiffLine | null;
    right: RichDiffLine | null;
};

export type GutterKind = 'add' | 'modify' | null;

export type IdeGutterMap = {
    line_kind: Record<number, GutterKind>;
    deleted_after: Set<number>;
};

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function diff_texts(filename: string, old_text: string, new_text: string): DiffLine[] {
    const unified = createTwoFilesPatch(filename, filename, old_text, new_text, '', '', { context: 3 });
    const lines = unified.split('\n');
    const first_hunk = lines.findIndex((line) => line.startsWith('@@ '));
    if (first_hunk < 0) return [];
    return parse_patch(lines.slice(first_hunk).join('\n'));
}

export function parse_patch(patch: string): DiffLine[] {
    const result: DiffLine[] = [];
    let old_line = 0;
    let new_line = 0;

    for (const raw of patch.split('\n')) {
        const hunk = raw.match(HUNK_RE);
        if (hunk) {
            old_line = Number(hunk[1]);
            new_line = Number(hunk[2]);
            result.push({ kind: 'hunk', old_line: null, new_line: null, text: raw });
            continue;
        }
        if (raw.startsWith('+')) {
            result.push({ kind: 'add', old_line: null, new_line, text: raw.slice(1) });
            new_line += 1;
            continue;
        }
        if (raw.startsWith('-')) {
            result.push({ kind: 'del', old_line, new_line: null, text: raw.slice(1) });
            old_line += 1;
            continue;
        }
        if (raw.startsWith('\\')) {
            result.push({ kind: 'hunk', old_line: null, new_line: null, text: raw });
            continue;
        }
        const text = raw.startsWith(' ') ? raw.slice(1) : raw;
        result.push({ kind: 'context', old_line, new_line, text });
        old_line += 1;
        new_line += 1;
    }

    return result;
}

export function parse_patch_to_hunks(patch: string): RichDiffHunk[] {
    const hunks: RichDiffHunk[] = [];
    let current: RichDiffHunk | null = null;
    let old_line = 0;
    let new_line = 0;

    for (const raw of patch.split('\n')) {
        const hunk = raw.match(HUNK_RE);
        if (hunk) {
            old_line = Number(hunk[1]);
            new_line = Number(hunk[2]);
            current = { header: raw, lines: [] };
            hunks.push(current);
            continue;
        }
        if (!current) continue;
        if (raw.startsWith('\\')) continue;
        if (raw.startsWith('+')) {
            current.lines.push({
                kind: 'add',
                old_number: null,
                new_number: new_line,
                text: raw.slice(1),
                source_line: new_line,
                refs: [],
                item: null,
            });
            new_line += 1;
        } else if (raw.startsWith('-')) {
            current.lines.push({
                kind: 'delete',
                old_number: old_line,
                new_number: null,
                text: raw.slice(1),
                source_line: old_line,
                refs: [],
                item: null,
            });
            old_line += 1;
        } else {
            const text = raw.startsWith(' ') ? raw.slice(1) : raw;
            current.lines.push({
                kind: 'context',
                old_number: old_line,
                new_number: new_line,
                text,
                source_line: new_line,
                refs: [],
                item: null,
            });
            old_line += 1;
            new_line += 1;
        }
    }

    return hunks;
}

function display_text(side: DiffSide): string {
    return side.rendered ? side.rendered.lines.map((line) => line.text).join('\n') : side.raw;
}

function pinnable_items(
    prefix: 'old' | 'new',
    side: DiffSide,
): { map: Record<string, PinnableItem>; by_id: Map<number, string> } {
    if (!side.rendered) return { map: {}, by_id: new Map<number, string>() };
    return build_pinnable_items(prefix, side.raw, side.rendered.items);
}

export type ReplayedLine = { from: 'changed' | 'onto'; index: number };

/**
 * Replays the changes that turned `from` into `changed` onto `onto`, as git does when it rebases, saying where each
 * line came from. Null when `onto` also changed a line within or next to one of those changes, which git calls a
 * conflict.
 */
export function replay_changes(from: string[], changed: string[], onto: string[]): ReplayedLine[] | null {
    const onto_index = matching_indices(from, onto);
    const replayed: ReplayedLine[] = [];
    let onto_cursor = 0;
    for (const change of line_changes(from, changed)) {
        const before = change.from_start === 0 ? -1 : onto_index[change.from_start - 1];
        const after = change.from_end === from.length ? onto.length : onto_index[change.from_end];
        if (before === null || before === undefined || after === null || after === undefined) return null;
        if (after - before !== change.from_end - change.from_start + 1) return null;
        for (let index = onto_cursor; index <= before; index++) replayed.push({ from: 'onto', index });
        for (let index = change.changed_start; index < change.changed_end; index++)
            replayed.push({ from: 'changed', index });
        onto_cursor = after;
    }
    for (let index = onto_cursor; index < onto.length; index++) replayed.push({ from: 'onto', index });
    return replayed;
}

/** For each line of `from`, the index of the same line in `onto`, or null where `onto` changed it. */
function matching_indices(from: string[], onto: string[]): (number | null)[] {
    const indices: (number | null)[] = [];
    let onto_index = 0;
    for (const part of diffArrays(from, onto)) {
        const count = part.value.length;
        if (part.added) {
            onto_index += count;
        } else if (part.removed) {
            indices.push(...Array<null>(count).fill(null));
        } else {
            for (let offset = 0; offset < count; offset++) indices.push(onto_index + offset);
            onto_index += count;
        }
    }
    return indices;
}

type LineChange = { from_start: number; from_end: number; changed_start: number; changed_end: number };

function line_changes(from: string[], changed: string[]): LineChange[] {
    const changes: LineChange[] = [];
    let from_index = 0;
    let changed_index = 0;
    for (const part of diffArrays(from, changed)) {
        const count = part.value.length;
        if (!part.added && !part.removed) {
            from_index += count;
            changed_index += count;
            continue;
        }
        let change = changes.at(-1);
        if (!change || change.from_end !== from_index || change.changed_end !== changed_index) {
            change = {
                from_start: from_index,
                from_end: from_index,
                changed_start: changed_index,
                changed_end: changed_index,
            };
            changes.push(change);
        }
        if (part.removed) {
            from_index += count;
            change.from_end = from_index;
        } else {
            changed_index += count;
            change.changed_end = changed_index;
        }
    }
    return changes;
}

function build_pinnable_items(
    prefix: 'old' | 'new',
    raw_source: string,
    source_items: RenderedItem[],
): { map: Record<string, PinnableItem>; by_id: Map<number, string> } {
    const raw_lines = raw_source.split('\n');
    const by_id = new Map<number, string>();
    const map: Record<string, PinnableItem> = {};
    const counts = new Map<string, number>();

    for (const item of source_items) {
        const base_key = `${prefix}:${item.kind} ${item.name}`;
        const n = counts.get(base_key) ?? 0;
        counts.set(base_key, n + 1);
        const key = n === 0 ? base_key : `${base_key}#${n + 1}`;
        by_id.set(item.id, key);
    }

    for (const item of source_items) {
        const key = by_id.get(item.id)!;
        const parent = item.parent !== null ? (by_id.get(item.parent) ?? null) : null;
        const slice = raw_lines.slice(Math.max(0, item.start_line - 1), item.end_line).join('\n');
        map[key] = {
            key,
            kind: item.kind,
            name: item.name,
            start_line: item.start_line,
            source: slice,
            parent,
        };
    }

    return { map, by_id };
}

function printed_meta(
    line: PrintedLine | undefined,
    item_by_id: Map<number, string>,
): { source_line: number | null; refs: LineRef[]; item: string | null } {
    if (!line) return { source_line: null, refs: [], item: null };
    return {
        source_line: line.source_line,
        refs: line.refs.map((r) => ({
            start: r.start,
            end: r.end,
            symbol: r.name,
            kind: r.kind,
        })),
        item: line.item !== null ? (item_by_id.get(line.item) ?? null) : null,
    };
}

export type DiffSide = { raw: string; rendered: RenderedFile | null };

export function build_rich_diff(params: {
    filename: string;
    base_raw: string;
    head_raw: string;
    old_rendered?: RenderedFile | null;
    new_rendered?: RenderedFile | null;
    // The pull request's base when base_raw was viewed, and its base now. The changes the pull request had then are
    // replayed onto its base now, so what the base gained in between doesn't show as a change.
    rebase?: { old_base: DiffSide; new_base: DiffSide } | null;
    full: boolean;
}): BuiltFileDiff {
    const { filename, base_raw, head_raw, old_rendered, new_rendered, rebase, full } = params;

    let old_text = display_text({ raw: base_raw, rendered: old_rendered ?? null });
    const new_text = display_text({ raw: head_raw, rendered: new_rendered ?? null });

    const old_items = pinnable_items('old', { raw: base_raw, rendered: old_rendered ?? null });
    const new_items = pinnable_items('new', { raw: head_raw, rendered: new_rendered ?? null });

    const items: Record<string, PinnableItem> = { ...old_items.map, ...new_items.map };
    const pseudocode = Boolean(old_rendered || new_rendered);
    let old_meta = (old_number: number) => printed_meta(old_rendered?.lines[old_number - 1], old_items.by_id);

    const same_language =
        rebase && [rebase.old_base, rebase.new_base].every((side) => !side.rendered === !old_rendered);
    const replayed = same_language
        ? replay_changes(
              display_text(rebase.old_base).split('\n'),
              old_text.split('\n'),
              display_text(rebase.new_base).split('\n'),
          )
        : null;
    if (rebase && replayed) {
        const viewed_lines = old_text.split('\n');
        const new_base_lines = display_text(rebase.new_base).split('\n');
        const new_base_items = pinnable_items('old', rebase.new_base);
        Object.assign(items, new_base_items.map, old_items.map);
        old_text = replayed
            .map((line) => (line.from === 'changed' ? viewed_lines[line.index] : new_base_lines[line.index]))
            .join('\n');
        old_meta = (old_number) => {
            const line = replayed[old_number - 1];
            if (line?.from === 'onto')
                return printed_meta(rebase.new_base.rendered?.lines[line.index], new_base_items.by_id);
            return printed_meta(old_rendered?.lines[line?.index ?? -1], old_items.by_id);
        };
    }

    const context = full ? Math.max(old_text.split('\n').length, new_text.split('\n').length, 100_000) : 3;
    const unified = createTwoFilesPatch(filename, filename, old_text, new_text, '', '', { context });
    const raw_lines = unified.split('\n');
    const first_hunk = raw_lines.findIndex((line) => line.startsWith('@@ '));

    if (first_hunk < 0) {
        if (!full || !new_text) return { hunks: [], items, pseudocode };
        const split_new = new_text.split('\n');
        return {
            hunks: [
                {
                    header: `@@ -1,${split_new.length} +1,${split_new.length} @@`,
                    lines: split_new.map((text, idx) => {
                        const meta = printed_meta(new_rendered?.lines[idx], new_items.by_id);
                        return {
                            kind: 'context',
                            old_number: idx + 1,
                            new_number: idx + 1,
                            text,
                            source_line: meta.source_line ?? idx + 1,
                            refs: meta.refs,
                            item: meta.item,
                        };
                    }),
                },
            ],
            items,
            pseudocode,
        };
    }

    const parsed = parse_patch_to_hunks(raw_lines.slice(first_hunk).join('\n'));
    if (!old_rendered && !new_rendered) {
        return { hunks: parsed, items, pseudocode };
    }

    for (const hunk of parsed) {
        for (const line of hunk.lines) {
            if (line.kind === 'delete' && line.old_number !== null) {
                const meta = old_meta(line.old_number);
                line.source_line = meta.source_line ?? line.old_number;
                line.refs = meta.refs;
                line.item = meta.item;
            } else if (line.new_number !== null) {
                const meta = printed_meta(new_rendered?.lines[line.new_number - 1], new_items.by_id);
                line.source_line = meta.source_line ?? line.new_number;
                line.refs = meta.refs;
                line.item = meta.item;
            }
        }
    }

    return { hunks: parsed, items, pseudocode };
}

export function split_rows(lines: RichDiffLine[]): SplitRow[] {
    const rows: SplitRow[] = [];
    let index = 0;
    while (index < lines.length) {
        const line = lines[index]!;
        if (line.kind === 'context') {
            rows.push({ left: line, right: line });
            index += 1;
            continue;
        }
        const deleted: RichDiffLine[] = [];
        const added: RichDiffLine[] = [];
        while (index < lines.length && lines[index]!.kind !== 'context') {
            const entry = lines[index]!;
            if (entry.kind === 'delete') deleted.push(entry);
            else added.push(entry);
            index += 1;
        }
        const pair_count = Math.max(deleted.length, added.length);
        for (let pair = 0; pair < pair_count; pair++) {
            rows.push({ left: deleted[pair] ?? null, right: added[pair] ?? null });
        }
    }
    return rows;
}

export function compute_ide_gutter(base_text: string, head_text: string): IdeGutterMap {
    const line_kind: Record<number, GutterKind> = {};
    const deleted_after = new Set<number>();

    if (!base_text && head_text) {
        const total = head_text.split('\n').length;
        for (let i = 1; i <= total; i++) {
            line_kind[i] = 'add';
        }
        return { line_kind, deleted_after };
    }

    const parts = diffLines(base_text, head_text);
    let new_line = 1;
    let i = 0;

    while (i < parts.length) {
        const part = parts[i]!;
        const count = part.count ?? part.value.split('\n').length - (part.value.endsWith('\n') ? 1 : 0);

        if (!part.added && !part.removed) {
            new_line += count;
            i += 1;
            continue;
        }

        if (part.removed && parts[i + 1]?.added) {
            const added_part = parts[i + 1]!;
            const added_count =
                added_part.count ?? added_part.value.split('\n').length - (added_part.value.endsWith('\n') ? 1 : 0);
            for (let k = 0; k < added_count; k++) {
                line_kind[new_line + k] = 'modify';
            }
            new_line += added_count;
            i += 2;
            continue;
        }

        if (part.added) {
            for (let k = 0; k < count; k++) {
                line_kind[new_line + k] = 'add';
            }
            new_line += count;
            i += 1;
            continue;
        }

        if (part.removed) {
            deleted_after.add(Math.max(1, new_line - 1));
            i += 1;
            continue;
        }

        i += 1;
    }

    return { line_kind, deleted_after };
}

export function build_symbol_index(
    rendered_by_path: Record<string, RenderedFile>,
    owner: string,
    name: string,
    head_sha: string,
): Record<string, SymbolInfo> {
    const symbols: Record<string, SymbolInfo> = {};

    for (const [path, rendered] of Object.entries(rendered_by_path)) {
        for (const item of rendered.items) {
            if (!item.name || item.kind === 'impl') continue;
            const def = symbol_definition(path, rendered, item, owner, name, head_sha);
            if (def) add_symbol_definition(symbols, item.name, def);
        }
    }

    return symbols;
}

/** How one item reads in a symbol popover: its first lines of pseudocode and where it lives. */
export function symbol_definition(
    path: string,
    rendered: RenderedFile,
    item: RenderedItem,
    owner: string,
    name: string,
    head_sha: string,
): SymbolDefinition | null {
    const snippet_lines = rendered.lines
        .filter((line) => line.item === item.id)
        .slice(0, 18)
        .map((line) => line.text);
    if (snippet_lines.length === 0) return null;
    return {
        path,
        line: item.start_line,
        pseudocode: snippet_lines.join('\n'),
        github_url: `https://github.com/${owner}/${name}/blob/${head_sha}/${path}#L${item.start_line}`,
    };
}

export function add_symbol_definition(symbols: Record<string, SymbolInfo>, name: string, def: SymbolDefinition): void {
    const existing = symbols[name];
    if (!existing) {
        symbols[name] = { name, definitions: [def] };
    } else if (!existing.definitions.some((d) => d.path === def.path && d.line === def.line)) {
        existing.definitions.push(def);
    }
}

/** Character ranges [start, end) within a line's text. */
export type CharRange = [number, number];

// Below this share of unchanged text, a "modified" pair is really a rewrite and highlighting words is noise.
const MIN_SHARED_RATIO = 0.4;

/**
 * The words that changed within each modified line. Deleted and added lines in one change block
 * pair up in order (as the split view shows them); unpaired lines get no ranges.
 */
export function inline_changes(lines: RichDiffLine[]): Map<RichDiffLine, CharRange[]> {
    const result = new Map<RichDiffLine, CharRange[]>();
    let index = 0;
    while (index < lines.length) {
        if (lines[index]!.kind === 'context') {
            index += 1;
            continue;
        }
        const deleted: RichDiffLine[] = [];
        const added: RichDiffLine[] = [];
        while (index < lines.length && lines[index]!.kind !== 'context') {
            const line = lines[index]!;
            (line.kind === 'delete' ? deleted : added).push(line);
            index += 1;
        }
        const pairs = Math.min(deleted.length, added.length);
        for (let pair = 0; pair < pairs; pair++) {
            const ranges = word_ranges(deleted[pair]!.text, added[pair]!.text);
            if (!ranges) continue;
            result.set(deleted[pair]!, ranges.old);
            result.set(added[pair]!, ranges.new);
        }
    }
    return result;
}

function word_ranges(old_text: string, new_text: string): { old: CharRange[]; new: CharRange[] } | null {
    if (old_text === new_text) return null;
    const old_ranges: CharRange[] = [];
    const new_ranges: CharRange[] = [];
    let old_at = 0;
    let new_at = 0;
    let shared = 0;
    const push = (ranges: CharRange[], start: number, end: number) => {
        const last = ranges.at(-1);
        if (last && last[1] === start) last[1] = end;
        else ranges.push([start, end]);
    };
    for (const part of diffWordsWithSpace(old_text, new_text)) {
        const length = part.value.length;
        if (part.removed) {
            push(old_ranges, old_at, old_at + length);
            old_at += length;
        } else if (part.added) {
            push(new_ranges, new_at, new_at + length);
            new_at += length;
        } else {
            shared += part.value.trim().length;
            old_at += length;
            new_at += length;
        }
    }
    const longest = Math.max(old_text.trim().length, new_text.trim().length);
    if (longest === 0 || shared / longest < MIN_SHARED_RATIO) return null;
    return { old: old_ranges, new: new_ranges };
}
