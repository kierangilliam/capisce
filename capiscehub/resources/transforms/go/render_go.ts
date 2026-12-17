import type { Node } from '../tree';
import type { RenderedFile, RenderedItem, Uses } from '../types';
import {
    concat,
    type Doc,
    flat,
    flat_text,
    group,
    hardline,
    indent,
    item_edge,
    join,
    line,
    mark,
    print_doc,
    suffix,
    type_ref,
} from '../pretty_printer';
import {
    ADD,
    AND,
    argument_list,
    type Arm,
    ATOM,
    atom,
    BIT_AND,
    BIT_OR,
    BIT_XOR,
    type Branch,
    COMPARE,
    DEFAULT_FLAVOR,
    type Expr,
    F,
    type FlavorName,
    type FormatPart,
    LAMBDA,
    MULTIPLY,
    OR,
    SHIFT,
    UNARY,
    use_flavor,
    wrap,
} from '../flavor';
import {
    collect_uses,
    is_builtin_type,
    is_empty_struct,
    is_integer_type,
    qualified_doc,
    result_types,
    returns_doc,
    type_doc,
} from './go_types';

export type GoOptions = {
    /** Target line width before groups break across lines. */
    width: number;
    /** Show `name: type` for function parameters; `false` shows only the names. */
    parameter_types: boolean;
    /** The syntax to write pseudocode in: `python`, `typescript` or `php`. */
    flavor: FlavorName;
};

export const DEFAULT_GO_OPTIONS: GoOptions = { width: 80, parameter_types: true, flavor: DEFAULT_FLAVOR };

export type GoApi = {
    expression(node: Node): Doc;
    statements(node: Node): Doc[];
    type(node: Node | null): Doc;
    options: GoOptions;
};

/** Returns a Doc to replace the built-in rendering, or `undefined` to keep it. */
export type GoHandler = (node: Node, api: GoApi, fallback: () => Doc) => Doc | Doc[] | undefined | null;

export type GoHandlers = {
    statements?: Record<string, GoHandler>;
    expressions?: Record<string, GoHandler>;
};

export type GoSettings = { options: GoOptions; handlers: GoHandlers };

type Statement = { doc: Doc; code: boolean };
/** A run of methods on one receiver, shown together as that type's implementation. */
type Entry = { node: Node } | { receiver: Node; nodes: Node[] };
/** The function being rendered: its result types (null when unknown), receiver name and locals. */
type Scope = {
    results: Node[] | null;
    /** Named results other than the error: a bare `return` returns them. */
    named: Node[];
    receiver: string | null;
    locals: Set<string>;
    reassigned: Set<string>;
};

const BINARY: Record<string, [string | (() => string), number]> = {
    '||': [() => F.or, OR],
    '&&': [() => F.and, AND],
    '==': [() => F.equals, COMPARE],
    '!=': [() => F.not_equals, COMPARE],
    '<': ['<', COMPARE],
    '>': ['>', COMPARE],
    '<=': ['<=', COMPARE],
    '>=': ['>=', COMPARE],
    '|': ['|', BIT_OR],
    '^': ['^', BIT_XOR],
    '&': ['&', BIT_AND],
    '&^': ['&^', BIT_AND],
    '<<': ['<<', SHIFT],
    '>>': ['>>', SHIFT],
    '+': ['+', ADD],
    '-': ['-', ADD],
    '*': ['*', MULTIPLY],
    '/': ['/', MULTIPLY],
    '%': ['%', MULTIPLY],
};
const ITEM_TYPES = new Set([
    'function_declaration',
    'method_declaration',
    'type_declaration',
    'const_declaration',
    'var_declaration',
]);
/** Calls whose format string is at this argument position. */
const FORMAT_POSITION: Record<string, number> = {
    Sprintf: 0,
    Printf: 0,
    Errorf: 0,
    Fatalf: 0,
    Panicf: 0,
    Logf: 0,
    Skipf: 0,
    Infof: 0,
    Warnf: 0,
    Warningf: 0,
    Debugf: 0,
    Tracef: 0,
    Fprintf: 1,
};
const PRINTS = new Set(['Println', 'Print', 'Printf']);
/** Packages assumed imported when a fragment has no import block. */
const COMMON_PACKAGES = [
    'fmt',
    'errors',
    'strings',
    'strconv',
    'time',
    'log',
    'os',
    'sort',
    'slices',
    'maps',
    'http',
    'json',
    'context',
    'io',
    'sync',
    'math',
];
const INDEX_NAME = /^(i|j|n|idx|index|pos|position|row|col|offset|\w+(Index|Idx))$/;

let items: RenderedItem[] = [];
let settings: GoSettings;
let stmt_handlers: Record<string, GoHandler> | undefined;
let expr_handlers: Record<string, GoHandler> | undefined;
let packages = new Set<string>();
let globals = new Set<string>();
/** Types an iota block enumerates; their `type Kind int` line would only repeat the enum's name. */
let enum_types = new Set<string>();
let scope: Scope = empty_scope();
const api: GoApi = {
    expression: (node) => expression(node).doc,
    statements: (node) => statements_of(node).map((statement) => statement.doc),
    type: (node) => type_doc(node),
    get options() {
        return settings.options;
    },
};

function empty_scope(): Scope {
    return { results: null, named: [], receiver: null, locals: new Set(), reassigned: new Set() };
}

function non_empty_handlers(table: Record<string, GoHandler> | undefined): Record<string, GoHandler> | undefined {
    if (!table) return undefined;
    for (const _ in table) return table;
    return undefined;
}

export function render_go(root: Node, with_settings: GoSettings): RenderedFile {
    settings = with_settings;
    stmt_handlers = non_empty_handlers(with_settings.handlers.statements);
    expr_handlers = non_empty_handlers(with_settings.handlers.expressions);
    use_flavor(settings.options.flavor);
    items = [];
    scope = empty_scope();
    const uses: Uses = collect_uses(root);
    const imported = Object.keys(uses.names);
    packages = new Set(imported.length > 0 || uses.globs.length > 0 ? imported : COMMON_PACKAGES);
    globals = top_level_names(root);
    enum_types = new Set(
        root.namedChildren.flatMap((child) => {
            const type = child.type === 'const_declaration' ? enumeration_type(specs_of(child)) : undefined;
            return type ? [type] : [];
        }),
    );
    const statements = block_statements(entries_of(root.namedChildren), true);
    while (statements[0]?.doc === '') statements.shift();
    while (statements.at(-1)?.doc === '') statements.pop();
    const lines = print_doc(
        join(
            hardline,
            statements.map((statement) => statement.doc),
        ),
        settings.options.width,
    );
    return { lines, uses, items: with_parents(items) };
}

function top_level_names(root: Node): Set<string> {
    const names = new Set<string>();
    for (const child of root.namedChildren) {
        if (child.type !== 'const_declaration' && child.type !== 'var_declaration') continue;
        for (const spec of child.descendantsOfType(['const_spec', 'var_spec'])) {
            for (const name of spec.childrenForFieldName('name')) names.add(name.text);
        }
    }
    return names;
}

// ---------------------------------------------------------------- Items and blocks

function receiver_type(method: Node): Node | null {
    const parameter = method.childForFieldName('receiver')?.namedChildren[0];
    let type = parameter?.childForFieldName('type') ?? null;
    while (type?.type === 'pointer_type' || type?.type === 'parenthesized_type') type = type.namedChildren[0] ?? null;
    return type;
}

function receiver_name(method: Node): string {
    const type = receiver_type(method);
    return (type?.type === 'generic_type' ? type.childForFieldName('type')?.text : type?.text) ?? '';
}

/** Groups consecutive methods of one receiver (with the comments around them) into one entry. */
function entries_of(nodes: Node[]): Entry[] {
    const entries: Entry[] = [];
    let index = 0;
    while (index < nodes.length) {
        const start = index;
        while (nodes[index]?.type === 'comment' && is_adjacent(nodes[index], nodes[index + 1])) index++;
        const node = nodes[index];
        if (node?.type !== 'method_declaration') {
            for (let at = start; at <= index && at < nodes.length; at++) entries.push({ node: nodes[at] as Node });
            index++;
            continue;
        }
        const receiver = receiver_name(node);
        let end = index;
        let probe = index + 1;
        while (probe < nodes.length) {
            const next = nodes[probe] as Node;
            if (next.type === 'method_declaration' && receiver_name(next) === receiver) end = probe;
            else if (next.type !== 'comment') break;
            probe++;
        }
        entries.push({ receiver: receiver_type(node) as Node, nodes: nodes.slice(start, end + 1) });
        index = end + 1;
    }
    return entries;
}

function is_adjacent(above: Node | undefined, below: Node | undefined): boolean {
    return !!above && !!below && below.startRow === end_row(above) + 1;
}

function first_node(entry: Entry): Node {
    return 'node' in entry ? entry.node : (entry.nodes[0] as Node);
}

function last_node(entry: Entry): Node {
    return 'node' in entry ? entry.node : (entry.nodes.at(-1) as Node);
}

