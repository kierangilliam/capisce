import type { Node } from '../tree';
import type { RenderedFile, RenderedItem } from '../types';
import {
    bracketed,
    concat,
    type Doc,
    flat,
    flat_length_gt,
    flat_text,
    group,
    hardline,
    has_hardline,
    item_edge,
    indent,
    join,
    line,
    mark,
    print_doc,
    softline,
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
    type Expr as FlavorExpr,
    DEFAULT_FLAVOR,
    F,
    type FlavorName,
    type FormatPart,
    LAMBDA,
    MULTIPLY,
    OR,
    SHIFT,
    TERNARY,
    UNARY,
    use_flavor,
    wrap,
} from '../flavor';
import { collect_uses, collection_kind, is_type_name, path_doc, type_doc } from './rust_types';

export type RustOptions = {
    /** Target line width before groups break across lines. */
    width: number;
    /** Extra zero-argument methods to drop as noise (in addition to `clone`, `unwrap`, `into`, ...). */
    drop_methods: string[];
    /** Show `name: type` for function parameters; `false` shows only the names. */
    parameter_types: boolean;
    /** The syntax to write pseudocode in: `python`, `typescript` or `php`. */
    flavor: FlavorName;
};

export const DEFAULT_RUST_OPTIONS: RustOptions = {
    width: 80,
    drop_methods: [],
    parameter_types: true,
    flavor: DEFAULT_FLAVOR,
};

/**
 * The helpers a handler override receives. `fallback()` renders the node with the built-in rule,
 * so an override can post-process or only handle some cases.
 */
export type RustApi = {
    expression(node: Node): Doc;
    statements(node: Node): Doc[];
    type(node: Node | null): Doc;
    pattern(node: Node | null): Doc;
    options: RustOptions;
};

/** Returns a Doc to replace the built-in rendering, or `undefined` to keep it. */
export type RustHandler = (node: Node, api: RustApi, fallback: () => Doc) => Doc | Doc[] | undefined | null;

/** Overrides keyed by tree-sitter node type. `statements` covers items and statements; `expressions` covers expressions. */
export type RustHandlers = {
    statements?: Record<string, RustHandler>;
    expressions?: Record<string, RustHandler>;
};

export type RustSettings = {
    options: RustOptions;
    handlers: RustHandlers;
    /** Parses a Rust fragment; macro arguments are re-parsed to render them as code. */
    parse: (source: string) => Node;
};

type Mode = { kind: 'plain' } | { kind: 'return' } | { kind: 'assign'; target: Doc };
type Statement = { doc: Doc; code: boolean };
type Chain = { head: Doc; links: Doc[]; head_called: boolean };
type Expr = FlavorExpr & { chain?: Chain };

const TERNARY_BRANCH_WIDTH = 40;
const LITERAL_TYPES: Record<string, (type: string) => boolean> = {
    string_literal: (type) => /^&('\w+)?str$/.test(type),
    raw_string_literal: (type) => /^&('\w+)?str$/.test(type),
    boolean_literal: (type) => type === 'bool',
    integer_literal: (type) => ['i32', 'i64', 'i128', 'isize', 'u32', 'u64', 'u128', 'usize'].includes(type),
    float_literal: (type) => type === 'f64',
};
const PLAIN: Mode = { kind: 'plain' };
const RETURN: Mode = { kind: 'return' };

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
    '<<': ['<<', SHIFT],
    '>>': ['>>', SHIFT],
    '+': ['+', ADD],
    '-': ['-', ADD],
    '*': ['*', MULTIPLY],
    '/': ['/', MULTIPLY],
    '%': ['%', MULTIPLY],
};

const DROPPED_METHODS = new Set([
    'unwrap',
    'clone',
    'to_owned',
    'as_str',
    'as_ref',
    'as_mut',
    'as_deref',
    'into',
    'borrow',
    'borrow_mut',
    'cloned',
    'copied',
    'unwrap_or_default',
]);
const ITERATOR_METHODS = new Set(['iter', 'into_iter', 'iter_mut']);
const BLOCK_LIKE = new Set([
    'if_expression',
    'match_expression',
    'for_expression',
    'while_expression',
    'loop_expression',
    'block',
    'unsafe_block',
    'async_block',
]);
const NOT_EXPRESSIONS = new Set([
    'expression_statement',
    'let_declaration',
    'empty_statement',
    'attribute_item',
    'inner_attribute_item',
    'line_comment',
    'block_comment',
    'use_declaration',
    'macro_definition',
]);
const FORMAT_STRING_POSITION: Record<string, number> = {
    format: 0,
    format_args: 0,
    print: 0,
    println: 0,
    eprint: 0,
    eprintln: 0,
    panic: 0,
    bail: 0,
    anyhow: 0,
    todo: 0,
    unreachable: 0,
    unimplemented: 0,
    write: 1,
    writeln: 1,
    assert: 1,
    assert_eq: 2,
    assert_ne: 2,
};
const RAISING_MACROS = new Set(['panic', 'bail', 'todo', 'unreachable', 'unimplemented']);
const PRINTING_MACROS = new Set(['print', 'println', 'eprint', 'eprintln']);

let items: RenderedItem[] = [];
let settings: RustSettings;
let stmt_handlers: Record<string, RustHandler> | undefined;
let expr_handlers: Record<string, RustHandler> | undefined;
let dropped_methods = DROPPED_METHODS;
const api: RustApi = {
    expression: (node) => expression(node).doc,
    statements: (node) => item_statements(node).map((statement) => statement.doc),
    type: (node) => type_doc(node),
    pattern: (node) => pattern_doc(node),
    get options() {
        return settings.options;
    },
};

function non_empty_handlers(table: Record<string, RustHandler> | undefined): Record<string, RustHandler> | undefined {
    if (!table) return undefined;
    for (const _ in table) return table;
    return undefined;
}

export function render_rust(root: Node, with_settings: RustSettings): RenderedFile {
    settings = with_settings;
    stmt_handlers = non_empty_handlers(with_settings.handlers.statements);
    expr_handlers = non_empty_handlers(with_settings.handlers.expressions);
    use_flavor(settings.options.flavor);
    dropped_methods =
        settings.options.drop_methods.length > 0
            ? new Set([...DROPPED_METHODS, ...settings.options.drop_methods])
            : DROPPED_METHODS;
    items = [];
    const statements = block_statements(root.namedChildren, PLAIN);
    while (statements.at(-1)?.doc === '') statements.pop();
    const lines = print_doc(
        join(
            hardline,
            statements.map((statement) => statement.doc),
        ),
        settings.options.width,
    );
    return { lines, uses: collect_uses(root), items: with_parents(items) };
}

const ITEM_TYPES = new Set([
    'function_item',
    'function_signature_item',
    'struct_item',
    'enum_item',
    'union_item',
    'trait_item',
    'impl_item',
    'const_item',
    'static_item',
    'type_item',
    'mod_item',
]);

function is_item_prefix(node: Node | undefined): boolean {
    if (!node) return false;
    return node.type === 'attribute_item' || (node.type === 'line_comment' && node.text.startsWith('///'));
}

function item_regions(nodes: Node[]): Map<number, number> | null {
    let regions: Map<number, number> | null = null;
    for (let index = 0; index < nodes.length; index++) {
        if (!ITEM_TYPES.has((nodes[index] as Node).type)) continue;
        let start = index;
        while (is_item_prefix(nodes[start - 1])) start--;
        (regions ??= new Map()).set(start, index);
    }
    return regions;
}

function item_name(node: Node): string {
    if (node.type !== 'impl_item') return field_text(node, 'name');
    const self_type = field_text(node, 'type');
    const trait = field_text(node, 'trait');
    return trait ? `${trait} for ${self_type}` : self_type;
}

function register_item(first: Node, item: Node): number {
    const id = items.length;
    items.push({
        id,
        kind: item.type.replace(/_item$/, ''),
        name: item_name(item),
        start_line: first.startRow + 1,
        end_line: end_row(item) + 1,
        parent: null,
    });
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

function with_body(header: Doc, statements: Statement[]): Doc {
    return F.block(header, docs_of(statements));
}

function call_doc(callee: Doc, args: Doc[]): Doc {
    return concat(callee, argument_list(args));
}

function arguments_doc(args: Node[]): Doc {
    return argument_list(args.map(argument_doc));
}

function field_text(node: Node, field: string): string {
    return node.fieldText(field);
}

function is_comment(node: Node): boolean {
    return node.type === 'line_comment' || node.type === 'block_comment';
}

function end_row(node: Node): number {
    const row = node.endRow;
    return node.endColumn === 0 && row > node.startRow ? row - 1 : row;
}

function block_statements(nodes: Node[], mode: Mode): Statement[] {
    const tail_index = find_tail_index(nodes);
    const regions = item_regions(nodes);
    const statements: Statement[] = [];
    let decorators: Statement[] = [];
    let previous: Node | undefined;
    let open: { id: number; from: number; end_index: number } | undefined;
    for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index] as Node;
        const region_end = regions ? regions.get(index) : undefined;
        if (region_end !== undefined && !open) {
            const item = nodes[region_end] as Node;
            open = { id: register_item(node, item), from: statements.length, end_index: region_end };
        }
        const last = statements.at(-1);
        if (previous && is_comment(node) && node.startRow === end_row(previous) && last) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(node)));
            previous = node;
            continue;
        }
        if (previous && node.startRow > end_row(previous) + 1 && last && last.doc !== '') {
            statements.push({ doc: '', code: false });
        }
        if (index === tail_index) {
            const tail = node.type === 'expression_statement' ? node.namedChildren[0] : node;
            if (tail) statements.push(...expression_statements(tail, mode));
        } else {
            const produced = item_statements(node);
            if (node.type === 'attribute_item') {
                decorators.push(...produced);
            } else if (!is_comment(node)) {
                // Something the pseudocode leaves out (a `use`, or `mod billing;`) takes its decorators with it.
                if (produced.length === 0) {
                    for (const decorator of decorators) statements.splice(statements.indexOf(decorator), 1);
                }
                decorators = [];
            }
            statements.push(...produced);
        }
        previous = node;
        if (open && index === open.end_index) {
            close_item(statements, open.from, open.id);
            open = undefined;
        }
    }
    return statements;
}

