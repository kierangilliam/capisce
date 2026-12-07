export type RefKind = 'type' | 'function' | 'attribute';

export type TypeRef = { start: number; end: number; name: string; written_path: string; kind: RefKind };

export type Doc =
    | string
    | { kind: 'concat'; parts: Doc[] }
    | { kind: 'group'; doc: Doc; breaks: boolean; bracketed?: boolean }
    | { kind: 'indent'; doc: Doc }
    | { kind: 'flat'; doc: Doc }
    | { kind: 'line'; flat: string }
    | { kind: 'hardline' }
    | { kind: 'if_break'; broken: string; flat: string }
    | { kind: 'type_ref'; text: string; name: string; written_path: string; ref_kind: RefKind }
    | { kind: 'suffix'; text: string }
    | { kind: 'mark'; line: number }
    | { kind: 'item'; id: number; edge: 'start' | 'end' };

export type PrintedLine = { text: string; source_line: number; refs: TypeRef[]; item: number | null };

export const hardline: Doc = { kind: 'hardline' };
export const line: Doc = { kind: 'line', flat: ' ' };
export const softline: Doc = { kind: 'line', flat: '' };
const INDENT_WIDTH = 4;

export function concat(...parts: Doc[]): Doc {
    return { kind: 'concat', parts };
}

export function group(...parts: Doc[]): Doc {
    const doc = concat(...parts);
    return { kind: 'group', doc, breaks: has_hardline(doc) };
}

export function indent(...parts: Doc[]): Doc {
    return { kind: 'indent', doc: concat(...parts) };
}

export function flat(...parts: Doc[]): Doc {
    return { kind: 'flat', doc: concat(...parts) };
}

export function if_break(broken: string, flat = ''): Doc {
    return { kind: 'if_break', broken, flat };
}

export function suffix(text: string): Doc {
    return { kind: 'suffix', text };
}

export function mark(line_number: number): Doc {
    return { kind: 'mark', line: line_number };
}

export function item_edge(id: number, edge: 'start' | 'end'): Doc {
    return { kind: 'item', id, edge };
}

export function type_ref(text: string, written_path: string, ref_kind: RefKind = 'type'): Doc {
    const name = text.split('.').at(-1) ?? text;
    return { kind: 'type_ref', text, name, written_path, ref_kind };
}

export function join(separator: Doc, docs: Doc[]): Doc {
    return concat(...docs.flatMap((doc, index) => (index === 0 ? [doc] : [separator, doc])));
}

export function bracketed(open: string, items: Doc[], close: string): Doc {
    if (items.length === 0) return open + close;
    const trailing_comma = has_hardline(items.at(-1) ?? '') ? '' : if_break(',');
    const doc = concat(open, indent(softline, join(concat(',', line), items), trailing_comma), softline, close);
    return { kind: 'group', doc, breaks: has_hardline(doc), bracketed: true };
}

export function ends_with_brackets(doc: Doc): boolean {
    if (typeof doc === 'string') return false;
    if (doc.kind === 'group') return doc.bracketed === true;
    if (doc.kind !== 'concat') return false;
    const last = doc.parts.findLast((part) => part !== '');
    return last !== undefined && ends_with_brackets(last);
}

export function has_hardline(doc: Doc): boolean {
    if (typeof doc === 'string') return doc.includes('\n');
    switch (doc.kind) {
        case 'concat':
            return doc.parts.some(has_hardline);
        case 'group':
            return doc.breaks;
        case 'indent':
        case 'flat':
            return has_hardline(doc.doc);
        case 'hardline':
            return true;
        default:
            return false;
    }
}

export function flat_text(doc: Doc): string {
    if (typeof doc === 'string') return doc;
    switch (doc.kind) {
        case 'concat':
            return doc.parts.map(flat_text).join('');
        case 'group':
        case 'indent':
        case 'flat':
            return flat_text(doc.doc);
        case 'line':
            return doc.flat;
        case 'hardline':
            return '\n';
        case 'if_break':
            return doc.flat;
        case 'type_ref':
            return doc.text;
        default:
            return '';
    }
}

type Mode = 'flat' | 'break';
type Command = { indentation: number; mode: Mode; doc: Doc };