function item_name(node: Node): string {
    if (node.type === 'function_declaration' || node.type === 'method_declaration') return field_text(node, 'name');
    const spec = node.namedChildren.find((child) => child.type !== 'comment');
    const named = spec?.type === 'var_spec_list' ? spec.namedChildren.find((child) => child.type === 'var_spec') : spec;
    return named?.childForFieldName('name')?.text ?? '';
}

const ITEM_KINDS: Record<string, string> = {
    function_declaration: 'function',
    method_declaration: 'method',
    type_declaration: 'type',
    const_declaration: 'const',
    var_declaration: 'var',
};

function register_item(first: Node, last: Node, kind: string, name: string): number {
    const id = items.length;
    items.push({ id, kind, name, start_line: first.startRow + 1, end_line: end_row(last) + 1, parent: null });
    return id;
}

function with_parents(all: RenderedItem[]): RenderedItem[] {
    const n = all.length;
    const result: RenderedItem[] = [];
    result.length = n;
    for (let i = 0; i < n; i++) {
        const item = all[i] as RenderedItem;
        let best_id: number | null = null;
        let best_span = Infinity;
        for (let j = 0; j < n; j++) {
            if (i === j) continue;
            const other = all[j] as RenderedItem;
            if (other.start_line <= item.start_line && other.end_line >= item.end_line) {
                const span = other.end_line - other.start_line;
                if (span < best_span) {
                    best_span = span;
                    best_id = other.id;
                }
            }
        }
        result[i] = { ...item, parent: best_id };
    }
    return result;
}

function close_item(statements: Statement[], from: number, id: number): void {
    const first = statements.slice(from).find((statement) => statement.doc !== '');
    const last = statements.at(-1);
    if (!first || !last || statements.length <= from) return;
    first.doc = concat(item_edge(id, 'start'), first.doc);
    last.doc = concat(last.doc, item_edge(id, 'end'));
}

/** Where each item's doc comment starts: comment lines directly above it belong to it. */
function item_regions(entries: Entry[]): Map<number, number> | null {
    let regions: Map<number, number> | null = null;
    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index] as Entry;
        if ('node' in entry && !ITEM_TYPES.has(entry.node.type)) continue;
        let start = index;
        while (start > 0) {
            const above = entries[start - 1] as Entry;
            if (!('node' in above) || above.node.type !== 'comment') break;
            if (!is_adjacent(above.node, first_node(entries[start] as Entry))) break;
            start--;
        }
        (regions ??= new Map()).set(start, index);
    }
    return regions;
}

function block_statements(entries: Entry[], items_here: boolean): Statement[] {
    const regions = items_here ? item_regions(entries) : null;
    const statements: Statement[] = [];
    let previous: Node | undefined;
    let open: { id: number; from: number; end_index: number } | undefined;
    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index] as Entry;
        const node = first_node(entry);
        const region_end = regions ? regions.get(index) : undefined;
        if (region_end !== undefined && !open) {
            const item = entries[region_end] as Entry;
            const item_node = first_node(item);
            const kind = 'node' in item ? (ITEM_KINDS[item_node.type] ?? item_node.type) : 'impl';
            const name = 'node' in item ? item_name(item_node) : flat_text(type_doc(item.receiver));
            open = {
                id: register_item(node, last_node(item), kind, name),
                from: statements.length,
                end_index: region_end,
            };
        }
        const last = statements.at(-1);
        if (previous && node.type === 'comment' && node.startRow === end_row(previous) && last) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(node)));
            previous = node;
            continue;
        }
        if (previous && node.startRow > end_row(previous) + 1 && last && last.doc !== '') {
            statements.push({ doc: '', code: false });
        }
        if ('node' in entry) {
            const next = entries[index + 1];
            const collapsed = next && 'node' in next ? propagated(entry.node, next.node) : undefined;
            if (collapsed) {
                statements.push(collapsed);
                index++;
                previous = next && 'node' in next ? next.node : node;
            } else {
                statements.push(...statements_of(entry.node));
                previous = entry.node;
            }
        } else {
            statements.push(implementation(entry));
            previous = last_node(entry);
        }
        if (open && index >= open.end_index) {
            close_item(statements, open.from, open.id);
            open = undefined;
        }
    }
    return statements;
}

function implementation(entry: { receiver: Node; nodes: Node[] }): Statement {
    const body = block_statements(
        entry.nodes.map((node) => ({ node })),
        true,
    );
    const first = entry.nodes[0] as Node;
    return code(first, F.implementation(type_doc(entry.receiver), null, docs_of(body)));
}

function nodes_of_block(block: Node | null | undefined): Node[] {
    if (!block) return [];
    const children = block.namedChildren;
    for (let i = 0; i < children.length; i++) {
        const child = children[i] as Node;
        if (child.type === 'statement_list') return child.namedChildren;
    }
    return children;
}

function body_of(block: Node | null | undefined): Statement[] {
    return block_statements(
        nodes_of_block(block).map((node) => ({ node })),
        false,
    );
}

function code(node: Node, doc: Doc): Statement {
    return { doc: concat(mark(node.startRow + 1), F.statement(doc)), code: true };
}

/** The docs of a body. One without code (only comments) gets an explicit empty statement in Python. */
function docs_of(statements: Statement[]): Doc[] {
    const docs = statements.map((statement) => statement.doc);
    if (statements.length > 0 && !statements.some((statement) => statement.code) && F.name === 'python') {
        return [...docs, 'pass'];
    }
    return docs;
}

function field_text(node: Node, field: string): string {
    return node.fieldText(field);
}

function end_row(node: Node): number {
    const row = node.endRow;
    return node.endColumn === 0 && row > node.startRow ? row - 1 : row;
}

function comment_text(node: Node): string {
    if (node.text.startsWith('//')) return F.comment(node.text.trimEnd().replace(/^\/\/\s?/, ''));
    const body = node.text.replace(/^\/\*\*?/, '').replace(/\*\/$/, '');
    return body
        .split('\n')
        .map((text) => text.replace(/^\s*\*?\s?/, ''))
        .filter((text, index, all) => text !== '' || (index > 0 && index < all.length - 1))
        .map((text) => F.comment(text))
        .join('\n');
}

// ---------------------------------------------------------------- Statements

function statements_of(node: Node): Statement[] {
    const handler = stmt_handlers?.[node.type];
    if (!handler) return builtin_statements(node);
    let built: Statement[] | undefined;
    const fallback = () =>
        join(
            hardline,
            (built ??= builtin_statements(node)).map((statement) => statement.doc),
        );
    const result = handler(node, api, fallback);
    if (result === undefined || result === null) return built ?? builtin_statements(node);
    return (Array.isArray(result) ? result : [result]).map((doc) => code(node, doc));
}

function builtin_statements(node: Node): Statement[] {
    switch (node.type) {
        case 'comment':
            if (/^\/\/(go:|\s*\+build|nolint)/.test(node.text)) return [];
            return [{ doc: concat(mark(node.startPosition.row + 1), comment_text(node)), code: false }];
        case 'package_clause':
        case 'import_declaration':
        case 'empty_statement':
            return [];
        case 'function_declaration':
        case 'method_declaration':
            return [code(node, function_doc(node))];
        case 'type_declaration':
            return type_statements(node);
        case 'const_declaration':
            return const_statements(node);
        case 'var_declaration':
            return var_statements(node);
        case 'short_var_declaration':
        case 'assignment_statement':
        case 'inc_statement':
        case 'dec_statement': {
            const doc = simple_doc(node);
            return doc === null ? [] : [code(node, doc)];
        }
        case 'expression_statement': {
            const inner = node.namedChildren[0];
            return inner ? [code(node, expression_statement_doc(inner))] : [];
        }
        case 'send_statement':
            return [code(node, simple_doc(node) ?? raw(node))];
        case 'return_statement':
            return [code(node, return_doc(node))];
        case 'if_statement':
            return if_statements(node);
        case 'for_statement':
            return for_statements(node);
        case 'expression_switch_statement':
            return switch_statements(node);
        case 'type_switch_statement':
            return type_switch_statements(node);
        case 'select_statement':
            return [code(node, select_doc(node))];
        case 'defer_statement':
        case 'go_statement':
            return [code(node, deferred_doc(node))];
        case 'block':
            return body_of(node);
        case 'labeled_statement': {
            const label = field_text(node, 'label');
            const inner = node.namedChildren.find((child) => child.type !== 'label_name');
            return [
                { doc: concat(mark(node.startPosition.row + 1), label, ':'), code: false },
                ...(inner ? statements_of(inner) : []),
            ];
        }
        case 'break_statement':
        case 'continue_statement':
        case 'goto_statement':
        case 'fallthrough_statement':
            return [code(node, node.text)];
        default:
            return [code(node, raw(node))];
    }
}