function close_item(statements: Statement[], from: number, id: number): void {
    const first = statements.slice(from).find((statement) => statement.doc !== '');
    const last = statements.at(-1);
    if (!first || !last || statements.length <= from) return;
    first.doc = concat(item_edge(id, 'start'), first.doc);
    last.doc = concat(last.doc, item_edge(id, 'end'));
}

function find_tail_index(nodes: Node[]): number {
    for (let index = nodes.length - 1; index >= 0; index--) {
        const node = nodes[index];
        if (!node || is_comment(node)) continue;
        if (node.type === 'expression_statement') return node.lastChildType() === ';' ? -1 : index;
        if (NOT_EXPRESSIONS.has(node.type) || node.type.endsWith('_item') || node.type.endsWith('_declaration'))
            return -1;
        return index;
    }
    return -1;
}

function item_statements(node: Node): Statement[] {
    if (!stmt_handlers) return builtin_item_statements(node);
    return with_statement_handler(node, () => builtin_item_statements(node));
}

function with_statement_handler(node: Node, builtin: () => Statement[]): Statement[] {
    const handler = stmt_handlers?.[node.type];
    if (!handler) return builtin();
    let built: Statement[] | undefined;
    const fallback = () =>
        join(
            hardline,
            (built ??= builtin()).map((statement) => statement.doc),
        );
    const result = handler(node, api, fallback);
    if (result === undefined || result === null) return built ?? builtin();
    return (Array.isArray(result) ? result : [result]).map((doc) => code(node, doc));
}

function builtin_item_statements(node: Node): Statement[] {
    switch (node.type) {
        case 'line_comment':
        case 'block_comment':
            return [{ doc: concat(mark(node.startPosition.row + 1), comment_text(node)), code: false }];
        case 'attribute_item': {
            const decorator = decorator_doc(node);
            return decorator ? [code(node, decorator)] : [];
        }
        case 'use_declaration':
        case 'extern_crate_declaration':
        case 'inner_attribute_item':
        case 'empty_statement':
            return [];
        case 'mod_item': {
            const body = node.childForFieldName('body');
            if (!body) return [];
            return [
                code(
                    node,
                    F.module(
                        field_text(node, 'name'),
                        docs_of(block_statements(body.namedChildren, PLAIN)),
                        visibility(node),
                        'mod',
                    ),
                ),
            ];
        }
        case 'function_item':
        case 'function_signature_item':
            return [code(node, function_doc(node))];
        case 'impl_item': {
            const trait = node.childForFieldName('trait');
            const body = block_statements(node.childForFieldName('body')?.namedChildren ?? [], PLAIN);
            return [
                code(
                    node,
                    F.implementation(
                        type_doc(node.childForFieldName('type')),
                        trait ? type_doc(trait) : null,
                        docs_of(body),
                    ),
                ),
            ];
        }
        case 'trait_item': {
            const body = node.childForFieldName('body')?.namedChildren ?? [];
            return [
                code(
                    node,
                    F.interface(
                        field_text(node, 'name'),
                        docs_of(block_statements(body, PLAIN)),
                        visibility(node),
                        'trait',
                    ),
                ),
            ];
        }
        case 'struct_item':
        case 'union_item':
            return [
                code(
                    node,
                    F.class(field_text(node, 'name'), docs_of(field_statements(node.childForFieldName('body'))), {
                        visibility: visibility(node),
                        keyword: node.type === 'union_item' ? 'union' : 'struct',
                    }),
                ),
            ];
        case 'enum_item':
            return [code(node, enum_doc(node))];
        case 'const_item':
        case 'static_item': {
            const value = node.childForFieldName('value');
            const type = node.childForFieldName('type');
            const name = field_text(node, 'name');
            const shown_type = value && is_obvious_type(type, value) ? null : type_doc(type);
            return [code(node, F.constant(name, shown_type, value ? expression(value).doc : null, visibility(node)))];
        }
        case 'type_item':
            return [
                code(
                    node,
                    F.type_alias(field_text(node, 'name'), type_doc(node.childForFieldName('type')), visibility(node)),
                ),
            ];
        case 'let_declaration':
            return let_statements(node);
        case 'expression_statement': {
            const inner = node.namedChildren[0];
            return inner ? expression_statements(inner, PLAIN) : [];
        }
        default:
            if (node.type.endsWith('_item') || node.type === 'ERROR') return [code(node, raw(node))];
            return builtin_expression_statements(node, PLAIN);
    }
}

function comment_text(node: Node): string {
    if (node.type === 'line_comment') return F.comment(node.text.trimEnd().replace(/^\/\/[/!]?\s?/, ''));
    const body = node.text.replace(/^\/\*[*!]?/, '').replace(/\*\/$/, '');
    return body
        .split('\n')
        .map((text) => text.replace(/^\s*\*?\s?/, ''))
        .filter((text, index, all) => text !== '' || (index > 0 && index < all.length - 1))
        .map((text) => F.comment(text))
        .join('\n');
}

function visibility(node: Node): string {
    return node.namedChildren.find((child) => child.type === 'visibility_modifier')?.text ?? '';
}

function decorator_doc(node: Node): Doc | undefined {
    const attribute = node.namedChildren.find((child) => child.type === 'attribute');
    const path = attribute?.namedChildren[0];
    if (!attribute || !path) return undefined;
    const name = path.text;
    const args = attribute.childForFieldName('arguments');
    const keeps_message = name === 'error' && args?.namedChildren[0]?.type === 'string_literal';
    // `cfg` says when the code exists at all (e.g. only with a cargo feature), which changes what it does.
    const keep =
        name === 'test' || name.endsWith('::test') || name.startsWith('laravel::') || name === 'cfg' || keeps_message;
    if (!keep) return undefined;
    const shown = name.replaceAll('::', F.module_separator);
    return F.decorator(type_ref(shown, name, 'attribute'), args ? macro_arguments(args) : null);
}

function function_doc(node: Node): Doc {
    const is_async = node.children.some((child) => child.type === 'function_modifiers' && child.text.includes('async'));
    const all_parameters = (node.childForFieldName('parameters')?.namedChildren ?? []).filter(
        (parameter) => parameter.type !== 'attribute_item' && !is_comment(parameter),
    );
    const has_self = all_parameters.some((parameter) => parameter.type === 'self_parameter');
    const parameters = all_parameters.flatMap((parameter) => {
        const doc = parameter_doc(parameter);
        return doc === null ? [] : [doc];
    });
    const return_type = node.childForFieldName('return_type');
    const owner = node.parent?.parent?.type;
    const is_method = node.parent?.type === 'declaration_list' && (owner === 'impl_item' || owner === 'trait_item');
    const shape = {
        keyword: 'fn',
        name: field_text(node, 'name'),
        params: parameters,
        returns: return_type ? type_doc(return_type) : null,
        is_async,
        is_method,
        is_static: is_method && !has_self,
        visibility: visibility(node),
    };
    const body = node.childForFieldName('body');
    if (!body) return F.function(shape, null);
    return F.function(shape, docs_of(block_statements(body.namedChildren, return_type ? RETURN : PLAIN)));
}

