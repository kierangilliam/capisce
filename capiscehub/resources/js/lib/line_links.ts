import type { PrintedLine } from './mapper/pretty_printer';
import type { RenderedFile } from './mapper/rust_to_python';

export type LineRange = {
    start: number;
    end: number;
};

type IndexedLine = {
    display_line: number;
    source_line: number;
    item: number | null;
};

const LINE_HASH_PATTERN = /^#?L(\d+)(?:-L?(\d+))?$/i;

export function parse_line_hash(hash: string): LineRange | null {
    const match = LINE_HASH_PATTERN.exec(hash.trim());
    if (!match) return null;
    const first = Number.parseInt(match[1] ?? '', 10);
    const second = match[2] ? Number.parseInt(match[2], 10) : first;
    if (!Number.isFinite(first) || !Number.isFinite(second) || first < 1 || second < 1) {
        return null;
    }
    return {
        start: Math.min(first, second),
        end: Math.max(first, second),
    };
}

export function format_line_hash(range: LineRange | null): string {
    if (!range) return '';
    const start = Math.min(range.start, range.end);
    const end = Math.max(range.start, range.end);
    if (start < 1) return '';
    return start === end ? `#L${start}` : `#L${start}-L${end}`;
}

function encode_path_segments(value: string): string {
    return value
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
}

export function build_blob_url(
    owner: string,
    name: string,
    git_ref: string,
    path: string,
    range?: LineRange | null,
): string {
    const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/blob/${encode_path_segments(git_ref)}/${encode_path_segments(path)}`;
    return `${base}${format_line_hash(range ?? null)}`;
}

function non_empty_lines(lines: PrintedLine[]): IndexedLine[] {
    const result: IndexedLine[] = [];
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (!line || line.source_line <= 0 || line.text.trim().length === 0) continue;
        result.push({
            display_line: index + 1,
            source_line: line.source_line,
            item: line.item,
        });
    }
    return result;
}

function span_for_source_line(entries: IndexedLine[], source_line: number): LineRange | null {
    let start: number | null = null;
    let end: number | null = null;
    for (const entry of entries) {
        if (entry.source_line === source_line) {
            if (start === null) start = entry.display_line;
            end = entry.display_line;
        }
    }
    return start !== null && end !== null ? { start, end } : null;
}

function map_single_source_line(target: number, rendered: RenderedFile, entries: IndexedLine[]): LineRange | null {
    if (entries.length === 0) return null;

    const exact = span_for_source_line(entries, target);
    if (exact) return exact;

    // If the target line is in an item's prefix (e.g., stripped #[derive(...)] or doc comment),
    // jump to the item's first rendered line rather than the preceding item.
    const containing_item = rendered.items
        .filter((item) => item.start_line <= target && target <= item.end_line)
        .sort((a, b) => a.end_line - a.start_line - (b.end_line - b.start_line))[0];

    if (containing_item) {
        const first_item_entry = entries.find(
            (entry) =>
                entry.item === containing_item.id ||
                (entry.source_line >= containing_item.start_line && entry.source_line <= containing_item.end_line),
        );
        if (first_item_entry && target < first_item_entry.source_line) {
            return span_for_source_line(entries, first_item_entry.source_line);
        }
    }

    // Otherwise, if target falls inside a multi-line statement (or closing brace),
    // map to the last rendered statement starting before target.
    let preceding: IndexedLine | undefined;
    for (const entry of entries) {
        if (entry.source_line < target) {
            preceding = entry;
        }
    }
    if (preceding) {
        return span_for_source_line(entries, preceding.source_line);
    }

    // Target is before the first rendered line (e.g., stripped `use` imports at top of file).
    const first_after = entries.find((entry) => entry.source_line > target) ?? entries[0];
    return first_after ? span_for_source_line(entries, first_after.source_line) : null;
}

export function map_source_range_to_display(range: LineRange, rendered: RenderedFile): LineRange | null {
    const entries = non_empty_lines(rendered.lines);
    if (entries.length === 0) return null;

    const start = Math.min(range.start, range.end);
    const end = Math.max(range.start, range.end);

    if (start === end) {
        return map_single_source_line(start, rendered, entries);
    }

    const in_range = entries.filter((entry) => entry.source_line >= start && entry.source_line <= end);
    if (in_range.length > 0) {
        const first = in_range[0]!;
        const last = in_range[in_range.length - 1]!;
        return { start: first.display_line, end: last.display_line };
    }

    const mapped_start = map_single_source_line(start, rendered, entries);
    const mapped_end = map_single_source_line(end, rendered, entries);
    if (mapped_start && mapped_end) {
        return {
            start: Math.min(mapped_start.start, mapped_end.start),
            end: Math.max(mapped_start.end, mapped_end.end),
        };
    }
    return mapped_start ?? mapped_end;
}

export function clamp_line_range(range: LineRange, total_lines: number): LineRange | null {
    if (total_lines <= 0) return null;
    const start = Math.max(1, Math.min(Math.min(range.start, range.end), total_lines));
    const end = Math.max(start, Math.min(Math.max(range.start, range.end), total_lines));
    return { start, end };
}

export function source_line_for_display_line(display_line: number, rendered: RenderedFile | null): number {
    if (!rendered) return display_line;
    const line = rendered.lines[display_line - 1];
    if (line && line.source_line > 0) return line.source_line;

    for (let offset = 1; offset < rendered.lines.length; offset++) {
        const prev = rendered.lines[display_line - 1 - offset];
        if (prev && prev.source_line > 0 && prev.text.trim().length > 0) return prev.source_line;
        const next = rendered.lines[display_line - 1 + offset];
        if (next && next.source_line > 0 && next.text.trim().length > 0) return next.source_line;
    }
    return display_line;
}