/** A short statement as a Doc, or null when it says nothing (`_ = x`). Also used in loop headers. */
function simple_doc(node: Node): Doc | null {
    switch (node.type) {
        case 'short_var_declaration':
            return declare_doc(node.childForFieldName('left'), node.childForFieldName('right'));
        case 'assignment_statement':
            return assignment_doc(node);
        case 'inc_statement':
        case 'dec_statement': {
            const target = expression_or_raw(node.namedChildren[0] ?? null).doc;
            const plus = node.type === 'inc_statement';
            if (F.name === 'python') return concat(target, plus ? ' += 1' : ' -= 1');
            return concat(target, plus ? '++' : '--');
        }
        case 'send_statement':
            return concat(
                expression_or_raw(node.childForFieldName('channel')).doc,
                ' <- ',
                expression_or_raw(node.childForFieldName('value')).doc,
            );
        case 'expression_statement': {
            const inner = node.namedChildren[0];
            return inner ? expression_statement_doc(inner) : null;
        }
        default:
            return raw(node);
    }
}

function list_items(list: Node | null): Node[] {
    if (!list) return [];
    if (list.type !== 'expression_list') return [list];
    const children = list.namedChildren;
    for (let i = 0; i < children.length; i++) {
        if ((children[i] as Node).type === 'comment') return children.filter((child) => child.type !== 'comment');
    }
    return children;
}

function is_blank(node: Node | undefined): boolean {
    return node?.type === 'identifier' && node.text === '_';
}

/** Several values side by side: `a, b` in Python, `[a, b]` in the brace flavors. */
function tuple_doc(docs: Doc[]): Doc {
    if (docs.length === 1) return docs[0] as Doc;
    return F.name === 'python' ? join(', ', docs) : F.tuple(docs);
}

function targets_doc(targets: Node[]): Doc {
    return tuple_doc(targets.map((target) => expression(target).doc));
}

function values_doc(values: Node[]): Doc {
    return tuple_doc(values.map((value) => expression(value).doc));
}

function declare_doc(left: Node | null, right: Node | null): Doc | null {
    const targets = list_items(left);
    const values = list_items(right);
    if (targets.every(is_blank)) return values.length > 0 ? values_doc(values) : null;
    // `a, b := x, y` reads better as two declarations where a tuple would need brackets.
    if (F.name !== 'python' && targets.length > 1 && targets.length === values.length) {
        const pairs = targets.map((target, index) => [target, values[index] as Node] as const);
        if (pairs.every(([target, value]) => !mentions(value, target.text))) {
            return join(
                hardline,
                pairs
                    .filter(([target]) => !is_blank(target))
                    .map(([target, value]) =>
                        F.statement(
                            F.declare(
                                expression(target).doc,
                                null,
                                expression(value).doc,
                                scope.reassigned.has(target.text),
                            ),
                        ),
                    ),
            );
        }
    }
    const mutable = targets.some((target) => scope.reassigned.has(target.text));
    return F.declare(targets_doc(targets), null, values_doc(values), mutable);
}

function assignment_doc(node: Node): Doc | null {
    const operator = node.fieldText('operator') || '=';
    const targets = list_items(node.childForFieldName('left'));
    const values = list_items(node.childForFieldName('right'));
    if (operator !== '=') return concat(targets_doc(targets), ` ${operator} `, values_doc(values));
    if (targets.every(is_blank)) {
        const calls = values.filter((value) => value.type === 'call_expression');
        return calls.length > 0 ? values_doc(calls) : null;
    }
    const appended =
        targets.length === 1 && values.length === 1 ? append_doc(targets[0] as Node, values[0] as Node) : null;
    if (appended) return appended;
    return F.assign(targets_doc(targets), values_doc(values));
}

/** `xs = append(xs, x)` reads as adding to the list. */
function appends_to(target: Node, value: Node): boolean {
    if (value.type !== 'call_expression' || field_text(value, 'function') !== 'append') return false;
    const [list, ...rest] = arguments_of(value);
    return list?.text === target.text && rest.length > 0;
}

function append_doc(target: Node, value: Node): Doc | null {
    if (!appends_to(target, value)) return null;
    const rest = arguments_of(value).slice(1);
    const subject = expression(target).doc;
    const spread = rest.length === 1 && rest[0]?.type === 'variadic_argument' ? rest[0].namedChildren[0] : undefined;
    const added = rest.map((arg) => argument_doc(arg));
    if (F.name === 'python') {
        if (spread) return concat(subject, '.extend', argument_list([expression(spread).doc]));
        if (rest.length === 1) return concat(subject, '.append', argument_list(added));
        return concat(subject, '.extend', argument_list([F.list(added)]));
    }
    if (F.name === 'typescript') return concat(subject, '.push', argument_list(added));
    if (rest.length === 1 && !spread) return F.assign(concat(subject, '[]'), added[0] as Doc);
    return concat('array_push', argument_list([subject, ...added]));
}

function expression_statement_doc(node: Node): Doc {
    if (node.type === 'call_expression' && field_text(node, 'function') === 'delete') {
        const [map, key] = arguments_of(node);
        if (map && key) {
            const subject = wrap(expression(map), ATOM);
            const entry = concat(subject, '[', expression(key).doc, ']');
            if (F.name === 'python') return concat('del ', entry);
            if (F.name === 'php') return concat('unset(', entry, ')');
            return concat(subject, '.delete(', expression(key).doc, ')');
        }
    }
    return expression(node).doc;
}

// ---------------------------------------------------------------- Errors

function is_error_name(name: string): boolean {
    if (name === 'err' || name === 'e') return true;
    const len = name.length;
    if (len >= 4) {
        const c0 = name.charCodeAt(0);
        if ((c0 === 69 || c0 === 101) && name.charCodeAt(1) === 114 && name.charCodeAt(2) === 114) {
            const c3 = name.charCodeAt(3);
            if (c3 >= 65 && c3 <= 90) return true;
        }
    }
    return name.endsWith('err') || name.endsWith('Err') || name.endsWith('Error');
}

function is_nil(node: Node | undefined): boolean {
    return node?.type === 'nil';
}

function is_zero_value(node: Node): boolean {
    switch (node.type) {
        case 'nil':
        case 'false':
            return true;
        case 'int_literal':
        case 'float_literal':
            return Number(node.text) === 0;
        case 'interpreted_string_literal':
        case 'raw_string_literal':
            return node.text.length === 2;
        case 'composite_literal':
            return node.childForFieldName('body')?.namedChildren.length === 0;
        case 'unary_expression':
            return field_text(node, 'operator') === '&' && is_zero_value(node.childForFieldName('operand') as Node);
        default:
            return false;
    }
}

/** A value that is an error being produced or passed on, so returning it reads as raising it. */
function is_raisable(node: Node): boolean {
    switch (node.type) {
        case 'identifier':
            return is_error_name(node.text);
        case 'selector_expression':
            return is_error_name(field_text(node, 'field'));
        case 'call_expression': {
            const callee = node.childForFieldName('function');
            const name = callee?.type === 'selector_expression' ? field_text(callee, 'field') : (callee?.text ?? '');
            const owner = callee?.type === 'selector_expression' ? field_text(callee, 'operand') : '';
            if (owner === 'errors' || owner === 'fmt') return name === 'New' || name === 'Errorf' || name === 'Join';
            return /^(New\w*Error|Wrap\w*|\w*Errorf)$/.test(name);
        }
        case 'composite_literal':
            return /Error$|Err$/.test(field_text(node, 'type'));
        case 'unary_expression':
            return is_raisable(node.childForFieldName('operand') as Node);
        case 'parenthesized_expression':
            return node.namedChildren[0] ? is_raisable(node.namedChildren[0]) : false;
        default:
            return false;
    }
}

function returns_error(): boolean | null {
    if (!scope.results) return null;
    return scope.results.at(-1)?.text === 'error';
}

function return_doc(node: Node): Doc {
    const values = list_items(node.namedChildren.find((child) => child.type === 'expression_list') ?? null);
    const last = values.at(-1);
    if (!last) return F.return_value(scope.named.length > 0 ? targets_doc(scope.named) : null);
    const rest = values.slice(0, -1);
    const known = returns_error();
    const error_last =
        known ?? ((rest.length > 0 && (is_nil(last) || is_raisable(last))) || (rest.length === 0 && is_raisable(last)));
    if (!error_last) return F.return_value(values_doc(values));
    // `return f()` where f has the same results passes them all on.
    if (values.length === 1 && (scope.results?.length ?? 1) > 1) return F.return_value(expression(last).doc);
    if (is_nil(last)) return F.return_value(rest.length > 0 ? values_doc(rest) : null);
    if (rest.every(is_zero_value) && is_raisable(last)) return F.raise(expression(last).doc);
    return F.return_value(values_doc(values));
}

function mentions(node: Node, name: string): boolean {
    if (node.type === 'identifier') return node.text === name;
    return node.hasDescendantText('identifier', name);
}

