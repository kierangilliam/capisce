import type { PrintedLine, RefKind } from './types';

const K_CONCAT = 1;
const K_GROUP = 2;
const K_INDENT = 3;
const K_FLAT = 4;
const K_LINE = 5;
const K_HARDLINE = 6;
const K_IF_BREAK = 7;
const K_TYPE_REF = 8;
const K_SUFFIX = 9;
const K_MARK = 10;
const K_ITEM = 11;

export type Doc =
    | string
    | { readonly k: typeof K_CONCAT; readonly parts: Doc[]; readonly breaks: boolean }
    | { readonly k: typeof K_GROUP; readonly doc: Doc; readonly breaks: boolean; readonly bracketed?: boolean }
    | { readonly k: typeof K_INDENT; readonly doc: Doc; readonly breaks: boolean }
    | { readonly k: typeof K_FLAT; readonly doc: Doc; readonly breaks: boolean }
    | { readonly k: typeof K_LINE; readonly flat: string; readonly breaks: false }
    | { readonly k: typeof K_HARDLINE; readonly breaks: true }
    | { readonly k: typeof K_IF_BREAK; readonly broken: string; readonly flat: string; readonly breaks: false }
    | {
          readonly k: typeof K_TYPE_REF;
          readonly text: string;
          readonly name: string;
          readonly written_path: string;
          readonly ref_kind: RefKind;
          readonly breaks: false;
      }
    | { readonly k: typeof K_SUFFIX; readonly text: string; readonly breaks: false }
    | { readonly k: typeof K_MARK; readonly line: number; readonly breaks: false }
    | { readonly k: typeof K_ITEM; readonly id: number; readonly edge: 'start' | 'end'; readonly breaks: false };

export const hardline: Doc = { k: K_HARDLINE, breaks: true };
export const line: Doc = { k: K_LINE, flat: ' ', breaks: false };
export const softline: Doc = { k: K_LINE, flat: '', breaks: false };
const COMMA_LINE: Doc = { k: K_CONCAT, parts: [',', line], breaks: false };
const IF_BREAK_COMMA: Doc = { k: K_IF_BREAK, broken: ',', flat: '', breaks: false };
const INDENT_WIDTH = 4;

const INDENTS: string[] = [];
for (let i = 0; i <= 64; i++) INDENTS.push(' '.repeat(i));

function concat_list(parts: ArrayLike<Doc>): Doc {
    const len = parts.length;
    if (len === 0) return '';
    if (len === 1) return parts[0] as Doc;

    let out: Doc[] | null = null;
    let first: Doc | null = null;
    let breaks = false;
    let pending_str: string | null = null;

    for (let i = 0; i < len; i++) {
        const part = parts[i] as Doc;
        if (typeof part === 'string') {
            if (part.length === 0) continue;
            if (!breaks && part.indexOf('\n') !== -1) breaks = true;
            if (pending_str !== null) {
                pending_str += part;
            } else {
                pending_str = part;
            }
            continue;
        }
        if (pending_str !== null) {
            if (out !== null) {
                out.push(pending_str);
            } else if (first === null) {
                first = pending_str;
            } else {
                out = [first, pending_str];
            }
            pending_str = null;
        }
        if (!breaks && part.breaks) breaks = true;
        if (out !== null) {
            out.push(part);
        } else if (first === null) {
            first = part;
        } else {
            out = [first, part];
        }
    }

    if (pending_str !== null) {
        if (out !== null) {
            out.push(pending_str);
        } else if (first === null) {
            return pending_str;
        } else {
            out = [first, pending_str];
        }
    }

    if (out === null) return first ?? '';
    return { k: K_CONCAT, parts: out, breaks };
}

export function concat(...parts: Doc[]): Doc {
    const len = parts.length;
    if (len === 2) {
        const a = parts[0] as Doc;
        const b = parts[1] as Doc;
        if (a === '') return b;
        if (b === '') return a;
        if (typeof a === 'string' && typeof b === 'string') return a + b;
        const breaks =
            (typeof a === 'string' ? a.indexOf('\n') !== -1 : a.breaks) ||
            (typeof b === 'string' ? b.indexOf('\n') !== -1 : b.breaks);
        return { k: K_CONCAT, parts, breaks };
    }
    if (len === 3) {
        const a = parts[0] as Doc;
        const b = parts[1] as Doc;
        const c = parts[2] as Doc;
        if (typeof a === 'string' && typeof b === 'string' && typeof c === 'string') return a + b + c;
    }
    return concat_list(parts);
}