function parameter_doc(parameter: Node): Doc | null {
    if (parameter.type === 'self_parameter') return F.self_param;
    if (parameter.type === 'variadic_parameter') return F.param({ name: F.variable('args'), type: null, rest: true });
    if (parameter.type !== 'parameter') return pattern_doc(parameter);
    const type = parameter.childForFieldName('type');
    const pattern = pattern_doc(parameter.childForFieldName('pattern'));
    return F.param({ name: pattern, type: type && settings.options.parameter_types ? type_doc(type) : null });
}

function field_statements(body: Node | null): Statement[] {
    if (!body) return [];
    if (body.type === 'ordered_field_declaration_list') {
        return tuple_field_types(body).map((type, index) => ({ doc: F.field(`_${index}`, type), code: true }));
    }
    const statements: Statement[] = [];
    let previous: Node | undefined;
    for (const field of body.namedChildren) {
        const last = statements.at(-1);
        if (is_comment(field) && previous && last && field.startPosition.row === end_row(previous)) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(field)));
        } else if (is_comment(field)) {
            statements.push({ doc: comment_text(field), code: false });
        } else if (field.type === 'field_declaration') {
            statements.push(code(field, F.field(field_text(field, 'name'), type_doc(field.childForFieldName('type')))));
        }
        previous = field;
    }
    return statements;
}

function tuple_field_types(body: Node): Doc[] {
    return body.namedChildren
        .filter(
            (child) => child.type !== 'attribute_item' && child.type !== 'visibility_modifier' && !is_comment(child),
        )
        .map(type_doc);
}

function enum_doc(node: Node): Doc {
    const statements: Statement[] = [];
    for (const variant of node.childForFieldName('body')?.namedChildren ?? []) {
        if (variant.type === 'attribute_item') {
            const decorator = decorator_doc(variant);
            if (decorator) statements.push(code(variant, decorator));
        }
        if (is_comment(variant)) statements.push({ doc: comment_text(variant), code: false });
        if (variant.type === 'enum_variant') statements.push(code(variant, variant_doc(variant)));
    }
    return F.enumeration(field_text(node, 'name'), docs_of(statements), visibility(node));
}

function variant_doc(variant: Node): Doc {
    const name = field_text(variant, 'name');
    const body = variant.childForFieldName('body');
    const value = variant.childForFieldName('value');
    if (value) return F.variant(name, null, expression(value).doc);
    if (body?.type === 'ordered_field_declaration_list') return F.variant(name, tuple_field_types(body));
    if (body?.type === 'field_declaration_list') {
        const fields = body.namedChildren.filter((field) => field.type === 'field_declaration');
        return F.variant(
            name,
            fields.map((field) => concat(field_text(field, 'name'), ': ', type_doc(field.childForFieldName('type')))),
        );
    }
    return F.variant(name, null);
}

function let_statements(node: Node): Statement[] {
    const pattern = node.childForFieldName('pattern');
    const value = node.childForFieldName('value');
    const otherwise = node.childForFieldName('alternative');
    const type = node.childForFieldName('type');
    const target = pattern_doc(pattern);
    const mutable = pattern?.type === 'mut_pattern';
    const shown_type = type && !is_obvious_type(type, value) ? type_doc(type) : null;
    if (!value) return [code(node, F.declare(target, type ? type_doc(type) : null, null, mutable))];
    if (otherwise) return let_else_statements(node, pattern, value, otherwise);
    const inline = inline_value(value);
    if (BLOCK_LIKE.has(value.type) && !inline) {
        const assigned = expression_statements(value, { kind: 'assign', target });
        // Only TypeScript must declare the name before the branches assign it.
        if (F.name !== 'typescript') return assigned;
        return [code(node, F.declare(target, shown_type, null, true)), ...assigned];
    }
    return [code(node, F.declare(target, shown_type, (inline ?? expression(value)).doc, mutable))];
}

function is_obvious_type(type: Node | null, value: Node | null): boolean {
    if (!type || !value) return false;
    const type_text = type.text.replace(/\s+/g, '');
    const literal =
        value.type === 'negative_literal' || value.type === 'unary_expression' ? value.namedChildren[0] : value;
    if (value.type === 'identifier' && value.text === 'None') return type_text.startsWith('Option<');
    if (!literal || literal.text !== value.text.replace(/^-\s*/, '')) return false;
    return LITERAL_TYPES[literal.type]?.(type_text) ?? false;
}

function guarded_binding(pattern: Node | null): { binding: Doc; test: Doc } | undefined {
    if (pattern?.type !== 'tuple_struct_pattern') return undefined;
    const variant = field_text(pattern, 'type');
    const inner = pattern.namedChildren.filter((child) => child.type !== 'identifier' || child.text !== variant);
    const [only] = inner;
    const name = only?.type === 'mut_pattern' ? only.namedChildren.at(-1) : only;
    if (inner.length !== 1 || name?.type !== 'identifier') return undefined;
    const binding = F.variable(name.text);
    const tests: Record<string, () => Doc> = {
        Some: () => F.is_none(binding).doc,
        Ok: () => error_test(binding, true),
        Err: () => error_test(binding, false),
    };
    const test = tests[variant];
    return test ? { binding, test: test() } : undefined;
}

function error_test(binding: Doc, is_error: boolean): Doc {
    if (F.name === 'python') return concat(binding, is_error ? ' is an error' : ' is not an error');
    const type = F.name === 'php' ? 'Throwable' : 'Error';
    const test = concat(binding, ' instanceof ', type);
    return is_error ? test : F.not({ doc: test, precedence: COMPARE }).doc;
}

function let_else_statements(node: Node, pattern: Node | null, value: Node, otherwise: Node): Statement[] {
    const guarded = guarded_binding(pattern);
    if (guarded) {
        const body = block_statements(otherwise.namedChildren, PLAIN);
        const rhs = expression(value).doc;
        const guard = code(otherwise, F.if_chain([{ condition: guarded.test, body: docs_of(body), at: 0 }]));
        if (flat_text(rhs) === flat_text(guarded.binding)) return [guard];
        return [code(node, F.declare(guarded.binding, null, rhs)), guard];
    }
    const header = concat('let ', pattern_doc(pattern), ' = ', expression(value).doc, ' else');
    return [code(node, with_body(header, block_statements(otherwise.namedChildren, PLAIN)))];
}

function expression_statements(node: Node, mode: Mode): Statement[] {
    return with_statement_handler(node, () => builtin_expression_statements(node, mode));
}

function builtin_expression_statements(node: Node, mode: Mode): Statement[] {
    if (mode.kind !== 'plain') {
        const inline = inline_value(node);
        if (inline) return [code(node, with_mode(mode, inline))];
    }
    switch (node.type) {
        case 'if_expression':
            return if_statements(node, mode);
        case 'match_expression':
            return [code(node, match_doc(node, mode))];
        case 'for_expression':
            return [code(node, for_doc(node))];
        case 'while_expression': {
            const test = flat(condition(node.childForFieldName('condition')).doc);
            return [code(node, F.while_loop(test, docs_of(body_of(node.childForFieldName('body'), PLAIN))))];
        }
        case 'loop_expression':
            return [code(node, F.forever(docs_of(body_of(node.childForFieldName('body'), PLAIN))))];
        case 'block':
        case 'unsafe_block':
        case 'async_block':
            return body_of(node, mode);
        case 'return_expression':
        case 'break_expression':
        case 'continue_expression':
            return [code(node, expression(node).doc)];
        case 'macro_invocation':
            if (RAISING_MACROS.has(macro_short_name(node))) return [code(node, expression(node).doc)];
    }
    const wrapped = wrapped_value(node);
    if (mode.kind !== 'plain' && wrapped && BLOCK_LIKE.has(wrapped.type)) return expression_statements(wrapped, mode);
    if (is_unit_value(node) && mode.kind !== 'assign') return [];
    const error = error_value(node);
    if (mode.kind === 'return' && error) return [code(node, F.raise(expression(error).doc))];
    return [code(node, with_mode(mode, expression(node)))];
}