/** `if err != nil { return ..., err }` (or a wrapped `err`, or `panic(err)`): nothing but passing it on. */
function only_propagates(if_node: Node, name: string): boolean {
    if (if_node.type !== 'if_statement' || if_node.childForFieldName('alternative')) return false;
    const test = if_node.childForFieldName('condition');
    if (test?.type !== 'binary_expression' || field_text(test, 'operator') !== '!=') return false;
    const sides = [field_text(test, 'left'), field_text(test, 'right')];
    if (!sides.includes(name) || !sides.includes('nil')) return false;
    const body = nodes_of_block(if_node.childForFieldName('consequence')).filter((child) => child.type !== 'comment');
    const [only] = body;
    if (body.length !== 1 || !only) return false;
    if (only.type === 'expression_statement') {
        const call = only.namedChildren[0];
        if (call?.type !== 'call_expression' || !mentions(call, name)) return false;
        const callee = call.childForFieldName('function');
        if (callee?.type === 'identifier') return callee.text === 'panic';
        // `t.Fatal(err)` and `log.Fatal(err)` stop everything, like an unhandled error would.
        return callee?.type === 'selector_expression' && /^(Fatal|Panic)(f|ln)?$/.test(field_text(callee, 'field'));
    }
    if (only.type !== 'return_statement' || returns_error() === false) return false;
    const values = list_items(only.namedChildren.find((child) => child.type === 'expression_list') ?? null);
    const last = values.at(-1);
    if (!last || !mentions(last, name) || (last.type !== 'identifier' && last.type !== 'call_expression')) return false;
    return values.slice(0, -1).every(is_zero_value);
}

/** The error a short statement produces in its last target, when it has one. */
function produced_error(node: Node): { targets: Node[]; values: Node[]; name: string } | undefined {
    if (node.type !== 'short_var_declaration' && node.type !== 'assignment_statement') return undefined;
    if (node.type === 'assignment_statement' && field_text(node, 'operator') !== '=') return undefined;
    const targets = list_items(node.childForFieldName('left'));
    const values = list_items(node.childForFieldName('right'));
    const last = targets.at(-1);
    if (values.length !== 1 || last?.type !== 'identifier' || !is_error_name(last.text)) return undefined;
    return { targets: targets.slice(0, -1), values, name: last.text };
}

/** `x, err := f()` followed by an `if` that only passes `err` on reads as `x = f()`. */
function propagated(node: Node, next: Node): Statement | undefined {
    const produced = produced_error(node);
    if (!produced || !only_propagates(next, produced.name)) return undefined;
    return code(node, collapsed_doc(node, produced));
}

function collapsed_doc(node: Node, produced: { targets: Node[]; values: Node[] }): Doc {
    const value = values_doc(produced.values);
    if (produced.targets.every(is_blank)) return value;
    const targets = targets_doc(produced.targets);
    if (node.type === 'assignment_statement') return F.assign(targets, value);
    const mutable = produced.targets.some((target) => scope.reassigned.has(target.text));
    return F.declare(targets, null, value, mutable);
}

// ---------------------------------------------------------------- Control flow

function if_statements(node: Node): Statement[] {
    const initializer = node.childForFieldName('initializer');
    if (initializer) {
        const produced = produced_error(initializer);
        if (produced && only_propagates(node, produced.name)) return [code(node, collapsed_doc(initializer, produced))];
    }
    const before = initializer ? statements_of(initializer) : [];
    const branches: Branch[] = [];
    let current: Node | undefined = node;
    while (current) {
        const test = flat(expression_or_raw(current.childForFieldName('condition')).doc);
        const at = current === node ? 0 : current.startPosition.row + 1;
        branches.push({ condition: test, body: docs_of(body_of(current.childForFieldName('consequence'))), at });
        const alternative: Node | null = current.childForFieldName('alternative');
        current = undefined;
        if (!alternative) break;
        if (alternative.type === 'if_statement' && !alternative.childForFieldName('initializer')) {
            current = alternative;
            continue;
        }
        const body = alternative.type === 'if_statement' ? statements_of(alternative) : body_of(alternative);
        branches.push({ condition: null, body: docs_of(body), at: alternative.startPosition.row + 1 });
    }
    return [...before, code(node, F.if_chain(branches))];
}

function for_statements(node: Node): Statement[] {
    const body = node.childForFieldName('body');
    const clause = node.namedChildren.find((child) => child.id !== body?.id && child.type !== 'comment');
    const lines = () => docs_of(body_of(body));
    if (!clause) return [code(node, F.forever(lines()))];
    if (clause.type === 'range_clause') return [code(node, range_doc(clause, lines()))];
    if (clause.type !== 'for_clause') return [code(node, F.while_loop(flat(expression(clause).doc), lines()))];
    const initializer = clause.childForFieldName('initializer');
    const test = clause.childForFieldName('condition');
    const update = clause.childForFieldName('update');
    const counted = counting_loop(initializer, test, update);
    if (counted) return [code(node, F.for_range(counted.binding, counted.start, counted.end, lines()))];
    if (!initializer && !update) {
        return [code(node, test ? F.while_loop(flat(expression(test).doc), lines()) : F.forever(lines()))];
    }
    const parts = [initializer, test, update].map((part) =>
        part ? flat((part === test ? expression(part).doc : simple_doc(part)) ?? '') : '',
    );
    if (F.name === 'python' && test && !body?.hasDescendantOfType('continue_statement')) {
        const step = update ? [concat(mark(update.startRow + 1), parts[2] as Doc)] : [];
        const loop = F.while_loop(parts[1] as Doc, [...lines(), ...step]);
        return [...(initializer ? statements_of(initializer) : []), code(node, loop)];
    }
    const header = F.name === 'python' ? concat('for ', join('; ', parts)) : concat('for (', join('; ', parts), ')');
    return [code(node, F.block(header, lines()))];
}

function counting_loop(
    initializer: Node | null,
    test: Node | null,
    update: Node | null,
): { binding: Doc; start: Doc; end: Doc } | undefined {
    if (initializer?.type !== 'short_var_declaration' || test?.type !== 'binary_expression') return undefined;
    const [name, ...more] = list_items(initializer.childForFieldName('left'));
    const [start] = list_items(initializer.childForFieldName('right'));
    if (!name || more.length > 0 || !start) return undefined;
    const operator = field_text(test, 'operator');
    const bound = test.childForFieldName('right');
    if (field_text(test, 'left') !== name.text || !bound || (operator !== '<' && operator !== '<=')) return undefined;
    const steps_by_one =
        (update?.type === 'inc_statement' && update.text.replace(/\s/g, '') === `${name.text}++`) ||
        update?.text.replace(/\s/g, '') === `${name.text}+=1`;
    if (!steps_by_one) return undefined;
    const end = operator === '<=' ? concat(wrap(expression(bound), ADD + 1), ' + 1') : expression(bound).doc;
    return { binding: F.variable(name.text), start: expression(start).doc, end };
}

function range_doc(clause: Node, body: Doc[]): Doc {
    const [key, value] = list_items(clause.childForFieldName('left'));
    const source = clause.childForFieldName('right');
    const iterable = expression_or_raw(source);
    const counts =
        source?.type === 'int_literal' ||
        (source?.type === 'call_expression' && field_text(source, 'function') === 'len');
    if (!key) {
        if (counts) return F.for_range('_', '0', iterable.doc, body);
        return F.for_each('_', iterable.doc, body);
    }
    const key_doc = expression(key).doc;
    if (!value || is_blank(value)) {
        if (counts) return F.for_range(key_doc, '0', iterable.doc, body);
        if (INDEX_NAME.test(key.text)) return F.for_range(key_doc, '0', concat('len(', iterable.doc, ')'), body);
        return F.for_each(key_doc, keys_doc(iterable), body);
    }
    const value_doc = expression(value).doc;
    if (is_blank(key)) return F.for_each(value_doc, iterable.doc, body);
    const indexed = INDEX_NAME.test(key.text);
    if (F.name === 'php') return F.for_each(concat(key_doc, ' => ', value_doc), iterable.doc, body);
    if (F.name === 'python') {
        const pairs = indexed ? concat('enumerate(', iterable.doc, ')') : concat(wrap(iterable, ATOM), '.items()');
        return F.for_each(join(', ', [key_doc, value_doc]), pairs, body);
    }
    const pairs = indexed ? concat(wrap(iterable, ATOM), '.entries()') : iterable.doc;
    return F.for_each(F.tuple([key_doc, value_doc]), pairs, body);
}

function keys_doc(iterable: Expr): Doc {
    if (F.name === 'python') return iterable.doc;
    if (F.name === 'php') return concat('array_keys(', iterable.doc, ')');
    return concat(wrap(iterable, ATOM), '.keys()');
}

function case_values(arm: Node): Node[] {
    return list_items(arm.childForFieldName('value'));
}

function switch_statements(node: Node): Statement[] {
    const initializer = node.childForFieldName('initializer');
    const before = initializer ? statements_of(initializer) : [];
    const subject = node.childForFieldName('value');
    const cases = node.namedChildren.filter(
        (child) => child.type === 'expression_case' || child.type === 'default_case',
    );
    const merged = merged_values(cases);
    if (!subject) {
        const kept = ordered_cases(cases).filter((arm) => merged.has(arm.id));
        const branches = kept.map((arm, index): Branch => ({
            condition:
                arm.type === 'default_case'
                    ? null
                    : flat(any_of((merged.get(arm.id) ?? []).map((value) => expression(value)))),
            body: docs_of(body_of(arm)),
            at: index === 0 ? 0 : arm.startPosition.row + 1,
        }));
        if (branches.length === 0) return before;
        if (branches[0]?.condition === null) return [...before, ...body_of(kept[0] as Node)];
        return [...before, code(node, F.if_chain(branches))];
    }
    const arms: (Arm | { line: Doc })[] = [];
    for (const child of node.namedChildren) {
        if (child.type === 'comment') arms.push({ line: comment_text(child) });
        const values = merged.get(child.id);
        if (!values) continue;
        arms.push({
            pattern: child.type === 'default_case' ? null : case_pattern(values.map((value) => expression(value).doc)),
            guard: null,
            body: docs_of(body_of(child)),
            at: child.startPosition.row + 1,
        });
    }
    return [...before, code(node, F.match(expression(subject).doc, arms))];
}