export function group(...parts: Doc[]): Doc {
    const doc = parts.length === 1 ? (parts[0] as Doc) : concat_list(parts);
    return { k: K_GROUP, doc, breaks: typeof doc === 'string' ? doc.indexOf('\n') !== -1 : doc.breaks };
}

export function bracketed_group(...parts: Doc[]): Doc {
    const doc = parts.length === 1 ? (parts[0] as Doc) : concat_list(parts);
    return {
        k: K_GROUP,
        doc,
        breaks: typeof doc === 'string' ? doc.indexOf('\n') !== -1 : doc.breaks,
        bracketed: true,
    };
}

export function indent(...parts: Doc[]): Doc {
    const doc = parts.length === 1 ? (parts[0] as Doc) : concat_list(parts);
    return { k: K_INDENT, doc, breaks: typeof doc === 'string' ? doc.indexOf('\n') !== -1 : doc.breaks };
}

export function flat(...parts: Doc[]): Doc {
    const doc = parts.length === 1 ? (parts[0] as Doc) : concat_list(parts);
    return { k: K_FLAT, doc, breaks: typeof doc === 'string' ? doc.indexOf('\n') !== -1 : doc.breaks };
}

export function if_break(broken: string, flat_str = ''): Doc {
    if (broken === ',' && flat_str === '') return IF_BREAK_COMMA;
    return { k: K_IF_BREAK, broken, flat: flat_str, breaks: false };
}

export function suffix(text: string): Doc {
    return { k: K_SUFFIX, text, breaks: false };
}

export function mark(line_number: number): Doc {
    return { k: K_MARK, line: line_number, breaks: false };
}

export function item_edge(id: number, edge: 'start' | 'end'): Doc {
    return { k: K_ITEM, id, edge, breaks: false };
}

export function type_ref(text: string, written_path: string, ref_kind: RefKind = 'type'): Doc {
    const dot = text.lastIndexOf('.');
    const slash = text.lastIndexOf('\\');
    const colons = text.lastIndexOf('::');
    let name: string;
    if (colons > 0 && text.charCodeAt(colons - 1) === 58) {
        name = text.split(/\.|::|\\/).at(-1) ?? text;
    } else {
        const dot_end = dot >= 0 ? dot + 1 : 0;
        const slash_end = slash >= 0 ? slash + 1 : 0;
        const colons_end = colons >= 0 ? colons + 2 : 0;
        const start =
            dot_end > slash_end
                ? dot_end > colons_end
                    ? dot_end
                    : colons_end
                : slash_end > colons_end
                  ? slash_end
                  : colons_end;
        name = start === 0 ? text : text.slice(start);
    }
    return { k: K_TYPE_REF, text, name, written_path, ref_kind, breaks: false };
}

export function join(separator: Doc, docs: Doc[]): Doc {
    const len = docs.length;
    if (len === 0) return '';
    if (len === 1) return docs[0] as Doc;

    const sep_is_str = typeof separator === 'string';
    const sep_breaks = sep_is_str ? separator.indexOf('\n') !== -1 : separator.breaks;
    const parts: Doc[] = [];
    let breaks = false;
    let pending_str: string | null = null;

    for (let i = 0; i < len; i++) {
        if (i > 0) {
            if (sep_is_str) {
                if (separator.length > 0) {
                    if (sep_breaks) breaks = true;
                    pending_str = pending_str !== null ? pending_str + separator : separator;
                }
            } else {
                if (pending_str !== null) {
                    parts.push(pending_str);
                    pending_str = null;
                }
                if (sep_breaks) breaks = true;
                parts.push(separator);
            }
        }
        const doc = docs[i] as Doc;
        if (typeof doc === 'string') {
            if (doc.length > 0) {
                if (!breaks && doc.indexOf('\n') !== -1) breaks = true;
                pending_str = pending_str !== null ? pending_str + doc : doc;
            }
        } else {
            if (pending_str !== null) {
                parts.push(pending_str);
                pending_str = null;
            }
            if (!breaks && doc.breaks) breaks = true;
            parts.push(doc);
        }
    }
    if (pending_str !== null) {
        if (parts.length === 0) return pending_str;
        parts.push(pending_str);
    }
    if (parts.length === 0) return '';
    if (parts.length === 1) return parts[0] as Doc;
    return { k: K_CONCAT, parts, breaks };
}

