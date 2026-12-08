import { escape_html, highlight_line } from '@/lib/highlight';

// [content, color, font_style]; empty color inherits the surrounding text color.
// font_style is a bitmask: 1 italic, 2 bold, 4 underline.
export type Token = [string, string, number];
export type TokenLine = Token[];

type DiffSideLine = { kind: 'add' | 'delete' | 'context'; text: string };

function token_html(text: string, color: string, font_style: number): string {
    const escaped = escape_html(text);
    if (!color && !font_style) return escaped;
    const styles: string[] = [];
    if (color) styles.push(`color:${color}`);
    if (font_style & 1) styles.push('font-style:italic');
    if (font_style & 2) styles.push('font-weight:600');
    if (font_style & 4) styles.push('text-decoration:underline');
    return `<span style="${styles.join(';')}">${escaped}</span>`;
}

export function render_tokens(line: TokenLine, start = 0, end = Infinity): string {
    const out: string[] = [];
    let offset = 0;
    for (const [content, color, font_style] of line) {
        const token_end = offset + content.length;
        const from = Math.max(start, offset);
        const to = Math.min(end, token_end);
        if (from < to) out.push(token_html(content.slice(from - offset, to - offset), color, font_style));
        offset = token_end;
        if (offset >= end) break;
    }
    return out.join('');
}

function token_length(line: TokenLine): number {
    let length = 0;
    for (const token of line) length += token[0].length;
    return length;
}

// Renders text[start, end) using grammar tokens when they line up with the text,
// otherwise falls back to the keyword highlighter.
export function slice_html(text: string, tokens: TokenLine | undefined, start = 0, end = text.length): string {
    // Grammar tokens drop the `\r` of CRLF line endings.
    const content_length = text.endsWith('\r') ? text.length - 1 : text.length;
    if (tokens && token_length(tokens) === content_length) return render_tokens(tokens, start, end);
    return highlight_line(text.slice(start, end));
}

// Each diff hunk is contiguous on both sides of the file, so highlighting each side as one
// block keeps multi-line strings and comments correct within the hunk.
export function hunk_side_texts(lines: DiffSideLine[]): { old_text: string; new_text: string } {
    const old_lines: string[] = [];
    const new_lines: string[] = [];
    for (const line of lines) {
        if (line.kind !== 'add') old_lines.push(line.text);
        if (line.kind !== 'delete') new_lines.push(line.text);
    }
    return { old_text: old_lines.join('\n'), new_text: new_lines.join('\n') };
}

export function assign_hunk_tokens<T extends DiffSideLine>(
    lines: T[],
    old_tokens: TokenLine[] | null,
    new_tokens: TokenLine[] | null,
    into: Map<T, TokenLine>,
): void {
    let old_index = 0;
    let new_index = 0;
    for (const line of lines) {
        const tokens = line.kind === 'delete' ? old_tokens?.[old_index] : new_tokens?.[new_index];
        if (tokens) into.set(line, tokens);
        if (line.kind !== 'add') old_index++;
        if (line.kind !== 'delete') new_index++;
    }
}

/**
 * Wraps the text characters of `html` that fall in `ranges` (offsets into its decoded text) in
 * `<mark class="…">`, closing and reopening around tags so the syntax spans stay well nested.
 */
export function mark_ranges(html: string, ranges: [number, number][], class_name: string): string {
    if (ranges.length === 0) return html;
    const open = `<mark class="${class_name}">`;
    const out: string[] = [];
    let offset = 0;
    let marking = false;
    let index = 0;
    const inside = (at: number) => ranges.some(([start, end]) => at >= start && at < end);
    while (index < html.length) {
        const ch = html[index]!;
        if (ch === '<') {
            const close = html.indexOf('>', index);
            const end = close < 0 ? html.length : close + 1;
            if (marking) out.push('</mark>');
            out.push(html.slice(index, end));
            if (marking) out.push(open);
            index = end;
            continue;
        }
        let end = index + 1;
        if (ch === '&') {
            const semi = html.indexOf(';', index);
            if (semi > 0 && semi - index <= 8) end = semi + 1;
        }
        const want = inside(offset);
        if (want !== marking) {
            out.push(want ? open : '</mark>');
            marking = want;
        }
        out.push(html.slice(index, end));
        offset += 1;
        index = end;
    }
    if (marking) out.push('</mark>');
    return out.join('').replaceAll(`${open}</mark>`, '');
}