/** Each case's values; a case that only falls through hands its values to the next one. */
function merged_values(cases: Node[]): Map<number, Node[]> {
    const merged = new Map<number, Node[]>();
    let pending: Node[] = [];
    for (const arm of cases) {
        const values = [...pending, ...case_values(arm)];
        const body = nodes_of_block(arm).filter((child) => child.type !== 'comment');
        if (body.length === 1 && body[0]?.type === 'fallthrough_statement' && arm.type !== 'default_case') {
            pending = values;
            continue;
        }
        pending = [];
        merged.set(arm.id, values);
    }
    return merged;
}

/** The default case may sit anywhere in Go; as an `else` it has to come last. */
function ordered_cases(cases: Node[]): Node[] {
    return [
        ...cases.filter((arm) => arm.type !== 'default_case'),
        ...cases.filter((arm) => arm.type === 'default_case'),
    ];
}

function case_pattern(values: Doc[]): Doc {
    if (F.name === 'python') return join(' | ', values);
    return join(concat(':', hardline, 'case '), values);
}

function any_of(all_tests: Expr[]): Doc {
    const tests = all_tests.filter(
        (test, index) => all_tests.findIndex((other) => flat_text(other.doc) === flat_text(test.doc)) === index,
    );
    if (tests.length === 1) return (tests[0] as Expr).doc;
    return join(
        ` ${F.or} `,
        tests.map((test) => wrap(test, OR + 1)),
    );
}

function instance_test(subject: Doc, type: Node): Expr {
    if (type.text === 'nil') return F.is_none(subject);
    if (F.name === 'python') return atom(concat('isinstance(', subject, ', ', type_doc(type), ')'));
    return { doc: concat(subject, ' instanceof ', type_doc(type)), precedence: COMPARE };
}

function type_switch_statements(node: Node): Statement[] {
    const initializer = node.childForFieldName('initializer');
    const before = initializer ? statements_of(initializer) : [];
    const alias = list_items(node.childForFieldName('alias'))[0];
    const value = node.childForFieldName('value');
    let subject = expression_or_raw(value).doc;
    if (alias && !is_blank(alias)) {
        before.push(code(alias, F.declare(expression(alias).doc, null, subject)));
        subject = expression(alias).doc;
    }
    const cases = node.namedChildren.filter((child) => child.type === 'type_case' || child.type === 'default_case');
    const branches = ordered_cases(cases).map((arm, index): Branch => ({
        condition:
            arm.type === 'default_case'
                ? null
                : flat(
                      any_of(
                          arm
                              .childrenForFieldName('type')
                              .filter((type) => type.isNamed)
                              .map((type) => instance_test(subject, type)),
                      ),
                  ),
        body: docs_of(body_of(arm)),
        at: index === 0 ? 0 : arm.startPosition.row + 1,
    }));
    if (branches.length === 0) return before;
    if (branches[0]?.condition === null) return [...before, ...body_of(cases[0] as Node)];
    return [...before, code(node, F.if_chain(branches))];
}

function select_doc(node: Node): Doc {
    const arms: Doc[] = [];
    for (const child of node.namedChildren) {
        if (child.type === 'comment') arms.push(comment_text(child));
        if (child.type === 'default_case')
            arms.push(concat(mark(child.startPosition.row + 1), F.block('default', docs_of(body_of(child)))));
        if (child.type !== 'communication_case') continue;
        const communication = child.childForFieldName('communication');
        const header = concat('case ', communication ? communication_doc(communication) : '');
        arms.push(concat(mark(child.startPosition.row + 1), F.block(header, docs_of(body_of(child)))));
    }
    return F.block('select', arms);
}

function communication_doc(node: Node): Doc {
    if (node.type !== 'receive_statement') return simple_doc(node) ?? raw(node);
    const received = expression_or_raw(node.childForFieldName('right')).doc;
    const targets = list_items(node.childForFieldName('left'));
    if (targets.length === 0) return received;
    return concat(targets_doc(targets), ' = ', received);
}

function deferred_doc(node: Node): Doc {
    const keyword = node.type === 'defer_statement' ? 'defer' : 'go';
    const call = node.namedChildren.find((child) => child.type !== 'comment');
    const literal = call?.type === 'call_expression' ? call.childForFieldName('function') : null;
    if (literal?.type === 'func_literal' && arguments_of(call as Node).length === 0) {
        return F.block(keyword, docs_of(within_function(literal, () => body_of(literal.childForFieldName('body')))));
    }
    const doc = call ? expression(call).doc : '';
    return keyword === 'defer' ? F.defer(doc) : concat('go ', doc);
}

// ---------------------------------------------------------------- Declarations

const SCOPE_NODE_TYPES = [
    'short_var_declaration',
    'range_clause',
    'receive_statement',
    'var_spec',
    'assignment_statement',
    'inc_statement',
    'dec_statement',
];

function within_function<T>(node: Node, render: () => T): T {
    const saved = scope;
    const receiver =
        node.type === 'method_declaration' ? node.childForFieldName('receiver')?.namedChildren[0] : undefined;
    const receiver_text = receiver?.childForFieldName('name')?.text ?? null;
    const result_node = node.childForFieldName('result');
    const { locals, reassigned } = analyze_scope(node, saved.locals);
    scope = {
        results: result_types(result_node),
        receiver: node.type === 'func_literal' ? saved.receiver : receiver_text,
        locals,
        reassigned,
        named: named_results(result_node),
    };
    try {
        return render();
    } finally {
        scope = saved;
    }
}

function analyze_scope(node: Node, outer: Set<string>): { locals: Set<string>; reassigned: Set<string> } {
    const locals = new Set(outer);
    const reassigned = new Set<string>();
    const declared = new Set<string>();
    for (const parameter of node.childForFieldName('parameters')?.namedChildren ?? []) {
        for (const name of parameter.childrenForFieldName('name')) locals.add(name.text);
    }
    const matched = node.descendantsOfType(SCOPE_NODE_TYPES);
    for (let i = 0; i < matched.length; i++) {
        const item = matched[i] as Node;
        const type = item.type;
        if (type === 'short_var_declaration') {
            const targets = list_items(item.childForFieldName('left'));
            for (const target of targets) locals.add(target.text);
            const [value, ...more] = list_items(item.childForFieldName('right'));
            const appends = targets.length === 1 && value && more.length === 0 && appends_to(targets[0] as Node, value);
            if (!appends) {
                for (const target of targets) {
                    if (declared.has(target.text)) reassigned.add(target.text);
                    declared.add(target.text);
                }
            }
        } else if (type === 'range_clause' || type === 'receive_statement') {
            for (const name of list_items(item.childForFieldName('left'))) locals.add(name.text);
        } else if (type === 'var_spec') {
            for (const name of item.childrenForFieldName('name')) locals.add(name.text);
        } else if (type === 'inc_statement' || type === 'dec_statement') {
            reassigned.add(item.namedChildren[0]?.text ?? '');
        } else if (type === 'assignment_statement') {
            const targets = list_items(item.childForFieldName('left'));
            const [value, ...more] = list_items(item.childForFieldName('right'));
            const appends = targets.length === 1 && value && more.length === 0 && appends_to(targets[0] as Node, value);
            if (!appends) {
                for (const target of targets) {
                    reassigned.add(target.text);
                    declared.add(target.text);
                }
            }
        }
    }
    return { locals, reassigned };
}

function exported(name: string): boolean {
    if (name.length === 0) return false;
    const first = name.charCodeAt(0);
    return first >= 65 && first <= 90;
}

function function_doc(node: Node): Doc {
    const is_method = node.type === 'method_declaration';
    const name = field_text(node, 'name');
    const params = parameters_doc(node.childForFieldName('parameters'));
    const shape = {
        keyword: 'func',
        name,
        params: is_method && F.self_param ? [F.self_param, ...params] : params,
        returns: returns_doc(result_types(node.childForFieldName('result'))),
        is_method,
        visibility: is_method && F.name === 'php' ? (exported(name) ? 'export' : 'private') : '',
        generics: generics_doc(node.childForFieldName('type_parameters')),
    };
    const body = node.childForFieldName('body');
    if (!body) return F.function(shape, null);
    const statements = within_function(node, () => {
        const nodes = nodes_of_block(body);
        const last = nodes.findLast((child) => child.type !== 'comment');
        const kept = last && returns_nothing(last) ? nodes.filter((child) => child.id !== last.id) : nodes;
        const declared = scope.named.map((name) => {
            const type = name.parent?.childForFieldName('type') ?? null;
            const generic = generic_names(node).has(type?.text ?? '');
            const zero = generic ? null : zero_doc(type);
            const shown_type =
                type && settings.options.parameter_types && (zero === null || zero === F.none) ? type_doc(type) : null;
            return code(name, F.declare(expression(name).doc, shown_type, zero, true));
        });
        return [
            ...declared,
            ...block_statements(
                kept.map((child) => ({ node: child })),
                false,
            ),
        ];
    });
    return F.function(shape, docs_of(statements));
}