export function bracketed(open: string, items: Doc[], close: string): Doc {
    if (items.length === 0) return open + close;
    const last_item = items[items.length - 1] as Doc;
    const trailing_comma = has_hardline(last_item) ? '' : IF_BREAK_COMMA;
    const joined = join(COMMA_LINE, items);
    const inner_breaks = typeof joined === 'string' ? joined.indexOf('\n') !== -1 : joined.breaks;
    const ind_parts: Doc[] = trailing_comma === '' ? [softline, joined] : [softline, joined, trailing_comma];
    const ind: Doc = {
        k: K_INDENT,
        doc: { k: K_CONCAT, parts: ind_parts, breaks: inner_breaks },
        breaks: inner_breaks,
    };
    const doc: Doc = { k: K_CONCAT, parts: [open, ind, softline, close], breaks: inner_breaks };
    return { k: K_GROUP, doc, breaks: inner_breaks, bracketed: true };
}

export function ends_with_brackets(doc: Doc): boolean {
    if (typeof doc === 'string') return false;
    if (doc.k === K_GROUP) return doc.bracketed === true;
    if (doc.k !== K_CONCAT) return false;
    const parts = doc.parts;
    for (let i = parts.length - 1; i >= 0; i--) {
        const part = parts[i] as Doc;
        if (part !== '') return ends_with_brackets(part);
    }
    return false;
}

export function has_hardline(doc: Doc): boolean {
    if (typeof doc === 'string') return doc.indexOf('\n') !== -1;
    return doc.breaks;
}

function collect_flat_text(doc: Doc, out: string[]): void {
    if (typeof doc === 'string') {
        if (doc.length > 0) out.push(doc);
        return;
    }
    switch (doc.k) {
        case K_CONCAT: {
            const parts = doc.parts;
            for (let i = 0; i < parts.length; i++) collect_flat_text(parts[i] as Doc, out);
            return;
        }
        case K_GROUP:
        case K_INDENT:
        case K_FLAT:
            collect_flat_text(doc.doc, out);
            return;
        case K_LINE:
            if (doc.flat.length > 0) out.push(doc.flat);
            return;
        case K_HARDLINE:
            out.push('\n');
            return;
        case K_IF_BREAK:
            if (doc.flat.length > 0) out.push(doc.flat);
            return;
        case K_TYPE_REF:
            if (doc.text.length > 0) out.push(doc.text);
            return;
    }
}

export function flat_text(doc: Doc): string {
    if (typeof doc === 'string') return doc;
    if (doc.k === K_TYPE_REF) return doc.text;
    const out: string[] = [];
    collect_flat_text(doc, out);
    return out.length === 0 ? '' : out.length === 1 ? (out[0] as string) : out.join('');
}

/** Returns true iff `flat_text(doc).length > limit`, stopping early without allocating strings. */
export function flat_length_gt(doc: Doc, limit: number): boolean {
    let remaining = limit;
    const stack: Doc[] = [doc];
    while (stack.length > 0) {
        const cur = stack.pop() as Doc;
        if (typeof cur === 'string') {
            remaining -= cur.length;
            if (remaining < 0) return true;
            continue;
        }
        switch (cur.k) {
            case K_CONCAT: {
                const parts = cur.parts;
                for (let i = parts.length - 1; i >= 0; i--) stack.push(parts[i] as Doc);
                break;
            }
            case K_GROUP:
            case K_INDENT:
            case K_FLAT:
                stack.push(cur.doc);
                break;
            case K_LINE:
                remaining -= cur.flat.length;
                if (remaining < 0) return true;
                break;
            case K_HARDLINE:
                remaining -= 1;
                if (remaining < 0) return true;
                break;
            case K_IF_BREAK:
                remaining -= cur.flat.length;
                if (remaining < 0) return true;
                break;
            case K_TYPE_REF:
                remaining -= cur.text.length;
                if (remaining < 0) return true;
                break;
        }
    }
    return false;
}