function with_mode(mode: Mode, expr: Expr): Doc {
    if (mode.kind === 'return') return F.return_value(expr.doc);
    if (mode.kind === 'assign') return F.assign(mode.target, expr.doc);
    return expr.doc;
}

function block_of(node: Node): Node {
    return node.type === 'block' ? node : (node.namedChildren.find((child) => child.type === 'block') ?? node);
}

function body_of(block: Node | null, mode: Mode): Statement[] {
    return block ? block_statements(block_of(block).namedChildren, mode) : [];
}

function is_unit_value(node: Node): boolean {
    if (node.type === 'unit_expression') return true;
    const value = wrapped_value(node);
    return value?.type === 'unit_expression' && node.fieldText('function') === 'Ok';
}

function wrapped_value(node: Node): Node | undefined {
    if (node.type !== 'call_expression') return undefined;
    const name = node.fieldText('function');
    const args = arguments_of(node);
    return (name === 'Ok' || name === 'Some') && args.length === 1 ? args[0] : undefined;
}

function error_value(node: Node): Node | undefined {
    if (node.type !== 'call_expression' || node.fieldText('function') !== 'Err') return undefined;
    const args = arguments_of(node);
    return args.length === 1 ? args[0] : undefined;
}

function arguments_of(node: Node): Node[] {
    const list = node.childForFieldName('arguments');
    if (!list) return [];
    const children = list.namedChildren;
    for (let i = 0; i < children.length; i++) {
        if (is_comment(children[i] as Node)) return children.filter((arg) => !is_comment(arg));
    }
    return children;
}

function if_statements(node: Node, mode: Mode): Statement[] {
    const branches: Branch[] = [];
    let current: Node | undefined = node;
    while (current) {
        const test = flat(condition(current.childForFieldName('condition')).doc);
        const at = current === node ? 0 : current.startPosition.row + 1;
        branches.push({ condition: test, body: docs_of(body_of(current.childForFieldName('consequence'), mode)), at });
        const alternative: Node | undefined = current.childForFieldName('alternative')?.namedChildren[0];
        if (alternative?.type === 'if_expression') {
            current = alternative;
            continue;
        }
        if (alternative) {
            branches.push({
                condition: null,
                body: docs_of(body_of(alternative, mode)),
                at: alternative.startPosition.row + 1,
            });
        }
        current = undefined;
    }
    return [code(node, F.if_chain(branches))];
}

function match_doc(node: Node, mode: Mode): Doc {
    const arms: (Arm | { line: Doc })[] = [];
    for (const arm of node.childForFieldName('body')?.namedChildren ?? []) {
        if (is_comment(arm)) arms.push({ line: comment_text(arm) });
        if (arm.type !== 'match_arm') continue;
        const { pattern, guard } = arm_parts(arm);
        const value = arm.childForFieldName('value');
        arms.push({
            pattern: arm_pattern(pattern, guard),
            guard: guard ? condition(guard).doc : null,
            body: docs_of(value ? expression_statements(value, mode) : []),
            at: arm.startPosition.row + 1,
        });
    }
    return F.match(expression_or_raw(node.childForFieldName('value')).doc, arms);
}

function arm_pattern(pattern: Node | null, guard: Node | null): Doc | Doc[] | null {
    if (pattern?.type === '_' && !guard && F.name !== 'python') return null;
    if (pattern?.type === 'or_pattern') return pattern.namedChildren.map(pattern_doc);
    return pattern_doc(pattern);
}

function arm_parts(arm: Node): { pattern: Node | null; guard: Node | null } {
    const match_pattern = arm.childForFieldName('pattern');
    const guard = match_pattern?.childForFieldName('condition') ?? null;
    const pattern = match_pattern?.children.find((child) => child.id !== guard?.id && child.type !== 'if') ?? null;
    return { pattern, guard };
}

function for_doc(node: Node): Doc {
    const value = node.childForFieldName('value');
    const binding = pattern_doc(node.childForFieldName('pattern'));
    const body = docs_of(body_of(node.childForFieldName('body'), PLAIN));
    const bounds = value?.type === 'range_expression' ? range_bounds(value) : undefined;
    if (bounds) return F.for_range(binding, bounds.start, bounds.end, body);
    const iterable = value?.type === 'range_expression' ? raw(value) : expression_or_raw(value).doc;
    return F.for_each(binding, iterable, body);
}

function range_bounds(node: Node): { start: Doc; end: Doc } | undefined {
    const [start, end] = node.namedChildren;
    if (!start || !end) return undefined;
    const inclusive = node.hasChildOfType('..=');
    const end_doc = inclusive ? concat(expression(end).doc, ' + 1') : expression(end).doc;
    return { start: expression(start).doc, end: end_doc };
}

function condition(node: Node | null): Expr {
    if (!node) return atom('');
    if (node.type === 'let_chain') {
        return {
            doc: join(
                ` ${F.and} `,
                node.namedChildren.map((part) => wrap(condition(part), AND + 1)),
            ),
            precedence: AND,
        };
    }
    if (node.type !== 'let_condition') return expression(node);
    const pattern = pattern_doc(node.childForFieldName('pattern'));
    const value = expression_or_raw(node.childForFieldName('value')).doc;
    return { doc: concat('let ', pattern, ' = ', value), precedence: COMPARE };
}

function pattern_test(subject: Doc, pattern: Node | null): Expr | undefined {
    if (!pattern || !is_binding_free(pattern)) return undefined;
    if (pattern.text === 'None') return F.is_none(subject);
    if (pattern.text === 'Some(_)') return F.is_not_none(subject);
    if (pattern.text === 'true') return { doc: subject, precedence: ATOM };
    if (pattern.text === 'false') return F.not(atom(subject));
    if (pattern.type === 'tuple_struct_pattern' || pattern.type === '_') return undefined;
    if (pattern.type === 'or_pattern') return F.one_of(subject, pattern.namedChildren.map(pattern_doc));
    return { doc: concat(subject, ` ${F.equals} `, pattern_doc(pattern)), precedence: COMPARE };
}

function is_binding_free(pattern: Node): boolean {
    switch (pattern.type) {
        case 'identifier':
            return /^[A-Z]/.test(pattern.text);
        case '_':
        case 'scoped_identifier':
        case 'string_literal':
        case 'integer_literal':
        case 'char_literal':
        case 'boolean_literal':
        case 'negative_literal':
            return true;
        case 'tuple_struct_pattern':
        case 'or_pattern':
        case 'tuple_pattern':
            return pattern.children.filter((child) => child.isNamed || child.type === '_').every(is_binding_free);
        default:
            return false;
    }
}

function pattern_doc(node: Node | null | undefined): Doc {
    if (!node) return '_';
    switch (node.type) {
        case 'identifier':
            if (node.text === 'None') return F.none;
            return is_type_name(node.text) ? type_ref(node.text, node.text) : F.variable(node.text);
        case '_':
            return '_';
        case 'mut_pattern':
        case 'ref_pattern':
        case 'reference_pattern':
            return pattern_doc(node.namedChildren.at(-1));
        case 'boolean_literal':
            return F.bool(node.text === 'true');
        case 'scoped_identifier':
        case 'scoped_type_identifier':
            return path_doc(node);
        case 'tuple_struct_pattern': {
            const name = node.childForFieldName('type');
            const args = node.children.filter(
                (child) => child.id !== name?.id && !['(', ')', ','].includes(child.type),
            );
            return call_doc(path_doc(name), args.map(pattern_doc));
        }
        case 'struct_pattern': {
            const fields = node.namedChildren.filter((child) => child.type === 'field_pattern').map(field_pattern_doc);
            return call_doc(path_doc(node.childForFieldName('type')), fields);
        }
        case 'tuple_pattern':
            return F.tuple(node.children.filter((child) => !['(', ')', ','].includes(child.type)).map(pattern_doc));
        case 'slice_pattern':
            return bracketed('[', node.namedChildren.map(pattern_doc), ']');
        case 'or_pattern':
            return join(' | ', node.namedChildren.map(pattern_doc));
        case 'captured_pattern': {
            const [name, pattern] = node.namedChildren;
            return concat(pattern_doc(pattern), ' as ', pattern_doc(name));
        }
        case 'remaining_field_pattern':
            return '...';
        default:
            return node.text;
    }
}