function named_results(result: Node | null): Node[] {
    if (result?.type !== 'parameter_list') return [];
    return result.namedChildren.flatMap((parameter) =>
        parameter.childForFieldName('type')?.text === 'error'
            ? []
            : parameter.childrenForFieldName('name').filter((name) => !is_blank(name)),
    );
}

function generic_names(node: Node): Set<string> {
    const names = (node.childForFieldName('type_parameters')?.namedChildren ?? []).flatMap((declaration) =>
        declaration.childrenForFieldName('name').map((name) => name.text),
    );
    return new Set(names);
}

/** A final `return` (or `return nil` from a function that only returns an error) says nothing. */
function returns_nothing(node: Node): boolean {
    if (node.type !== 'return_statement') return false;
    const values = list_items(node.namedChildren.find((child) => child.type === 'expression_list') ?? null);
    if (values.length === 0) return (scope.results?.length ?? 0) === 0;
    return values.length === 1 && is_nil(values[0]) && scope.results?.length === 1 && returns_error() === true;
}

function generics_doc(list: Node | null): Doc[] {
    return (list?.namedChildren ?? []).flatMap((declaration) => {
        if (declaration.type !== 'type_parameter_declaration') return [];
        const constraint = declaration.childForFieldName('type');
        const bound = constraint && constraint.text !== 'any' ? type_doc(constraint) : null;
        return declaration.childrenForFieldName('name').map((name) => {
            if (!bound) return name.text;
            return concat(name.text, F.name === 'python' ? ': ' : ' extends ', bound);
        });
    });
}

function parameters_doc(list: Node | null): Doc[] {
    return (list?.namedChildren ?? []).flatMap((parameter) => {
        if (parameter.type !== 'parameter_declaration' && parameter.type !== 'variadic_parameter_declaration')
            return [];
        const type_node = parameter.childForFieldName('type');
        const type = settings.options.parameter_types && type_node ? type_doc(type_node) : null;
        const rest = parameter.type === 'variadic_parameter_declaration';
        const names = parameter.childrenForFieldName('name');
        if (names.length === 0)
            return [F.param({ name: type ?? (type_node ? type_doc(type_node) : '_'), type: null, rest })];
        return names.map((name) => F.param({ name: F.variable(name.text), type, rest }));
    });
}

function type_statements(node: Node): Statement[] {
    return node.namedChildren.flatMap((spec): Statement[] => {
        if (spec.type === 'comment')
            return [{ doc: concat(mark(spec.startPosition.row + 1), comment_text(spec)), code: false }];
        if (spec.type !== 'type_spec' && spec.type !== 'type_alias') return [];
        const type = spec.childForFieldName('type');
        if (enum_types.has(field_text(spec, 'name')) && type?.type === 'type_identifier') return [];
        return [code(spec, type_spec_doc(spec))];
    });
}

function type_spec_doc(spec: Node): Doc {
    const plain_name = field_text(spec, 'name');
    const generics = generics_doc(spec.childForFieldName('type_parameters'));
    const name = generics.length > 0 ? F.types.generic(plain_name, generics) : plain_name;
    const type = spec.childForFieldName('type');
    if (spec.type === 'type_spec' && type?.type === 'struct_type' && !is_empty_struct(type)) {
        const { fields, embedded } = struct_statements(type);
        return F.class(name, docs_of(fields), { extends: embedded, keyword: 'struct' });
    }
    if (spec.type === 'type_spec' && type?.type === 'interface_type' && type.namedChildren.length > 0) {
        return interface_doc(name, type);
    }
    return F.type_alias(name, type_doc(type));
}

function struct_statements(type: Node): { fields: Statement[]; embedded: Doc[] } {
    const list = type.namedChildren.find((child) => child.type === 'field_declaration_list');
    const fields: Statement[] = [];
    const embedded: Doc[] = [];
    let previous: Node | undefined;
    for (const field of list?.namedChildren ?? []) {
        const last = fields.at(-1);
        if (field.type === 'comment' && previous && last && field.startPosition.row === end_row(previous)) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(field)));
        } else if (field.type === 'comment') {
            fields.push({ doc: concat(mark(field.startPosition.row + 1), comment_text(field)), code: false });
        } else if (field.type === 'field_declaration') {
            const field_type = field.childForFieldName('type');
            const names = field.childrenForFieldName('name');
            if (names.length === 0) embedded.push(type_doc(field_type));
            for (const name of names) fields.push(code(field, F.field(name.text, type_doc(field_type))));
        }
        previous = field;
    }
    return { fields, embedded };
}

function interface_doc(name: Doc, type: Node): Doc {
    const lines: Statement[] = [];
    for (const element of type.namedChildren) {
        if (element.type === 'comment') {
            const last = lines.at(-1);
            const above = element.previousNamedSibling;
            if (last && above && element.startPosition.row === end_row(above))
                last.doc = concat(last.doc, suffix('  ' + comment_text(element)));
            else lines.push({ doc: concat(mark(element.startPosition.row + 1), comment_text(element)), code: false });
        } else if (element.type === 'method_elem') {
            const params = parameters_doc(element.childForFieldName('parameters'));
            const shape = {
                keyword: 'func',
                name: field_text(element, 'name'),
                params: F.self_param ? [F.self_param, ...params] : params,
                returns: returns_doc(result_types(element.childForFieldName('result'))),
                is_method: true,
                visibility: F.name === 'php' ? 'export' : '',
            };
            lines.push(code(element, F.function(shape, null)));
        } else {
            lines.push(code(element, type_doc(element)));
        }
    }
    return F.interface(name, docs_of(lines), undefined, 'interface');
}

function specs_of(node: Node): Node[] {
    return node.namedChildren.flatMap((child) => (child.type === 'var_spec_list' ? child.namedChildren : [child]));
}

function spec_pairs(spec: Node): { name: Node; value: Node | undefined }[] {
    const values = list_items(spec.childForFieldName('value'));
    return spec.childrenForFieldName('name').map((name, index) => ({ name, value: values[index] }));
}

function is_top_level(node: Node): boolean {
    return node.parent?.type === 'source_file';
}

function const_statements(node: Node): Statement[] {
    const specs = specs_of(node);
    const enumeration = enumeration_doc(specs);
    if (enumeration) return [code(node, enumeration)];
    let repeated: Node | undefined;
    return specs.flatMap((spec): Statement[] => {
        if (spec.type === 'comment') return [spec_comment(spec)];
        if (spec.type !== 'const_spec') return [];
        const type = spec.childForFieldName('type');
        if (spec.childForFieldName('value')) repeated = spec.childForFieldName('value') ?? undefined;
        const repeats = list_items(repeated ?? null);
        return spec_pairs(spec).flatMap(({ name, value }, index) => {
            if (is_blank(name)) return [];
            const shown = value ?? repeats[index];
            const shown_type = type && !is_literal(shown) ? type_doc(type) : null;
            return [code(spec, F.constant(name.text, shown_type, shown ? expression(shown).doc : null))];
        });
    });
}

function spec_comment(comment: Node): Statement {
    return { doc: concat(mark(comment.startPosition.row + 1), comment_text(comment)), code: false };
}

function is_literal(node: Node | undefined): boolean {
    return !!node && /literal$|^(true|false|nil|iota)$/.test(node.type);
}

/** `const ( A Kind = iota; B; C )` reads as an enumeration of `Kind`. */
function enumeration_doc(specs: Node[]): Doc | undefined {
    const type = enumeration_type(specs);
    const first = specs.find((spec) => spec.type === 'const_spec');
    const value = list_items(first?.childForFieldName('value') ?? null)[0];
    if (!type || !first || !value) return undefined;
    const variants: Statement[] = [];
    let previous: Node | undefined;
    for (const spec of specs) {
        const last = variants.at(-1);
        if (spec.type === 'comment' && previous && last && spec.startPosition.row === end_row(previous)) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(spec)));
        } else if (spec.type === 'comment') {
            variants.push(spec_comment(spec));
        } else {
            const name = spec.childForFieldName('name');
            const shown = spec.id === first.id && value.text !== 'iota' ? expression(value).doc : null;
            if (name && !is_blank(name)) {
                variants.push({
                    doc: concat(mark(spec.startPosition.row + 1), F.variant(name.text, null, shown)),
                    code: true,
                });
            }
        }
        previous = spec;
    }
    return F.enumeration(type, docs_of(variants));
}

/** The type a `const ( A Kind = iota; B; C )` block enumerates, if it is one. */
function enumeration_type(specs: Node[]): string | undefined {
    const [first, ...rest] = specs.filter((spec) => spec.type === 'const_spec');
    const type = first?.childForFieldName('type');
    const value = first?.childForFieldName('value');
    if (!type || type.type !== 'type_identifier' || !value || !value.hasDescendantOfType('iota')) return undefined;
    if (rest.some((spec) => spec.childForFieldName('value'))) return undefined;
    return type.text;
}