export function print_doc(doc: Doc, width: number): PrintedLine[] {
    const lines: PrintedLine[] = [];
    let current: PrintedLine = { text: '', source_line: 0, refs: [], item: null };
    const open_items: number[] = [];
    let current_mark = 0;
    let pending_suffix = '';
    lines.push(current);
    const stack: Command[] = [{ indentation: 0, mode: 'break', doc }];

    function new_line(indentation: number) {
        current.text = (current.text + pending_suffix).trimEnd();
        pending_suffix = '';
        current = { text: ' '.repeat(indentation), source_line: current_mark, refs: [], item: null };
        lines.push(current);
    }

    function append(text: string) {
        if (current.item === null && text.trim() !== '') current.item = open_items.at(-1) ?? null;
        current.text += text;
    }

    function write(text: string, indentation: number) {
        const [first = '', ...rest] = text.split('\n');
        append(first);
        for (const part of rest) {
            new_line(indentation);
            append(part);
        }
    }

    while (stack.length > 0) {
        const command = stack.pop() as Command;
        const { indentation, mode } = command;
        const doc = command.doc;
        if (typeof doc === 'string') {
            write(doc, indentation);
            continue;
        }
        switch (doc.kind) {
            case 'concat':
                for (let index = doc.parts.length - 1; index >= 0; index--) {
                    stack.push({ indentation, mode, doc: doc.parts[index] as Doc });
                }
                break;
            case 'indent':
                stack.push({ indentation: indentation + INDENT_WIDTH, mode, doc: doc.doc });
                break;
            case 'flat':
                stack.push({ indentation, mode: 'flat', doc: doc.doc });
                break;
            case 'group': {
                const flat = mode === 'flat' || (!doc.breaks && fits(doc.doc, stack, width - current.text.length));
                stack.push({ indentation, mode: flat ? 'flat' : 'break', doc: doc.doc });
                break;
            }
            case 'line':
                if (mode === 'flat') current.text += doc.flat;
                else new_line(indentation);
                break;
            case 'hardline':
                new_line(indentation);
                break;
            case 'if_break':
                append(mode === 'break' ? doc.broken : doc.flat);
                break;
            case 'type_ref':
                current.refs.push({
                    start: current.text.length,
                    end: current.text.length + doc.text.length,
                    name: doc.name,
                    written_path: doc.written_path,
                    kind: doc.ref_kind,
                });
                append(doc.text);
                break;
            case 'suffix':
                pending_suffix += doc.text;
                break;
            case 'mark':
                current_mark = doc.line;
                if (current.text.trim() === '') current.source_line = doc.line;
                break;
            case 'item':
                if (doc.edge === 'start') open_items.push(doc.id);
                else open_items.pop();
                break;
        }
    }
    current.text = (current.text + pending_suffix).trimEnd();
    return lines;
}

function fits(doc: Doc, rest: Command[], remaining_width: number): boolean {
    let remaining = remaining_width;
    const commands: Command[] = [{ indentation: 0, mode: 'flat', doc }];
    let rest_index = rest.length - 1;
    while (remaining >= 0) {
        const command = commands.pop() ?? rest[rest_index--];
        if (!command) return true;
        const { mode, doc: next } = command;
        if (typeof next === 'string') {
            const newline_index = next.indexOf('\n');
            if (newline_index >= 0) return remaining - newline_index >= 0;
            remaining -= next.length;
            continue;
        }
        switch (next.kind) {
            case 'concat':
                for (let index = next.parts.length - 1; index >= 0; index--) {
                    commands.push({ indentation: 0, mode, doc: next.parts[index] as Doc });
                }
                break;
            case 'indent':
                commands.push({ indentation: 0, mode, doc: next.doc });
                break;
            case 'flat':
                commands.push({ indentation: 0, mode: 'flat', doc: next.doc });
                break;
            case 'group':
                commands.push({ indentation: 0, mode: next.breaks ? 'break' : mode, doc: next.doc });
                break;
            case 'line':
                if (mode === 'break') return true;
                remaining -= next.flat.length;
                break;
            case 'hardline':
                return true;
            case 'if_break':
                remaining -= (mode === 'break' ? next.broken : next.flat).length;
                break;
            case 'type_ref':
                remaining -= next.text.length;
                break;
        }
    }
    return false;
}