function field_pattern_doc(node: Node): Doc {
    const name = node.childForFieldName('name')?.text ?? '';
    const pattern = node.childForFieldName('pattern');
    return F.named_argument(name, pattern ? pattern_doc(pattern) : F.variable(name));
}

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

function builtin_expression(node: Node): Expr {
    switch (node.type) {
        case 'identifier':
            if (node.text === 'None') return atom(F.none);
            return atom(is_type_name(node.text) ? type_ref(node.text, node.text) : F.variable(node.text));
        case 'self':
            return atom(F.self);
        case 'field_identifier':
        case 'string_literal':
        case 'raw_string_literal':
        case 'char_literal':
        case 'float_literal':
            return atom(node.text);
        case 'type_identifier':
        case 'generic_type':
            return atom(type_doc(node));
        case 'integer_literal':
            return atom(node.text.replace(/(?<=\d)(u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize)$/, ''));
        case 'boolean_literal':
            return atom(F.bool(node.text === 'true'));
        case 'unit_expression':
            return atom(F.none);
        case 'scoped_identifier':
        case 'scoped_type_identifier':
            return atom(path_doc(node));
        case 'generic_function':
            return atom(concat(expression_or_raw(node.childForFieldName('function')).doc, type_arguments(node)));
        case 'parenthesized_expression': {
            const inner = node.namedChildren.find((child) => !is_comment(child));
            return atom(concat('(', inner ? expression(inner).doc : '', ')'));
        }
        case 'reference_expression':
        case 'await_expression':
            return expression_or_raw(node.namedChildren.at(-1) ?? null);
        case 'try_expression':
            return try_expression(node);
        case 'type_cast_expression':
            return expression_or_raw(node.childForFieldName('value'));
        case 'unary_expression':
            return unary_expression(node);
        case 'binary_expression':
            return binary_expression(node);
        case 'assignment_expression':
            return {
                doc: concat(
                    expression_or_raw(node.childForFieldName('left')).doc,
                    ' = ',
                    expression_or_raw(node.childForFieldName('right')).doc,
                ),
                precedence: LAMBDA,
            };
        case 'compound_assignment_expr': {
            const operator = node.childForFieldName('operator')?.text ?? '=';
            const left = expression_or_raw(node.childForFieldName('left')).doc;
            return {
                doc: concat(left, ` ${operator} `, expression_or_raw(node.childForFieldName('right')).doc),
                precedence: LAMBDA,
            };
        }
        case 'field_expression': {
            const value_node = node.childForFieldName('value');
            if (!value_node) return atom(raw(node));
            const field = field_text(node, 'field');
            if (/^\d+$/.test(field)) return atom(F.tuple_index(wrap(expression(value_node), ATOM), field));
            return chained(value_node, expression(value_node), F.member + field, false);
        }
        case 'call_expression':
            return call_expression(node);
        case 'struct_expression':
            return struct_expression(node);
        case 'tuple_expression': {
            const items = node.namedChildren
                .filter((child) => !is_comment(child))
                .map((child) => expression(child).doc);
            return atom(F.tuple(items));
        }
        case 'array_expression':
            return array_expression(node);
        case 'index_expression': {
            const [value, index] = node.namedChildren;
            if (!value || !index) return atom(raw(node));
            const object = wrap(expression(value), ATOM);
            if (index.type === 'range_expression') {
                const { start, end } = range_parts(index);
                return atom(F.slice(object, start, end));
            }
            return atom(concat(object, '[', expression(index).doc, ']'));
        }
        case 'range_expression':
            return atom(slice_doc(node, '..'));
        case 'closure_expression':
            return closure_expression(node);
        case 'macro_invocation':
            return macro_expression(node);
        case 'return_expression':
            return { doc: return_doc(node), precedence: LAMBDA };
        case 'break_expression':
        case 'continue_expression': {
            const keyword = node.type === 'break_expression' ? 'break' : 'continue';
            const value = node.namedChildren.find((child) => child.type !== 'label');
            return { doc: value ? concat(keyword, ' ', expression(value).doc) : keyword, precedence: LAMBDA };
        }
        default:
            if (BLOCK_LIKE.has(node.type)) return inline_value(node) ?? block_expression(node);
            return atom(raw(node));
    }
}

function block_expression(node: Node): Expr {
    return atom(
        join(
            hardline,
            expression_statements(node, PLAIN).map((statement) => statement.doc),
        ),
    );
}

function unary_expression(node: Node): Expr {
    const operator = node.firstChild?.text;
    const operand_node = node.namedChildren.at(-1) ?? null;
    if (operator === '!' && operand_node?.type === 'call_expression') {
        const callee = operand_node.childForFieldName('function');
        const receiver = callee?.childForFieldName('value');
        const method = callee?.type === 'field_expression' ? field_text(callee, 'field') : '';
        if (receiver && (method === 'is_some' || method === 'is_none')) {
            const subject = wrap(expression(receiver), ATOM);
            return method === 'is_some' ? F.is_none(subject) : F.is_not_none(subject);
        }
    }
    const operand = expression_or_raw(operand_node);
    if (operator === '!') return F.not(operand);
    if (operator === '*') return operand;
    return { doc: concat(operator ?? '', wrap(operand, UNARY)), precedence: UNARY };
}

function binary_expression(node: Node): Expr {
    const source_operator = node.fieldText('operator');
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
    const left_minimum = precedence === COMPARE ? COMPARE + 1 : precedence;
    const left = wrap(expression_or_raw(node.childForFieldName('left')), left_minimum);
    const right = wrap(expression_or_raw(node.childForFieldName('right')), precedence + 1);
    return { doc: concat(left, ` ${operator} `, right), precedence };
}

function flatten_operands(node: Node, operator: string): Node[] {
    if (node.type !== 'binary_expression' || node.fieldText('operator') !== operator) return [node];
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    return [...(left ? flatten_operands(left, operator) : []), ...(right ? [right] : [])];
}

function return_doc(node: Node): Doc {
    const value = node.namedChildren[0];
    if (!value || is_unit_value(value)) return F.return_value(null);
    const error = error_value(value);
    if (error) return F.raise(expression(error).doc);
    return F.return_value((inline_value(value) ?? expression(value)).doc);
}

function chained(receiver_node: Node, receiver: Expr, link: Doc, is_call: boolean): Expr {
    const chain = receiver.chain ?? {
        head: wrap(receiver, ATOM),
        links: [],
        head_called: produces_call(receiver_node),
    };
    let next: Chain;
    if (chain.links.length > 0 && !is_call) {
        next = { ...chain, links: [...chain.links.slice(0, -1), concat(chain.links.at(-1) ?? '', link)] };
    } else if (chain.links.length === 0 && !(is_call && chain.head_called)) {
        next = { head: concat(chain.head, link), links: [], head_called: chain.head_called || is_call };
    } else {
        next = { ...chain, links: [...chain.links, link] };
    }
    return { doc: chain_doc(next), precedence: ATOM, chain: next };
}

function produces_call(node: Node): boolean {
    if (node.type === 'try_expression' || node.type === 'await_expression' || node.type === 'reference_expression') {
        const inner = node.namedChildren.at(-1);
        return inner ? produces_call(inner) : false;
    }
    return (
        node.type !== 'identifier' &&
        node.type !== 'self' &&
        node.type !== 'scoped_identifier' &&
        node.type !== 'field_expression'
    );
}

function chain_doc(chain: Chain): Doc {
    if (chain.links.length < 2) return concat(chain.head, ...chain.links);
    return group(chain.head, indent(...chain.links.map((link) => concat(softline, link))));
}

function call_expression(node: Node): Expr {
    let callee = node.childForFieldName('function');
    let generics: Doc = '';
    if (callee?.type === 'generic_function') {
        generics = type_arguments(callee);
        callee = callee.childForFieldName('function');
    }
    const args = arguments_of(node);
    if (!callee) return atom(raw(node));
    const wrapped = wrapped_value(node);
    if (wrapped) return expression(wrapped);
    const empty = args.length === 0 ? empty_collection(callee.text) : undefined;
    if (empty) return atom(empty);
    if (callee.type !== 'field_expression') {
        const callee_doc =
            callee.type === 'identifier' && !is_type_name(callee.text)
                ? type_ref(callee.text, callee.text, 'function')
                : expression(callee).doc;
        return atom(concat(callee_doc, generics, arguments_doc(args)));
    }
    const receiver = callee.childForFieldName('value');
    const method = field_text(callee, 'field');
    if (!receiver) return atom(raw(node));
    return method_call(node, receiver, method, args, generics);
}