function var_statements(node: Node): Statement[] {
    const top = is_top_level(node);
    return specs_of(node).flatMap((spec): Statement[] => {
        if (spec.type === 'comment') return [spec_comment(spec)];
        if (spec.type !== 'var_spec') return [];
        const type = spec.childForFieldName('type');
        const pairs = spec_pairs(spec).filter(({ name }) => !is_blank(name));
        const values = list_items(spec.childForFieldName('value'));
        if (!top && pairs.length > 1 && values.length === 1) {
            return [
                code(
                    spec,
                    F.declare(
                        targets_doc(pairs.map(({ name }) => name)),
                        null,
                        expression(values[0] as Node).doc,
                        true,
                    ),
                ),
            ];
        }
        return pairs.map(({ name, value }) => {
            const shown_type = type && !(value && is_literal(value)) ? type_doc(type) : null;
            const shown_value = value ? expression(value).doc : null;
            if (top) return code(spec, F.constant(name.text, shown_type, shown_value));
            const zero = shown_value === null ? zero_doc(type) : null;
            const constructed = zero !== null && typeof zero !== 'string' && flat_text(zero).endsWith(')');
            return code(
                spec,
                F.declare(
                    expression(name).doc,
                    constructed ? null : shown_type,
                    shown_value ?? zero,
                    scope.reassigned.has(name.text),
                ),
            );
        });
    });
}

/** What `var x T` starts as. */
function zero_doc(type: Node | null): Doc | null {
    if (!type) return null;
    if (type.type === 'type_identifier') {
        if (is_integer_type(type.text) || type.text.startsWith('float')) return '0';
        if (type.text === 'string') return '""';
        if (type.text === 'bool') return F.bool(false);
        if (is_builtin_type(type.text)) return F.none;
        return F.instantiate(type_doc(type), []);
    }
    if (type.type === 'qualified_type' || type.type === 'generic_type') return F.instantiate(type_doc(type), []);
    if (type.type === 'slice_type') return F.list([]);
    if (type.type === 'map_type' || type.type === 'pointer_type') return F.none;
    return null;
}

// ---------------------------------------------------------------- Expressions

function expression_or_raw(node: Node | null): Expr {
    return node ? expression(node) : atom('');
}

function expression(node: Node): Expr {
    const handler = expr_handlers?.[node.type];
    if (!handler) return builtin_expression(node);
    let built: Expr | undefined;
    const result = handler(node, api, () => (built ??= builtin_expression(node)).doc);
    if (result === undefined || result === null) return built ?? builtin_expression(node);
    const doc = Array.isArray(result) ? join(hardline, result) : result;
    return { doc, precedence: built?.precedence ?? ATOM };
}

function name_doc(name: string): Doc {
    if (scope.receiver && name === scope.receiver) return F.self;
    if (name === '_' || globals.has(name) || (exported(name) && !scope.locals.has(name))) return name;
    return F.variable(name);
}

function builtin_expression(node: Node): Expr {
    switch (node.type) {
        case 'identifier':
            return atom(name_doc(node.text));
        case 'field_identifier':
        case 'package_identifier':
        case 'int_literal':
        case 'float_literal':
        case 'imaginary_literal':
        case 'rune_literal':
        case 'interpreted_string_literal':
        case 'iota':
            return atom(node.text);
        case 'raw_string_literal':
            return atom(raw(node));
        case 'true':
        case 'false':
            return atom(F.bool(node.type === 'true'));
        case 'nil':
            return atom(F.none);
        case 'type_identifier':
        case 'qualified_type':
        case 'generic_type':
        case 'slice_type':
        case 'map_type':
        case 'array_type':
        case 'pointer_type':
        case 'channel_type':
        case 'function_type':
        case 'interface_type':
        case 'struct_type':
            return atom(type_doc(node));
        case 'parenthesized_expression': {
            const inner = node.namedChildren.find((child) => child.type !== 'comment');
            if (!inner) return atom('()');
            const value = expression(inner);
            return value.precedence === ATOM ? value : atom(concat('(', value.doc, ')'));
        }
        case 'unary_expression':
            return unary_expression(node);
        case 'binary_expression':
            return binary_expression(node);
        case 'selector_expression':
            return selector_expression(node, false);
        case 'call_expression':
            return call_expression(node);
        case 'index_expression': {
            const operand = node.childForFieldName('operand');
            if (!operand) return atom(raw(node));
            return atom(
                concat(
                    wrap(expression(operand), ATOM),
                    '[',
                    expression_or_raw(node.childForFieldName('index')).doc,
                    ']',
                ),
            );
        }
        case 'slice_expression': {
            const operand = node.childForFieldName('operand');
            if (!operand) return atom(raw(node));
            const start = node.childForFieldName('start');
            const end = node.childForFieldName('end');
            return atom(
                F.slice(
                    wrap(expression(operand), ATOM),
                    start ? expression(start).doc : null,
                    end ? expression(end).doc : null,
                ),
            );
        }
        case 'type_assertion_expression':
            return type_assertion(node);
        case 'type_conversion_expression':
            return conversion(node.childForFieldName('type'), node.childForFieldName('operand'));
        case 'composite_literal':
            return atom(literal_doc(node.childForFieldName('type'), node.childForFieldName('body')));
        case 'func_literal':
            return func_literal(node);
        case 'type_instantiation_expression':
            return atom(node.text);
        default:
            return atom(raw(node));
    }
}

function unary_expression(node: Node): Expr {
    const operator = field_text(node, 'operator');
    const operand = expression_or_raw(node.childForFieldName('operand'));
    if (operator === '!') return F.not(operand);
    if (operator === '&' || operator === '*') return operand;
    return { doc: concat(operator, wrap(operand, UNARY)), precedence: UNARY };
}

function binary_expression(node: Node): Expr {
    const source_operator = field_text(node, 'operator');
    const left_node = node.childForFieldName('left');
    const right_node = node.childForFieldName('right');
    if ((source_operator === '==' || source_operator === '!=') && left_node && right_node) {
        const subject = is_nil(right_node) ? left_node : is_nil(left_node) ? right_node : undefined;
        if (subject) {
            const doc = wrap(expression(subject), COMPARE + 1);
            return source_operator === '==' ? F.is_none(doc) : F.is_not_none(doc);
        }
    }
    const [written, precedence] = BINARY[source_operator] ?? [source_operator, COMPARE];
    const operator = typeof written === 'function' ? written() : written;
    if (precedence === OR || precedence === AND) {
        const operands = flatten_operands(node, source_operator).map((operand) =>
            wrap(expression(operand), precedence + 1),
        );
        const [first = '', ...rest] = operands;
        return {
            doc: group(first, indent(...rest.map((operand) => concat(line, operator, ' ', operand)))),
            precedence,
        };
    }
    const shown =
        operator === '+' && F.name === 'php' && (is_string(left_node) || is_string(right_node))
            ? F.concat_operator
            : operator;
    const left_minimum = precedence === COMPARE ? COMPARE + 1 : precedence;
    const left = wrap(expression_or_raw(left_node), left_minimum);
    const right = wrap(expression_or_raw(right_node), precedence + 1);
    return { doc: concat(left, ` ${shown} `, right), precedence };
}

function is_string(node: Node | null): boolean {
    if (!node) return false;
    if (node.type === 'interpreted_string_literal' || node.type === 'raw_string_literal') return true;
    return (
        node.type === 'binary_expression' &&
        field_text(node, 'operator') === '+' &&
        (is_string(node.childForFieldName('left')) || is_string(node.childForFieldName('right')))
    );
}

function flatten_operands(node: Node, operator: string): Node[] {
    if (node.type !== 'binary_expression' || field_text(node, 'operator') !== operator) return [node];
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    return [...(left ? flatten_operands(left, operator) : []), ...(right ? [right] : [])];
}

/** The package a selector reads from (`fmt` in `fmt.Println`), unless a local shadows it. */
function package_of(node: Node): string | undefined {
    const operand = node.childForFieldName('operand');
    if (operand?.type !== 'identifier' || !packages.has(operand.text) || scope.locals.has(operand.text))
        return undefined;
    return operand.text;
}

function selector_expression(node: Node, called: boolean): Expr {
    const field = field_text(node, 'field');
    const package_name = package_of(node);
    if (package_name) return atom(qualified_doc(package_name, field, called ? 'function' : 'type'));
    const operand = node.childForFieldName('operand');
    if (!operand) return atom(raw(node));
    return atom(concat(wrap(expression(operand), ATOM), F.member, field));
}

function type_assertion(node: Node): Expr {
    const value = expression_or_raw(node.childForFieldName('operand'));
    const type = type_doc(node.childForFieldName('type'));
    if (F.name === 'python') return atom(concat('cast(', type, ', ', value.doc, ')'));
    if (F.name === 'typescript') return atom(concat('(', wrap(value, UNARY), ' as ', type, ')'));
    return value;
}