function is_js_ws(code: number): boolean {
    if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
    if (code < 127) return false;
    return String.fromCharCode(code).trim() === '';
}

/**
 * Equivalent to `!/^$|[;{},:]$|^(#|\/\/|\/\*|\*)/.test(flat_text(doc).trim())`,
 * inspecting only the first two and last one non-whitespace characters with zero string allocations.
 */
export function php_needs_semicolon(doc: Doc): boolean {
    let c0 = -1;
    let c1 = -1;
    const stack: Doc[] = [doc];
    while (stack.length > 0 && c1 < 0) {
        const cur = stack.pop() as Doc;
        if (typeof cur === 'string') {
            for (let i = 0; i < cur.length; i++) {
                const code = cur.charCodeAt(i);
                if (is_js_ws(code)) continue;
                if (c0 < 0) {
                    c0 = code;
                    // `#` (35) or `*` (42) at start -> no semicolon needed
                    if (c0 === 35 || c0 === 42) return false;
                    // Anything other than `/` (47) cannot start `//` or `/*` -> done scanning start!
                    if (c0 !== 47) {
                        c1 = 0;
                        break;
                    }
                } else {
                    c1 = code;
                    // `//` (47, 47) or `/*` (47, 42) -> no semicolon needed
                    if (c1 === 47 || c1 === 42) return false;
                    break;
                }
            }
            continue;
        }
        switch (cur.k) {
            case K_CONCAT: {
                const parts = cur.parts;
                for (let i = parts.length - 1; i >= 0; i--) stack.push(parts[i] as Doc);
                break;
            }
            case K_GROUP:
            case K_INDENT:
            case K_FLAT:
                stack.push(cur.doc);
                break;
            case K_IF_BREAK:
                if (cur.flat.length > 0) stack.push(cur.flat);
                break;
            case K_TYPE_REF:
                if (cur.text.length > 0) stack.push(cur.text);
                break;
        }
    }
    if (c0 < 0) return false;

    // Scan from the right for the last non-whitespace character.
    stack.length = 0;
    stack.push(doc);
    while (stack.length > 0) {
        const cur = stack.pop() as Doc;
        if (typeof cur === 'string') {
            for (let i = cur.length - 1; i >= 0; i--) {
                const code = cur.charCodeAt(i);
                if (is_js_ws(code)) continue;
                // `;` (59), `{` (123), `}` (125), `,` (44), `:` (58)
                return code !== 59 && code !== 123 && code !== 125 && code !== 44 && code !== 58;
            }
            continue;
        }
        switch (cur.k) {
            case K_CONCAT: {
                const parts = cur.parts;
                for (let i = 0; i < parts.length; i++) stack.push(parts[i] as Doc);
                break;
            }
            case K_GROUP:
            case K_INDENT:
            case K_FLAT:
                stack.push(cur.doc);
                break;
            case K_IF_BREAK:
                if (cur.flat.length > 0) stack.push(cur.flat);
                break;
            case K_TYPE_REF:
                if (cur.text.length > 0) stack.push(cur.text);
                break;
        }
    }
    return false;
}

const MODE_FLAT = 0;
const MODE_BREAK = 1;

// Reusable scratch stacks for `fits` to avoid per-call allocations.
const fits_docs: Doc[] = [];
const fits_modes: number[] = [];

function has_non_ws(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (!is_js_ws(text.charCodeAt(i))) return true;
    }
    return false;
}

function finalize_line(parts: string[], pending_suffix: string): string {
    if (pending_suffix.length > 0) parts.push(pending_suffix);
    const len = parts.length;
    if (len === 0) return '';
    const text = len === 1 ? (parts[0] as string) : parts.join('');
    parts.length = 0;
    if (text.length === 0) return '';
    const last = text.charCodeAt(text.length - 1);
    return last <= 32 || last >= 127 ? text.trimEnd() : text;
}