/** `Vec::new()` and friends read as the empty literal. */
function empty_collection(callee: string): Doc | undefined {
    const [type = '', constructor = ''] = callee.split('::').slice(-2);
    if (constructor !== 'new' && constructor !== 'default') return undefined;
    if (type === 'Vec' || type === 'VecDeque') return F.list([]);
    if (type === 'HashMap' || type === 'BTreeMap' || type === 'IndexMap') return F.dict([]);
    if (type === 'String') return '""';
    return undefined;
}

function method_call(node: Node, receiver: Node, method: string, args: Node[], generics: Doc): Expr {
    const [first, second] = args;
    if (args.length === 0 && dropped_methods.has(method)) return expression(receiver);
    if (method === 'expect') return expression(receiver);
    if (method === 'to_string' && receiver.type === 'string_literal') return atom(receiver.text);
    if (ITERATOR_METHODS.has(method) && args.length === 0 && is_iterated(node)) return expression(receiver);
    if (method === 'is_some' || method === 'is_none') {
        const subject = wrap(expression(receiver), ATOM);
        return method === 'is_some' ? F.is_not_none(subject) : F.is_none(subject);
    }
    if (method === 'unwrap_or' && first) return or_expression(expression(receiver), expression(first));
    if (method === 'unwrap_or_else' && first) {
        const fallback = zero_argument_value(first);
        if (fallback) return or_expression(expression(receiver), fallback);
    }
    if ((method === 'map_or' || method === 'map_or_else') && first && second) {
        const fallback = method === 'map_or' ? expression(first) : zero_argument_value(first);
        const mapped = map_or_expression(receiver, second, fallback);
        if (mapped) return mapped;
    }
    if (method === 'collect' && args.length === 0) {
        // `.collect()` only says "make it a collection". It is worth showing when the turbofish
        // names a set or a map, since that drops duplicates or keys the items.
        const items = comprehension_expression(receiver) ?? expression(receiver);
        const target = node.childForFieldName('function')?.childForFieldName('type_arguments')?.namedChildren[0];
        const kind = collection_kind(target);
        return kind ? atom(F.collection(kind, items.doc)) : items;
    }
    if ((method === 'any' || method === 'all') && first) {
        const closure = single_parameter_closure(first);
        if (closure) {
            return F.any_all(method, {
                value: wrap(closure.value, TERNARY),
                parameter: closure.parameter,
                source: expression(receiver),
                test: null,
            });
        }
    }
    const link = concat(F.member, method, generics, arguments_doc(args));
    return chained(receiver, expression(receiver), link, true);
}

function is_iterated(node: Node): boolean {
    const parent = node.parent;
    if (!parent) return false;
    if (parent.type === 'for_expression') return true;
    if (parent.type !== 'field_expression') return false;
    const call = parent.parent?.type === 'generic_function' ? parent.parent.parent : parent.parent;
    return call?.type === 'call_expression';
}

function argument_doc(arg: Node): Doc {
    if (arg.type !== 'assignment_expression') return expression(arg).doc;
    return F.named_argument(field_text(arg, 'left'), expression_or_raw(arg.childForFieldName('right')).doc);
}

function type_arguments(node: Node): Doc {
    const types = node.childForFieldName('type_arguments')?.namedChildren ?? [];
    if (types.length === 0) return '';
    return F.types.generic('', types.map(type_doc));
}

function or_expression(left: Expr, right: Expr): Expr {
    return F.otherwise(left, right);
}

function try_expression(node: Node): Expr {
    const inner = node.namedChildren[0];
    const callee = inner?.type === 'call_expression' ? inner.childForFieldName('function') : null;
    const method = callee?.type === 'field_expression' ? field_text(callee, 'field') : '';
    const receiver = callee?.childForFieldName('value');
    const [error] = inner ? arguments_of(inner) : [];
    if (receiver && error && (method === 'ok_or' || method === 'ok_or_else')) {
        const raised = method === 'ok_or' ? expression(error) : zero_argument_value(error);
        if (raised) return F.otherwise_raise(expression(receiver), raised);
    }
    return expression_or_raw(inner ?? null);
}

function closure_parameters(node: Node): Node[] {
    return node.childForFieldName('parameters')?.namedChildren ?? [];
}

function closure_parameter_doc(parameter: Node): Doc {
    if (parameter.type === 'parameter') return pattern_doc(parameter.childForFieldName('pattern'));
    return pattern_doc(parameter);
}

function zero_argument_value(node: Node): Expr | undefined {
    if (node.type === 'closure_expression') {
        const body = node.childForFieldName('body');
        if (closure_parameters(node).length > 0 || !body) return undefined;
        return simple_value(body);
    }
    if (node.type === 'identifier' || node.type === 'scoped_identifier')
        return atom(call_doc(expression(node).doc, []));
    return undefined;
}

function single_parameter_closure(node: Node): { parameter: Doc; parameter_text: string; value: Expr } | undefined {
    if (node.type !== 'closure_expression') return undefined;
    const parameters = closure_parameters(node);
    const body = node.childForFieldName('body');
    const [parameter] = parameters;
    if (parameters.length !== 1 || !parameter || !body) return undefined;
    const value = simple_value(body);
    if (!value) return undefined;
    const parameter_doc_value = closure_parameter_doc(parameter);
    return { parameter: parameter_doc_value, parameter_text: flat_text(parameter_doc_value), value };
}

function map_or_expression(receiver: Node, mapper: Node, fallback: Expr | undefined): Expr | undefined {
    const closure = single_parameter_closure(mapper);
    if (!closure || !fallback) return undefined;
    const subject = expression(receiver);
    const test =
        flat_text(subject.doc) === closure.parameter_text
            ? F.is_not_none(closure.parameter)
            : F.is_not_none(F.bind(closure.parameter, subject.doc));
    return ternary(closure.value, test, fallback);
}

function short_ternary(yes: Expr, test: Expr, no: Expr): Expr | undefined {
    const is_short = (expr: Expr) => !has_hardline(expr.doc) && !flat_length_gt(expr.doc, TERNARY_BRANCH_WIDTH);
    return is_short(yes) && is_short(no) ? ternary(yes, test, no) : undefined;
}

function ternary(yes: Expr, test: Expr, no: Expr): Expr {
    return F.ternary(yes, test, no);
}

function iterator_step(node: Node, method: string): { receiver: Node; argument: Node } | undefined {
    if (node.type !== 'call_expression') return undefined;
    const callee = node.childForFieldName('function');
    if (callee?.type !== 'field_expression' || field_text(callee, 'field') !== method) return undefined;
    const receiver = callee.childForFieldName('value');
    const [argument] = arguments_of(node);
    if (!receiver || !argument || arguments_of(node).length !== 1) return undefined;
    return { receiver, argument };
}

function comprehension_expression(node: Node): Expr | undefined {
    const map_step = iterator_step(node, 'map');
    const filter_step = iterator_step(node, 'filter');
    if (map_step && map_step.argument.type !== 'closure_expression') {
        return F.map_function(expression(map_step.argument).doc, expression(map_step.receiver));
    }
    const step = map_step ?? filter_step;
    if (!step) return undefined;
    const closure = single_parameter_closure(step.argument);
    if (!closure) return undefined;
    let source = step.receiver;
    let filter_test: Expr | undefined;
    const inner_filter = map_step ? iterator_step(step.receiver, 'filter') : undefined;
    if (inner_filter) {
        const filter_closure = single_parameter_closure(inner_filter.argument);
        if (!filter_closure || filter_closure.parameter_text !== closure.parameter_text) return undefined;
        filter_test = filter_closure.value;
        source = inner_filter.receiver;
    }
    if (!map_step) filter_test = closure.value;
    const value = map_step ? closure.value : atom(closure.parameter);
    return F.comprehension({
        value: wrap(value, TERNARY),
        parameter: closure.parameter,
        source: expression(source),
        test: filter_test ?? null,
    });
}

function struct_expression(node: Node): Expr {
    const name = path_doc(node.childForFieldName('name'));
    const fields: { name: string; value: Doc }[] = [];
    let base: Node | undefined;
    for (const field of node.childForFieldName('body')?.namedChildren ?? []) {
        if (field.type === 'shorthand_field_initializer')
            fields.push({ name: field.text, value: F.variable(field.text) });
        if (field.type === 'field_initializer') {
            fields.push({
                name: field_text(field, 'field'),
                value: expression_or_raw(field.childForFieldName('value')).doc,
            });
        }
        if (field.type === 'base_field_initializer') base = field.namedChildren[0];
    }
    const base_is_default =
        base?.type === 'call_expression' && (base.childForFieldName('function')?.text ?? '').endsWith('default');
    if (base && !base_is_default) {
        const entries: [Doc, Doc][] = fields.map((field) => [field.name, field.value]);
        return atom(F.dict(entries, [wrap(expression(base), ATOM)]));
    }
    return atom(
        F.construct(
            name,
            fields.map((field) => [field.name, field.value]),
        ),
    );
}