/** Conversions that only change an integer's width, or bytes to text, are noise. */
function conversion(type: Node | null, operand: Node | null): Expr {
    const value = expression_or_raw(operand);
    const text = type?.text ?? '';
    if (is_integer_type(text) || text === '[]byte') return value;
    const scalar = scalar_conversion(text, value);
    if (scalar) return scalar;
    return atom(concat(type ? type_doc(type) : '', argument_list([value.doc])));
}

function scalar_conversion(type: string, value: Expr): Expr | undefined {
    const kind = type === 'float64' || type === 'float32' ? 'float' : type === 'string' ? 'string' : undefined;
    if (!kind) return undefined;
    if (F.name === 'php') return { doc: concat(`(${kind}) `, wrap(value, UNARY)), precedence: UNARY };
    if (F.name === 'python') return atom(concat(kind === 'float' ? 'float' : 'str', argument_list([value.doc])));
    return kind === 'float' ? value : atom(concat('String', argument_list([value.doc])));
}

function arguments_of(node: Node): Node[] {
    const list = node.childForFieldName('arguments');
    if (!list) return [];
    const children = list.namedChildren;
    for (let i = 0; i < children.length; i++) {
        if ((children[i] as Node).type === 'comment') return children.filter((arg) => arg.type !== 'comment');
    }
    return children;
}

function argument_doc(arg: Node): Doc {
    if (arg.type === 'variadic_argument') return F.spread(expression_or_raw(arg.namedChildren[0] ?? null).doc);
    return expression(arg).doc;
}

function call_expression(node: Node): Expr {
    const callee = node.childForFieldName('function');
    const args = arguments_of(node);
    if (!callee) return atom(raw(node));
    if (callee.type === 'identifier') {
        const builtin = builtin_call(callee.text, args);
        if (builtin) return builtin;
        const local = scope.locals.has(callee.text) || callee.text === scope.receiver;
        const name = local ? name_doc(callee.text) : type_ref(callee.text, callee.text, 'function');
        return atom(concat(name, argument_list(args.map(argument_doc))));
    }
    if (callee.type === 'selector_expression') {
        const package_name = package_of(callee);
        const field = field_text(callee, 'field');
        if (package_name === 'fmt') {
            const printed = fmt_call(field, args);
            if (printed) return printed;
        }
        const docs = format_arguments(field, args);
        return atom(concat(selector_expression(callee, true).doc, argument_list(docs)));
    }
    if (callee.type === 'parenthesized_expression' && is_type_like(callee.namedChildren[0])) {
        return conversion(callee.namedChildren[0] ?? null, args[0] ?? null);
    }
    return atom(concat(wrap(expression(callee), ATOM), argument_list(args.map(argument_doc))));
}

function is_type_like(node: Node | undefined): boolean {
    return !!node && node.type.endsWith('_type');
}

function builtin_call(name: string, args: Node[]): Expr | undefined {
    if (scope.locals.has(name)) return undefined;
    const [first, second] = args;
    if (name === 'panic' && first) return { doc: F.raise(expression(first).doc), precedence: LAMBDA };
    if (name === 'new' && first) return atom(zero_doc(first) ?? F.instantiate(type_doc(first), []));
    if (is_integer_type(name) && args.length === 1 && first) return expression(first);
    if (args.length === 1 && first) {
        const scalar = scalar_conversion(name, expression(first));
        if (scalar) return scalar;
    }
    if (name === 'make' && first) {
        if (first.type === 'map_type') return atom(F.dict([]));
        if (first.type === 'slice_type' && (!second || second.text === '0')) return atom(F.list([]));
        return atom(concat('make', argument_list([type_doc(first), ...args.slice(1).map(argument_doc)])));
    }
    return undefined;
}

function fmt_call(name: string, args: Node[]): Expr | undefined {
    const [first] = args;
    if (name === 'Sprintf' && first?.type === 'interpreted_string_literal') {
        return atom(format_string(first, args.slice(1)));
    }
    if (PRINTS.has(name)) return atom(F.print(format_arguments(name, args)));
    return undefined;
}

function format_arguments(name: string, args: Node[]): Doc[] {
    const position = FORMAT_POSITION[name];
    const format = position === undefined ? undefined : args[position];
    if (position === undefined || format?.type !== 'interpreted_string_literal') return args.map(argument_doc);
    return [...args.slice(0, position).map(argument_doc), format_string(format, args.slice(position + 1))];
}

/** `"%s: %w"` with its arguments as the flavor's interpolated string. */
function format_string(literal: Node, args: Node[]): Doc {
    const body = literal.text.slice(1, -1);
    const parts: FormatPart[] = [];
    let next = 0;
    let last = 0;
    for (const match of body.matchAll(/%([-+# 0]*)(\d+|\*)?(?:\.(\d+|\*))?([a-zA-Z%])/g)) {
        const index = match.index ?? 0;
        if (index > last) parts.push({ text: body.slice(last, index) });
        last = index + match[0].length;
        const verb = match[4] ?? 'v';
        if (verb === '%') {
            parts.push({ text: '%' });
            continue;
        }
        const arg = args[next++];
        const shown = arg ? expression(arg).doc : '?';
        const value = verb === 'T' ? type_name_of(shown) : shown;
        const precision = match[3];
        let spec: string | undefined;
        if ('feg'.includes(verb) && precision) spec = `.${precision}${verb}`;
        if (verb === 'x' || verb === 'X') spec = verb;
        parts.push({ value, spec, debug: verb === 'q' });
    }
    if (last < body.length) parts.push({ text: body.slice(last) });
    return F.format_string(parts);
}

function type_name_of(value: Doc): Doc {
    if (F.name === 'python') return concat('type(', value, ')');
    if (F.name === 'php') return concat('get_debug_type(', value, ')');
    return concat('typeof ', value);
}

function literal_doc(type: Node | null, body: Node | null): Doc {
    const elements = (body?.namedChildren ?? []).filter((child) => child.type !== 'comment');
    const base = type?.type === 'pointer_type' ? (type.namedChildren[0] ?? null) : type;
    if (base?.type === 'map_type') {
        const value_type = base.childForFieldName('value');
        return F.dict(
            elements.map((element): [Doc, Doc] => [
                map_key(element.childForFieldName('key'), base.childForFieldName('key')),
                element_doc(element.childForFieldName('value'), value_type),
            ]),
        );
    }
    if (base?.type === 'slice_type' || base?.type === 'array_type' || base?.type === 'implicit_length_array_type') {
        const element_type = base.childForFieldName('element');
        return F.list(elements.map((element) => element_doc(element, element_type)));
    }
    const keyed = elements.length > 0 && elements.every((element) => element.type === 'keyed_element');
    if (!base || base.type === 'struct_type') {
        if (keyed)
            return F.dict(
                elements.map((element): [Doc, Doc] => [
                    record_key(field_key(element)),
                    element_doc(element.childForFieldName('value'), null),
                ]),
            );
        return F.list(elements.map((element) => element_doc(element, null)));
    }
    const name = type_doc(base);
    if (keyed)
        return F.construct(
            name,
            elements.map((element): [string, Doc] => [
                field_key(element),
                element_doc(element.childForFieldName('value'), null),
            ]),
        );
    return F.instantiate(
        name,
        elements.map((element) => element_doc(element, null)),
    );
}

/** A TypeScript object literal would read a bare name as a string key, so computed keys get brackets. */
function map_key(key: Node | null, type: Node | null): Doc {
    const doc = element_doc(key, type);
    const inner = key?.namedChildren[0];
    if (F.name !== 'typescript' || !inner || inner.type.endsWith('literal')) return doc;
    return concat('[', doc, ']');
}

/** A field of an unnamed struct, as a key: a bare name is only a string key in TypeScript. */
function record_key(name: string): string {
    return F.name === 'typescript' || !/^\w+$/.test(name) ? name : `"${name}"`;
}

function field_key(element: Node): string {
    return element.fieldText('key');
}

/** A literal element; a nested `{...}` takes the type its container implies. */
function element_doc(element: Node | null, type: Node | null): Doc {
    if (!element) return '';
    const inner = element.type === 'literal_element' ? element.namedChildren[0] : element;
    if (!inner) return '';
    if (inner.type === 'literal_value') return literal_doc(type, inner);
    return expression(inner).doc;
}

function func_literal(node: Node): Expr {
    const params = (node.childForFieldName('parameters')?.namedChildren ?? []).flatMap((parameter) =>
        parameter.childrenForFieldName('name').map((name) => F.variable(name.text)),
    );
    return within_function(node, () => {
        const body = nodes_of_block(node.childForFieldName('body')).filter((child) => child.type !== 'comment');
        const [only] = body;
        const values = only?.type === 'return_statement' ? list_items(only.namedChildren[0] ?? null) : [];
        if (body.length === 1 && values.length === 1 && returns_error() !== true) {
            return F.lambda(params, wrap(expression(values[0] as Node), LAMBDA));
        }
        return F.lambda(params, docs_of(body_of(node.childForFieldName('body'))));
    });
}

function raw(node: Node): string {
    const column = node.startPosition.column;
    return node.text
        .split('\n')
        .map((text, index) => (index === 0 ? text : text.replace(new RegExp(`^[ \\t]{0,${column}}`), '')))
        .join('\n');
}