export function print_doc(doc: Doc, width: number): PrintedLine[] {
    const lines: PrintedLine[] = [];
    let current: PrintedLine = { text: '', source_line: 0, refs: [], item: null };
    const line_parts: string[] = [];
    let line_len = 0;
    let line_has_content = false;
    const open_items: number[] = [];
    let current_mark = 0;
    let pending_suffix = '';
    lines.push(current);

    const s_doc: Doc[] = [doc];
    const s_ind: number[] = [0];
    const s_mode: number[] = [MODE_BREAK];
    let sp = 1;

    while (sp > 0) {
        sp--;
        const cur = s_doc[sp] as Doc;
        const indentation = s_ind[sp] as number;
        const mode = s_mode[sp] as number;

        if (typeof cur === 'string') {
            if (cur.length === 0) continue;
            let nl = cur.indexOf('\n');
            if (nl === -1) {
                if (!line_has_content && has_non_ws(cur)) {
                    line_has_content = true;
                    if (current.item === null && open_items.length > 0) {
                        current.item = open_items[open_items.length - 1] as number;
                    }
                }
                line_parts.push(cur);
                line_len += cur.length;
                continue;
            }
            if (nl > 0) {
                const head = cur.slice(0, nl);
                if (!line_has_content && has_non_ws(head)) {
                    line_has_content = true;
                    if (current.item === null && open_items.length > 0) {
                        current.item = open_items[open_items.length - 1] as number;
                    }
                }
                line_parts.push(head);
                line_len += head.length;
            }
            while (true) {
                current.text = finalize_line(line_parts, pending_suffix);
                pending_suffix = '';
                const pad = indentation < INDENTS.length ? (INDENTS[indentation] as string) : ' '.repeat(indentation);
                if (pad.length > 0) line_parts.push(pad);
                line_len = indentation;
                line_has_content = false;
                current = { text: '', source_line: current_mark, refs: [], item: null };
                lines.push(current);

                const start = nl + 1;
                nl = cur.indexOf('\n', start);
                if (nl === -1) {
                    if (start < cur.length) {
                        const tail = cur.slice(start);
                        if (!line_has_content && has_non_ws(tail)) {
                            line_has_content = true;
                            if (current.item === null && open_items.length > 0) {
                                current.item = open_items[open_items.length - 1] as number;
                            }
                        }
                        line_parts.push(tail);
                        line_len += tail.length;
                    }
                    break;
                }
                if (nl > start) {
                    const seg = cur.slice(start, nl);
                    if (!line_has_content && has_non_ws(seg)) {
                        line_has_content = true;
                        if (current.item === null && open_items.length > 0) {
                            current.item = open_items[open_items.length - 1] as number;
                        }
                    }
                    line_parts.push(seg);
                    line_len += seg.length;
                }
            }
            continue;
        }
        switch (cur.k) {
            case K_CONCAT: {
                const parts = cur.parts;
                for (let index = parts.length - 1; index >= 0; index--) {
                    s_doc[sp] = parts[index] as Doc;
                    s_ind[sp] = indentation;
                    s_mode[sp] = mode;
                    sp++;
                }
                break;
            }
            case K_INDENT:
                s_doc[sp] = cur.doc;
                s_ind[sp] = indentation + INDENT_WIDTH;
                s_mode[sp] = mode;
                sp++;
                break;
            case K_FLAT:
                s_doc[sp] = cur.doc;
                s_ind[sp] = indentation;
                s_mode[sp] = MODE_FLAT;
                sp++;
                break;
            case K_GROUP: {
                const is_flat =
                    mode === MODE_FLAT || (!cur.breaks && fits(cur.doc, s_doc, s_mode, sp, width - line_len));
                s_doc[sp] = cur.doc;
                s_ind[sp] = indentation;
                s_mode[sp] = is_flat ? MODE_FLAT : MODE_BREAK;
                sp++;
                break;
            }
            case K_LINE:
                if (mode === MODE_FLAT) {
                    if (cur.flat.length > 0) {
                        line_parts.push(cur.flat);
                        line_len += cur.flat.length;
                    }
                } else {
                    current.text = finalize_line(line_parts, pending_suffix);
                    pending_suffix = '';
                    const pad =
                        indentation < INDENTS.length ? (INDENTS[indentation] as string) : ' '.repeat(indentation);
                    if (pad.length > 0) line_parts.push(pad);
                    line_len = indentation;
                    line_has_content = false;
                    current = { text: '', source_line: current_mark, refs: [], item: null };
                    lines.push(current);
                }
                break;
            case K_HARDLINE: {
                current.text = finalize_line(line_parts, pending_suffix);
                pending_suffix = '';
                const pad = indentation < INDENTS.length ? (INDENTS[indentation] as string) : ' '.repeat(indentation);
                if (pad.length > 0) line_parts.push(pad);
                line_len = indentation;
                line_has_content = false;
                current = { text: '', source_line: current_mark, refs: [], item: null };
                lines.push(current);
                break;
            }
            case K_IF_BREAK: {
                const chunk = mode === MODE_BREAK ? cur.broken : cur.flat;
                if (chunk.length > 0) {
                    if (!line_has_content && has_non_ws(chunk)) {
                        line_has_content = true;
                        if (current.item === null && open_items.length > 0) {
                            current.item = open_items[open_items.length - 1] as number;
                        }
                    }
                    line_parts.push(chunk);
                    line_len += chunk.length;
                }
                break;
            }
            case K_TYPE_REF: {
                const t = cur.text;
                current.refs.push({
                    start: line_len,
                    end: line_len + t.length,
                    name: cur.name,
                    written_path: cur.written_path,
                    kind: cur.ref_kind,
                });
                if (t.length > 0) {
                    if (!line_has_content && has_non_ws(t)) {
                        line_has_content = true;
                        if (current.item === null && open_items.length > 0) {
                            current.item = open_items[open_items.length - 1] as number;
                        }
                    }
                    line_parts.push(t);
                    line_len += t.length;
                }
                break;
            }
            case K_SUFFIX:
                pending_suffix += cur.text;
                break;
            case K_MARK:
                current_mark = cur.line;
                if (!line_has_content) current.source_line = cur.line;
                break;
            case K_ITEM:
                if (cur.edge === 'start') open_items.push(cur.id);
                else open_items.pop();
                break;
        }
    }
    current.text = finalize_line(line_parts, pending_suffix);
    return lines;
}