function array_expression(node: Node): Expr {
    const items = node.namedChildren.filter((child) => !is_comment(child));
    const [item, count] = items;
    if (node.hasChildOfType(';') && item && count) {
        return F.repeat(expression(item).doc, expression(count));
    }
    return atom(F.list(items.map((child) => expression(child).doc)));
}

function range_parts(node: Node): { start: Doc | null; end: Doc | null } {
    const children = node.children;
    const operator_index = children.findIndex((child) => child.type === '..' || child.type === '..=');
    const start = children.slice(0, operator_index).find((child) => child.isNamed);
    const end = children.slice(operator_index + 1).find((child) => child.isNamed);
    const inclusive = children[operator_index]?.type === '..=';
    return {
        start: start ? expression(start).doc : null,
        end: end ? concat(expression(end).doc, inclusive ? ' + 1' : '') : null,
    };
}

function slice_doc(node: Node, separator: string): Doc {
    const { start, end } = range_parts(node);
    return concat(start ?? '', separator, end ?? '');
}

function closure_expression(node: Node): Expr {
    const parameter_nodes = closure_parameters(node);
    const parameters = parameter_nodes.map(closure_parameter_doc);
    const body = node.childForFieldName('body');
    if (!body) return atom(raw(node));
    const is_async = node.hasChildOfType('async');
    const value = simple_value(body);
    if (value) return F.lambda(parameters, wrap(value, LAMBDA), is_async);
    return F.lambda(parameters, docs_of(expression_statements(body, RETURN)), is_async);
}

function single_expression(node: Node): Node | undefined {
    if (node.type === 'expression_statement') return node.namedChildren[0] && single_expression(node.namedChildren[0]);
    if (node.type !== 'block') return BLOCK_LIKE.has(node.type) || node.type === 'return_expression' ? undefined : node;
    const statements = node.namedChildren.filter((child) => !is_comment(child));
    if (statements.length !== 1 || find_tail_index(statements) !== 0 || !statements[0]) return undefined;
    return single_expression(statements[0]);
}

function sole_tail(node: Node): Node {
    if (node.type !== 'block') return node;
    const statements = node.namedChildren.filter((child) => !is_comment(child));
    const [only] = statements;
    if (statements.length !== 1 || !only || find_tail_index(statements) !== 0) return node;
    return sole_tail(only.type === 'expression_statement' ? (only.namedChildren[0] ?? only) : only);
}

function simple_value(node: Node): Expr | undefined {
    const single = single_expression(node);
    if (single) {
        const error = error_value(single);
        if (error || (single.type === 'macro_invocation' && RAISING_MACROS.has(macro_short_name(single))))
            return undefined;
        const wrapped = wrapped_value(single);
        if (wrapped && BLOCK_LIKE.has(wrapped.type)) return inline_value(wrapped);
        return expression(single);
    }
    return inline_value(sole_tail(node));
}

function inline_value(node: Node): Expr | undefined {
    if (node.type === 'if_expression') return inline_if(node);
    if (node.type === 'match_expression') return match_ternary(node);
    return undefined;
}

function inline_if(node: Node): Expr | undefined {
    const test = node.childForFieldName('condition');
    const consequence = node.childForFieldName('consequence');
    const alternative = node.childForFieldName('alternative')?.namedChildren[0];
    if (!test || test.type === 'let_condition' || test.type === 'let_chain' || !consequence || !alternative)
        return undefined;
    const yes = simple_value(consequence);
    const no = alternative.type === 'if_expression' ? inline_if(alternative) : simple_value(alternative);
    if (!yes || !no) return undefined;
    return short_ternary(yes, expression(test), no);
}

function match_ternary(node: Node): Expr | undefined {
    const arms = (node.childForFieldName('body')?.namedChildren ?? []).filter((arm) => arm.type === 'match_arm');
    const [first, second] = arms;
    if (arms.length !== 2 || !first || !second) return undefined;
    const first_parts = arm_parts(first);
    const second_parts = arm_parts(second);
    if (first_parts.guard || second_parts.guard || first_parts.pattern?.type === '_') return undefined;
    if (second_parts.pattern?.type !== '_' && !(second_parts.pattern && is_binding_free(second_parts.pattern)))
        return undefined;
    const first_value = first.childForFieldName('value');
    const second_value = second.childForFieldName('value');
    const yes = first_value && simple_value(first_value);
    const no = second_value && simple_value(second_value);
    if (!yes || !no) return undefined;
    const subject = wrap(expression_or_raw(node.childForFieldName('value')), ATOM);
    const test = pattern_test(subject, first_parts.pattern);
    if (!test) return undefined;
    return short_ternary(yes, test, no);
}

function macro_short_name(node: Node): string {
    const name = node.childForFieldName('macro')?.text ?? '';
    return name.split('::').at(-1) ?? name;
}

function macro_expression(node: Node): Expr {
    const name = node.childForFieldName('macro')?.text ?? '';
    const short_name = macro_short_name(node);
    const name_doc = name.replaceAll('::', F.module_separator);
    const token_tree = node.namedChildren.find((child) => child.type === 'token_tree');
    if (!token_tree) return atom(raw(node));
    if (short_name === 'json') return atom(json_value(token_tree.children.slice(1, -1)));
    if (short_name === 'props') return props_expression(token_tree) ?? atom(raw(node));
    if (short_name === 'matches') return matches_expression(token_tree) ?? atom(raw(node));
    const parsed = parse_macro_arguments(token_tree);
    if (!parsed) return atom(raw(node));
    if (parsed.kind === 'fields') return atom(call_doc(name_doc, parsed.docs));
    if (short_name === 'vec') {
        const [item, count] = parsed.nodes;
        if (parsed.repeat && item && count) return F.repeat(expression(item).doc, expression(count));
        return atom(F.list(parsed.nodes.map((arg) => expression(arg).doc)));
    }
    const args = with_format_string(parsed.nodes, FORMAT_STRING_POSITION[short_name]);
    if ((short_name === 'format' || short_name === 'format_args') && args[0] !== undefined) return atom(args[0]);
    if (short_name === 'assert' && args[0] !== undefined)
        return { doc: F.assert(args[0], args.length > 1 ? join(', ', args.slice(1)) : null), precedence: LAMBDA };
    if ((short_name === 'assert_eq' || short_name === 'assert_ne') && args[0] !== undefined && args[1] !== undefined) {
        const operator = short_name === 'assert_eq' ? F.equals : F.not_equals;
        const message = args.length > 2 ? join(', ', args.slice(2)) : null;
        return { doc: F.assert(concat(args[0], ` ${operator} `, args[1]), message), precedence: LAMBDA };
    }
    if (PRINTING_MACROS.has(short_name)) return atom(F.print(args));
    if (RAISING_MACROS.has(short_name)) return { doc: F.raise(call_doc(short_name, args)), precedence: LAMBDA };
    return atom(call_doc(name_doc, args));
}

function props_expression(token_tree: Node): Expr | undefined {
    const parts = split_tokens(token_tree.children.slice(1, -1), ',');
    const entries: [Doc, Doc][] = [];
    for (const part of parts) {
        if (part.length === 0) continue;
        const arrow = part.findIndex((token) => token.type === '=>');
        if (arrow < 0) {
            const name = tokens_text(part).trim();
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return undefined;
            entries.push([`"${name}"`, F.variable(name)]);
            continue;
        }
        const key = tokens_text(part.slice(0, arrow)).trim();
        const value_text = tokens_text(part.slice(arrow + 1)).trim();
        const parsed = settings.parse(`fn __m() { (${value_text}); }`);
        const paren = parsed.descendantsOfType('parenthesized_expression')[0];
        const value = paren?.namedChildren.find((child) => !is_comment(child));
        if (parsed.hasError || !value) return undefined;
        entries.push([key.startsWith('"') ? key : `"${key}"`, expression(value).doc]);
    }
    return atom(F.dict(entries));
}

function matches_expression(token_tree: Node): Expr | undefined {
    const [value, pattern] = split_tokens(token_tree.children.slice(1, -1), ',', 2);
    if (!value || !pattern) return undefined;
    const parsed = settings.parse(`fn __m() { match ${tokens_text(value)} { ${tokens_text(pattern)} => () } }`);
    const match = parsed.firstDescendantOfType('match_expression');
    const arm = parsed.firstDescendantOfType('match_arm');
    if (parsed.hasError || !match || !arm) return undefined;
    const parts = arm_parts(arm);
    const guard = parts.guard ? concat(F.name === 'python' ? ' if ' : ' && ', condition(parts.guard).doc) : '';
    const subject = wrap(expression_or_raw(match.childForFieldName('value')), ATOM);
    return { doc: concat(subject, ' matches ', pattern_doc(parts.pattern), guard), precedence: COMPARE };
}

function macro_arguments(token_tree: Node): Doc[] {
    const parsed = parse_macro_arguments(token_tree);
    if (!parsed) return [macro_inner_text(token_tree)];
    if (parsed.kind === 'fields') return parsed.docs;
    return parsed.nodes.map(argument_doc);
}

type ParsedArguments = { kind: 'arguments'; nodes: Node[]; repeat: boolean } | { kind: 'fields'; docs: Doc[] };

function parse_macro_arguments(token_tree: Node): ParsedArguments | undefined {
    const inner = macro_inner_text(token_tree);
    if (inner.trim() === '') return { kind: 'arguments', nodes: [], repeat: false };
    const with_fields = target_with_fields(token_tree);
    if (with_fields) return with_fields;
    const as_call = settings.parse(`fn __m() { __m(${inner}); }`);
    const call_arguments = as_call.firstDescendantOfType('arguments');
    if (!as_call.hasError && call_arguments) {
        return {
            kind: 'arguments',
            nodes: call_arguments.namedChildren.filter((child) => !is_comment(child)),
            repeat: false,
        };
    }
    const as_array = settings.parse(`fn __m() { [${inner}]; }`);
    const array = as_array.firstDescendantOfType('array_expression');
    if (!as_array.hasError && array) {
        return {
            kind: 'arguments',
            nodes: array.namedChildren,
            repeat: array.hasChildOfType(';'),
        };
    }
    const fields = field_arguments(inner);
    return fields ? { kind: 'fields', docs: fields } : undefined;
}

/** `name, count: n + 1` as named arguments (`name=name, count=n + 1`). */
function field_arguments(inner: string): Doc[] | undefined {
    const as_struct = settings.parse(`fn __m() { __S { ${inner} }; }`);
    const struct = as_struct.firstDescendantOfType('struct_expression');
    if (as_struct.hasError || !struct) return undefined;
    return (struct.childForFieldName('body')?.namedChildren ?? []).flatMap((field) => {
        if (field.type === 'shorthand_field_initializer') return [F.named_argument(field.text, F.variable(field.text))];
        if (field.type !== 'field_initializer') return [];
        return [F.named_argument(field_text(field, 'field'), expression_or_raw(field.childForFieldName('value')).doc)];
    });
}

/**
 * `update!(user { name })` and `update!(User::query().filter(...) { name })`: an expression followed
 * by fields to set. Reads as `update(user, name=name)`. `User { name }` is a struct literal instead.
 */
function target_with_fields(token_tree: Node): ParsedArguments | undefined {
    const tokens = token_tree.children.slice(1, -1);
    const fields = tokens.at(-1);
    if (tokens.length < 2 || fields?.type !== 'token_tree' || fields.children[0]?.type !== '{') return undefined;
    const target_text = tokens_text(tokens.slice(0, -1));
    if (/^[\w:]+$/.test(target_text) && is_type_name(target_text.split('::').at(-1) ?? '')) return undefined;
    const parsed = settings.parse(`fn __m() { __m(${target_text}); }`);
    const target = parsed.firstDescendantOfType('arguments')?.namedChildren.filter((child) => !is_comment(child));
    const field_docs = field_arguments(macro_inner_text(fields));
    if (parsed.hasError || target?.length !== 1 || !target[0] || !field_docs) return undefined;
    return { kind: 'fields', docs: [expression(target[0]).doc, ...field_docs] };
}

function macro_inner_text(token_tree: Node): string {
    const start = token_tree.startIndex;
    const tokens = token_tree.children.slice(1, -1);
    let text = '';
    let cursor = tokens[0]?.startIndex ?? start;
    let previous: Node | undefined;
    for (const token of tokens) {
        const is_sigil =
            (token.type === '%' || token.type === '?') && (!previous || ['=', ',', '('].includes(previous.type));
        text += token_tree.text.slice(cursor - start, token.startIndex - start);
        if (!is_sigil) text += token.text;
        cursor = token.endIndex;
        previous = token;
    }
    return text;
}

function with_format_string(args: Node[], position: number | undefined): Doc[] {
    const format = position === undefined ? undefined : args[position];
    if (position === undefined || format?.type !== 'string_literal') return args.map(argument_doc);
    const named = new Map<string, Node>();
    const positional: Node[] = [];
    for (const arg of args.slice(position + 1)) {
        const left = arg.childForFieldName('left');
        const right = arg.childForFieldName('right');
        if (arg.type === 'assignment_expression' && left && right) named.set(left.text, right);
        else positional.push(arg);
    }
    return [...args.slice(0, position).map(argument_doc), format_string(format.text, positional, named)];
}

function format_string(literal: string, positional: Node[], named: Map<string, Node>): Doc {
    let next_positional = 0;
    const value_of = (node: Node | undefined): Doc => (node ? expression(node).doc : '?');
    const parts: FormatPart[] = [];
    const body = literal.slice(1, -1);
    let last = 0;
    for (const match of body.matchAll(/\{\{|\}\}|\{([^{}]*)\}/g)) {
        const index = match.index ?? 0;
        if (index > last) parts.push({ text: body.slice(last, index) });
        last = index + match[0].length;
        const placeholder = match[1];
        if (placeholder === undefined) {
            parts.push({ text: match[0][0] as string });
            continue;
        }
        const [argument = '', spec] = placeholder.split(/:(.*)/s);
        let value: Doc;
        if (argument === '') value = value_of(positional[next_positional++]);
        else if (/^\d+$/.test(argument)) value = value_of(positional[Number(argument)]);
        else value = named.has(argument) ? value_of(named.get(argument)) : F.variable(argument);
        const debug = spec === '?' || spec === '#?';
        parts.push({ value, spec: debug || spec === '' ? undefined : spec, debug });
    }
    if (last < body.length) parts.push({ text: body.slice(last) });
    return F.format_string(parts);
}

function json_value(tokens: Node[]): Doc {
    const [first] = tokens;
    if (!first) return F.none;
    if (tokens.length === 1 && first.type === 'token_tree') {
        const open = first.children[0]?.type;
        const parts = split_tokens(first.children.slice(1, -1), ',');
        if (open === '{') {
            const entries = parts.map((part): [Doc, Doc] => {
                const [key, value] = split_tokens(part, ':', 2);
                return [tokens_text(key ?? []), json_value(value ?? [])];
            });
            return F.dict(entries);
        }
        if (open === '[') return F.list(parts.map(json_value));
    }
    if (tokens.length === 1 && first.type === 'identifier' && first.text === 'null') return F.none;
    const text = tokens_text(tokens);
    const parsed = settings.parse(`fn __m() { __m(${text}); }`);
    const arg = parsed.firstDescendantOfType('arguments')?.namedChildren[0];
    if (parsed.hasError || !arg) return text;
    return expression(arg).doc;
}

function split_tokens(tokens: Node[], separator: string, limit = Infinity): Node[][] {
    const parts: Node[][] = [[]];
    for (const token of tokens) {
        if (token.type === separator && parts.length < limit) parts.push([]);
        else parts.at(-1)?.push(token);
    }
    return parts.filter((part) => part.length > 0);
}

function tokens_text(tokens: Node[]): string {
    const first = tokens[0];
    const last = tokens.at(-1);
    if (!first || !last) return '';
    let root: Node = first;
    while (root.parent) root = root.parent;
    return root.text.slice(first.startIndex, last.endIndex);
}

function raw(node: Node): string {
    const column = node.startPosition.column;
    return node.text
        .split('\n')
        .map((text, index) => (index === 0 ? text : text.replace(new RegExp(`^ {0,${column}}`), '')))
        .join('\n');
}