function fits(doc: Doc, rest_docs: Doc[], rest_modes: number[], rest_len: number, remaining_width: number): boolean {
    let remaining = remaining_width;
    fits_docs[0] = doc;
    fits_modes[0] = MODE_FLAT;
    let fp = 1;
    let rest_index = rest_len - 1;

    while (remaining >= 0) {
        let next: Doc;
        let mode: number;
        if (fp > 0) {
            fp--;
            next = fits_docs[fp] as Doc;
            mode = fits_modes[fp] as number;
        } else if (rest_index >= 0) {
            next = rest_docs[rest_index] as Doc;
            mode = rest_modes[rest_index] as number;
            rest_index--;
        } else {
            fits_docs.length = 0;
            return true;
        }

        if (typeof next === 'string') {
            const newline_index = next.indexOf('\n');
            if (newline_index >= 0) {
                fits_docs.length = 0;
                return remaining - newline_index >= 0;
            }
            remaining -= next.length;
            continue;
        }
        switch (next.k) {
            case K_CONCAT: {
                const parts = next.parts;
                for (let index = parts.length - 1; index >= 0; index--) {
                    fits_docs[fp] = parts[index] as Doc;
                    fits_modes[fp] = mode;
                    fp++;
                }
                break;
            }
            case K_INDENT:
                fits_docs[fp] = next.doc;
                fits_modes[fp] = mode;
                fp++;
                break;
            case K_FLAT:
                fits_docs[fp] = next.doc;
                fits_modes[fp] = MODE_FLAT;
                fp++;
                break;
            case K_GROUP:
                fits_docs[fp] = next.doc;
                fits_modes[fp] = next.breaks ? MODE_BREAK : mode;
                fp++;
                break;
            case K_LINE:
                if (mode === MODE_BREAK) {
                    fits_docs.length = 0;
                    return true;
                }
                remaining -= next.flat.length;
                break;
            case K_HARDLINE:
                fits_docs.length = 0;
                return true;
            case K_IF_BREAK:
                remaining -= (mode === MODE_BREAK ? next.broken : next.flat).length;
                break;
            case K_TYPE_REF:
                remaining -= next.text.length;
                break;
        }
    }
    fits_docs.length = 0;
    return false;
}
