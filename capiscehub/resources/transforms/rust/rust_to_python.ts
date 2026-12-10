import type { Node } from '../tree';
import type { RenderedFile, RenderedItem } from '../types';
import {
    bracketed,
    concat,
    ends_with_brackets,
    type Doc,
    flat_text,
    flat,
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
import { collect_uses, is_type_name, path_doc, type_doc } from './rust_types';

export type RustOptions = {
    /** Target line width before groups break across lines. */
    width: number;
    /** Extra zero-argument methods to drop as noise (in addition to `clone`, `unwrap`, `into`, ...). */
    drop_methods: string[];
    /** Show `name: type` for function parameters; `false` shows only the names. */
    parameter_types: boolean;
};

export const DEFAULT_RUST_OPTIONS: RustOptions = { width: 80, drop_methods: [], parameter_types: true };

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
type Expr = { doc: Doc; precedence: number; chain?: Chain };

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

const LAMBDA = 0;
const TERNARY = 1;
const OR = 2;
const AND = 3;
const NOT = 4;
const COMPARE = 5;
const UNARY = 12;
const ATOM = 16;
const BINARY: Record<string, [string, number]> = {
    '||': ['or', OR],
    '&&': ['and', AND],
    '==': ['==', COMPARE],
    '!=': ['!=', COMPARE],
    '<': ['<', COMPARE],
    '>': ['>', COMPARE],
    '<=': ['<=', COMPARE],
    '>=': ['>=', COMPARE],
    '|': ['|', 6],
    '^': ['^', 7],
    '&': ['&', 8],
    '<<': ['<<', 9],
    '>>': ['>>', 9],
    '+': ['+', 10],
    '-': ['-', 10],
    '*': ['*', 11],
    '/': ['/', 11],
    '%': ['%', 11],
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

export function render_rust(root: Node, with_settings: RustSettings): RenderedFile {
    settings = with_settings;
    dropped_methods = new Set([...DROPPED_METHODS, ...settings.options.drop_methods]);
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

function item_regions(nodes: Node[]): Map<number, number> {
    const regions = new Map<number, number>();
    for (const [index, node] of nodes.entries()) {
        if (!ITEM_TYPES.has(node.type)) continue;
        let start = index;
        while (is_item_prefix(nodes[start - 1])) start--;
        regions.set(start, index);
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
        start_line: first.startPosition.row + 1,
        end_line: end_row(item) + 1,
        parent: null,
    });
    return id;
}

function with_parents(all: RenderedItem[]): RenderedItem[] {
    return all.map((item) => {
        const containing = all.filter(
            (other) => other.id !== item.id && other.start_line <= item.start_line && other.end_line >= item.end_line,
        );
        const parent = containing.sort((a, b) => a.end_line - a.start_line - (b.end_line - b.start_line))[0];
        return { ...item, parent: parent?.id ?? null };
    });
}

function atom(doc: Doc): Expr {
    return { doc, precedence: ATOM };
}

function wrap(expr: Expr, minimum: number): Doc {
    return expr.precedence < minimum ? concat('(', expr.doc, ')') : expr.doc;
}

function code(node: Node, doc: Doc): Statement {
    return { doc: concat(mark(node.startPosition.row + 1), doc), code: true };
}

function with_body(header: Doc, statements: Statement[]): Doc {
    const lines = statements.some((statement) => statement.code)
        ? statements
        : [...statements, { doc: 'pass', code: true }];
    return concat(
        header,
        indent(
            hardline,
            join(
                hardline,
                lines.map((statement) => statement.doc),
            ),
        ),
    );
}

function call_doc(callee: Doc, args: Doc[]): Doc {
    return concat(callee, argument_list(args));
}

function argument_list(docs: Doc[]): Doc {
    const [only] = docs;
    if (docs.length !== 1 || only === undefined) return bracketed('(', docs, ')');
    if (ends_with_brackets(only)) return concat('(', only, ')');
    if (has_hardline(only)) return concat('(', only, hardline, ')');
    return concat('(', flat(only), ')');
}

function arguments_doc(args: Node[]): Doc {
    return argument_list(args.map(argument_doc));
}

function field_text(node: Node, field: string): string {
    return node.childForFieldName(field)?.text ?? '';
}

function is_comment(node: Node): boolean {
    return node.type === 'line_comment' || node.type === 'block_comment';
}

function end_row(node: Node): number {
    const { row, column } = node.endPosition;
    return column === 0 && row > node.startPosition.row ? row - 1 : row;
}

function block_statements(nodes: Node[], mode: Mode): Statement[] {
    const tail_index = find_tail_index(nodes);
    const regions = item_regions(nodes);
    const statements: Statement[] = [];
    let decorators: Statement[] = [];
    let previous: Node | undefined;
    let open: { id: number; from: number; end_index: number } | undefined;
    for (const [index, node] of nodes.entries()) {
        const region_end = regions.get(index);
        if (region_end !== undefined && !open) {
            const item = nodes[region_end] as Node;
            open = { id: register_item(node, item), from: statements.length, end_index: region_end };
        }
        const last = statements.at(-1);
        if (previous && is_comment(node) && node.startPosition.row === end_row(previous) && last) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(node)));
            previous = node;
            continue;
        }
        if (previous && node.startPosition.row > end_row(previous) + 1 && last && last.doc !== '') {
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
        if (node.type === 'expression_statement') return node.children.at(-1)?.type === ';' ? -1 : index;
        if (NOT_EXPRESSIONS.has(node.type) || node.type.endsWith('_item') || node.type.endsWith('_declaration'))
            return -1;
        return index;
    }
    return -1;
}

function item_statements(node: Node): Statement[] {
    return with_statement_handler(node, () => builtin_item_statements(node));
}

function with_statement_handler(node: Node, builtin: () => Statement[]): Statement[] {
    const handler = settings.handlers.statements?.[node.type];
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
                    with_body(
                        `${visibility_prefix(node)}mod ${field_text(node, 'name')}:`,
                        block_statements(body.namedChildren, PLAIN),
                    ),
                ),
            ];
        }
        case 'function_item':
        case 'function_signature_item':
            return [code(node, function_doc(node))];
        case 'impl_item': {
            const trait = node.childForFieldName('trait');
            const self_type = type_doc(node.childForFieldName('type'));
            const header = trait
                ? concat('impl ', type_doc(trait), ' for ', self_type, ':')
                : concat('impl ', self_type, ':');
            return [
                code(
                    node,
                    with_body(header, block_statements(node.childForFieldName('body')?.namedChildren ?? [], PLAIN)),
                ),
            ];
        }
        case 'trait_item': {
            const body = node.childForFieldName('body')?.namedChildren ?? [];
            return [
                code(
                    node,
                    with_body(
                        `${visibility_prefix(node)}trait ${field_text(node, 'name')}:`,
                        block_statements(body, PLAIN),
                    ),
                ),
            ];
        }
        case 'struct_item':
        case 'union_item':
            return [
                code(
                    node,
                    with_body(
                        `${visibility_prefix(node)}class ${field_text(node, 'name')}:`,
                        field_statements(node.childForFieldName('body')),
                    ),
                ),
            ];
        case 'enum_item':
            return [code(node, enum_doc(node))];
        case 'const_item':
        case 'static_item': {
            const value = node.childForFieldName('value');
            const type = node.childForFieldName('type');
            const name = visibility_prefix(node) + field_text(node, 'name');
            if (value && is_obvious_type(type, value)) return [code(node, concat(name, ' = ', expression(value).doc))];
            const declared = concat(name, ': ', type_doc(type));
            return [code(node, value ? concat(declared, ' = ', expression(value).doc) : declared)];
        }
        case 'type_item':
            return [
                code(
                    node,
                    concat(
                        visibility_prefix(node),
                        field_text(node, 'name'),
                        ' = ',
                        type_doc(node.childForFieldName('type')),
                    ),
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
    if (node.type === 'line_comment') return '# ' + node.text.trimEnd().replace(/^\/\/[/!]?\s?/, '');
    const body = node.text.replace(/^\/\*[*!]?/, '').replace(/\*\/$/, '');
    return body
        .split('\n')
        .map((text) => text.replace(/^\s*\*?\s?/, ''))
        .filter((text, index, all) => text !== '' || (index > 0 && index < all.length - 1))
        .map((text) => '# ' + text)
        .join('\n');
}

function visibility_prefix(node: Node): string {
    const visibility = node.namedChildren.find((child) => child.type === 'visibility_modifier');
    return visibility ? `${visibility.text} ` : '';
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
    const shown = name.replaceAll('::', '.');
    const decorator: Doc = concat('@', type_ref(shown, name, 'attribute'));
    if (!args) return decorator;
    return call_doc(decorator, macro_arguments(args));
}

function function_doc(node: Node): Doc {
    const visibility = visibility_prefix(node);
    const is_async = node.children.some((child) => child.type === 'function_modifiers' && child.text.includes('async'));
    const parameters = (node.childForFieldName('parameters')?.namedChildren ?? [])
        .filter((parameter) => parameter.type !== 'attribute_item' && !is_comment(parameter))
        .map(parameter_doc);
    const return_type = node.childForFieldName('return_type');
    const header = group(
        `${visibility}${is_async ? 'async fn ' : 'fn '}`,
        field_text(node, 'name'),
        bracketed('(', parameters, ')'),
        return_type ? concat(' -> ', type_doc(return_type)) : '',
        ':',
    );
    const body = node.childForFieldName('body');
    if (!body) return concat(header, ' ...');
    return with_body(header, block_statements(body.namedChildren, return_type ? RETURN : PLAIN));
}

function parameter_doc(parameter: Node): Doc {
    if (parameter.type === 'self_parameter') return 'self';
    if (parameter.type === 'variadic_parameter') return '*args';
    if (parameter.type !== 'parameter') return pattern_doc(parameter);
    const type = parameter.childForFieldName('type');
    const pattern = pattern_doc(parameter.childForFieldName('pattern'));
    return type && settings.options.parameter_types ? concat(pattern, ': ', type_doc(type)) : pattern;
}

function field_statements(body: Node | null): Statement[] {
    if (!body) return [];
    if (body.type === 'ordered_field_declaration_list') {
        return tuple_field_types(body).map((type, index) => ({ doc: concat(`_${index}: `, type), code: true }));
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
            statements.push(
                code(field, concat(field_text(field, 'name'), ': ', type_doc(field.childForFieldName('type')))),
            );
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
    return with_body(`${visibility_prefix(node)}enum ${field_text(node, 'name')}:`, statements);
}

function variant_doc(variant: Node): Doc {
    const name = field_text(variant, 'name');
    const body = variant.childForFieldName('body');
    const value = variant.childForFieldName('value');
    if (value) return concat(name, ' = ', expression(value).doc);
    if (body?.type === 'ordered_field_declaration_list') return call_doc(name, tuple_field_types(body));
    if (body?.type === 'field_declaration_list') {
        const fields = body.namedChildren.filter((field) => field.type === 'field_declaration');
        return call_doc(
            name,
            fields.map((field) => concat(field_text(field, 'name'), ': ', type_doc(field.childForFieldName('type')))),
        );
    }
    return name;
}

function let_statements(node: Node): Statement[] {
    const pattern = node.childForFieldName('pattern');
    const value = node.childForFieldName('value');
    const otherwise = node.childForFieldName('alternative');
    const type = node.childForFieldName('type');
    const target = pattern_doc(pattern);
    const declared = type && !is_obvious_type(type, value) ? concat(target, ': ', type_doc(type)) : target;
    if (!value) return [code(node, type ? declared : concat(target, ' = None'))];
    if (otherwise) return let_else_statements(node, pattern, value, otherwise);
    const inline = inline_value(value);
    if (BLOCK_LIKE.has(value.type) && !inline) return expression_statements(value, { kind: 'assign', target });
    return [code(node, concat(declared, ' = ', (inline ?? expression(value)).doc))];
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

function guarded_binding(pattern: Node | null): { binding: string; test: string } | undefined {
    if (pattern?.type !== 'tuple_struct_pattern') return undefined;
    const variant = field_text(pattern, 'type');
    const inner = pattern.namedChildren.filter((child) => child.type !== 'identifier' || child.text !== variant);
    const [only] = inner;
    const name = only?.type === 'mut_pattern' ? only.namedChildren.at(-1) : only;
    if (inner.length !== 1 || name?.type !== 'identifier') return undefined;
    const tests: Record<string, string> = { Some: ' is None:', Ok: ' is an error:', Err: ' is not an error:' };
    const test = tests[variant];
    return test ? { binding: name.text, test } : undefined;
}

function let_else_statements(node: Node, pattern: Node | null, value: Node, otherwise: Node): Statement[] {
    const guarded = guarded_binding(pattern);
    if (guarded) {
        const body = block_statements(otherwise.namedChildren, PLAIN);
        const rhs = expression(value).doc;
        const guard = code(otherwise, with_body(concat('if ', guarded.binding, guarded.test), body));
        if (flat_text(rhs) === guarded.binding) return [guard];
        return [code(node, concat(guarded.binding, ' = ', rhs)), guard];
    }
    const header = concat('let ', pattern_doc(pattern), ' = ', expression(value).doc, ' else:');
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
            return if_statements(node, mode, 'if');
        case 'match_expression':
            return [code(node, match_doc(node, mode))];
        case 'for_expression':
            return [code(node, for_doc(node))];
        case 'while_expression': {
            const header = concat('while ', flat(condition(node.childForFieldName('condition')).doc), ':');
            return [code(node, with_body(header, body_of(node.childForFieldName('body'), PLAIN)))];
        }
        case 'loop_expression':
            return [code(node, with_body('while True:', body_of(node.childForFieldName('body'), PLAIN)))];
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
    if (mode.kind === 'return' && error) return [code(node, concat('raise ', expression(error).doc))];
    return [code(node, with_mode(mode, expression(node)))];
}

function with_mode(mode: Mode, expr: Expr): Doc {
    if (mode.kind === 'return') return concat('return ', expr.doc);
    if (mode.kind === 'assign') return concat(mode.target, ' = ', expr.doc);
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
    return value?.type === 'unit_expression' && node.childForFieldName('function')?.text === 'Ok';
}

function wrapped_value(node: Node): Node | undefined {
    if (node.type !== 'call_expression') return undefined;
    const name = node.childForFieldName('function')?.text;
    const args = arguments_of(node);
    return (name === 'Ok' || name === 'Some') && args.length === 1 ? args[0] : undefined;
}

function error_value(node: Node): Node | undefined {
    if (node.type !== 'call_expression' || node.childForFieldName('function')?.text !== 'Err') return undefined;
    const args = arguments_of(node);
    return args.length === 1 ? args[0] : undefined;
}

function arguments_of(node: Node): Node[] {
    return (node.childForFieldName('arguments')?.namedChildren ?? []).filter((arg) => !is_comment(arg));
}

function if_statements(node: Node, mode: Mode, keyword: string): Statement[] {
    const header = concat(keyword, ' ', flat(condition(node.childForFieldName('condition')).doc), ':');
    const statements = [code(node, with_body(header, body_of(node.childForFieldName('consequence'), mode)))];
    const alternative = node.childForFieldName('alternative')?.namedChildren[0];
    if (!alternative) return statements;
    if (alternative.type === 'if_expression') return [...statements, ...if_statements(alternative, mode, 'elif')];
    return [...statements, code(alternative, with_body('else:', body_of(alternative, mode)))];
}

function match_doc(node: Node, mode: Mode): Doc {
    const arms: Statement[] = [];
    for (const arm of node.childForFieldName('body')?.namedChildren ?? []) {
        if (is_comment(arm)) arms.push({ doc: comment_text(arm), code: false });
        if (arm.type !== 'match_arm') continue;
        const { pattern, guard } = arm_parts(arm);
        const guard_doc = guard ? concat(' if ', condition(guard).doc) : '';
        const value = arm.childForFieldName('value');
        const header = group('case ', pattern_doc(pattern), guard_doc, ':');
        arms.push(code(arm, with_body(header, value ? expression_statements(value, mode) : [])));
    }
    return with_body(group('match ', expression_or_raw(node.childForFieldName('value')).doc, ':'), arms);
}

function arm_parts(arm: Node): { pattern: Node | null; guard: Node | null } {
    const match_pattern = arm.childForFieldName('pattern');
    const guard = match_pattern?.childForFieldName('condition') ?? null;
    const pattern = match_pattern?.children.find((child) => child.id !== guard?.id && child.type !== 'if') ?? null;
    return { pattern, guard };
}

function for_doc(node: Node): Doc {
    const value = node.childForFieldName('value');
    const iterable = value?.type === 'range_expression' ? range_call(value) : expression_or_raw(value).doc;
    const header = group('for ', pattern_doc(node.childForFieldName('pattern')), ' in ', iterable, ':');
    return with_body(header, body_of(node.childForFieldName('body'), PLAIN));
}

function range_call(node: Node): Doc {
    const [start, end] = node.namedChildren;
    if (!start || !end) return raw(node);
    const inclusive = node.children.some((child) => child.type === '..=');
    const end_doc = inclusive ? concat(expression(end).doc, ' + 1') : expression(end).doc;
    return call_doc('range', [expression(start).doc, end_doc]);
}

function condition(node: Node | null): Expr {
    if (!node) return atom('');
    if (node.type === 'let_chain') {
        return {
            doc: join(
                ' and ',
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
    if (pattern.text === 'None') return { doc: concat(subject, ' is None'), precedence: COMPARE };
    if (pattern.text === 'Some(_)') return { doc: concat(subject, ' is not None'), precedence: COMPARE };
    if (pattern.text === 'true') return { doc: subject, precedence: ATOM };
    if (pattern.text === 'false') return { doc: concat('not ', subject), precedence: NOT };
    if (pattern.type === 'tuple_struct_pattern' || pattern.type === '_') return undefined;
    if (pattern.type === 'or_pattern') {
        return {
            doc: concat(subject, ' in (', join(', ', pattern.namedChildren.map(pattern_doc)), ')'),
            precedence: COMPARE,
        };
    }
    return { doc: concat(subject, ' == ', pattern_doc(pattern)), precedence: COMPARE };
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
            return is_type_name(node.text) ? type_ref(node.text, node.text) : node.text;
        case '_':
            return '_';
        case 'mut_pattern':
        case 'ref_pattern':
        case 'reference_pattern':
            return pattern_doc(node.namedChildren.at(-1));
        case 'boolean_literal':
            return node.text === 'true' ? 'True' : 'False';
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
            return bracketed(
                '(',
                node.children.filter((child) => !['(', ')', ','].includes(child.type)).map(pattern_doc),
                ')',
            );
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
    return concat(name, '=', pattern ? pattern_doc(pattern) : name);
}

function expression_or_raw(node: Node | null): Expr {
    return node ? expression(node) : atom('');
}

function expression(node: Node): Expr {
    const handler = settings.handlers.expressions?.[node.type];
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
            return atom(is_type_name(node.text) ? type_ref(node.text, node.text) : node.text);
        case 'field_identifier':
        case 'self':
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
            return atom(node.text === 'true' ? 'True' : 'False');
        case 'unit_expression':
            return atom('None');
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
            return chained(value_node, expression(value_node), '.' + field_text(node, 'field'), false);
        }
        case 'call_expression':
            return call_expression(node);
        case 'struct_expression':
            return struct_expression(node);
        case 'tuple_expression': {
            const items = node.namedChildren
                .filter((child) => !is_comment(child))
                .map((child) => expression(child).doc);
            if (items.length === 1 && items[0] !== undefined) return atom(concat('(', items[0], ',)'));
            return atom(bracketed('(', items, ')'));
        }
        case 'array_expression':
            return array_expression(node);
        case 'index_expression': {
            const [value, index] = node.namedChildren;
            if (!value || !index) return atom(raw(node));
            const index_doc = index.type === 'range_expression' ? slice_doc(index, ':') : expression(index).doc;
            return atom(concat(wrap(expression(value), ATOM), '[', index_doc, ']'));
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
    const operator = node.children[0]?.text;
    const operand_node = node.namedChildren.at(-1) ?? null;
    if (operator === '!' && operand_node?.type === 'call_expression') {
        const callee = operand_node.childForFieldName('function');
        const receiver = callee?.childForFieldName('value');
        const method = callee?.type === 'field_expression' ? field_text(callee, 'field') : '';
        if (receiver && (method === 'is_some' || method === 'is_none')) {
            const test = method === 'is_some' ? ' is None' : ' is not None';
            return { doc: concat(wrap(expression(receiver), ATOM), test), precedence: COMPARE };
        }
    }
    const operand = expression_or_raw(operand_node);
    if (operator === '!') return { doc: concat('not ', wrap(operand, NOT)), precedence: NOT };
    if (operator === '*') return operand;
    return { doc: concat(operator ?? '', wrap(operand, UNARY)), precedence: UNARY };
}

function binary_expression(node: Node): Expr {
    const source_operator = node.childForFieldName('operator')?.text ?? '';
    const [operator, precedence] = BINARY[source_operator] ?? [source_operator, COMPARE];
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
    if (node.type !== 'binary_expression' || node.childForFieldName('operator')?.text !== operator) return [node];
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    return [...(left ? flatten_operands(left, operator) : []), ...(right ? [right] : [])];
}

function return_doc(node: Node): Doc {
    const value = node.namedChildren[0];
    if (!value || is_unit_value(value)) return 'return';
    const error = error_value(value);
    if (error) return concat('raise ', expression(error).doc);
    return concat('return ', (inline_value(value) ?? expression(value)).doc);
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

function method_call(node: Node, receiver: Node, method: string, args: Node[], generics: Doc): Expr {
    const [first, second] = args;
    if (args.length === 0 && dropped_methods.has(method)) return expression(receiver);
    if (method === 'expect') return expression(receiver);
    if (method === 'to_string' && receiver.type === 'string_literal') return atom(receiver.text);
    if (ITERATOR_METHODS.has(method) && args.length === 0 && is_iterated(node)) return expression(receiver);
    if (method === 'is_some' || method === 'is_none') {
        const test = method === 'is_some' ? ' is not None' : ' is None';
        return { doc: concat(wrap(expression(receiver), ATOM), test), precedence: COMPARE };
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
        const comprehension = comprehension_expression(receiver);
        if (comprehension) return comprehension;
    }
    if ((method === 'any' || method === 'all') && first) {
        const generator = generator_parts(receiver, first);
        if (generator) return atom(concat(method, '(', generator, ')'));
    }
    const method_generics = method === 'collect' ? '' : generics;
    const link = concat('.', method, method_generics, arguments_doc(args));
    return chained(receiver, expression(receiver), link, true);
}

function is_iterated(node: Node): boolean {
    const parent = node.parent;
    if (!parent) return false;
    if (parent.type === 'for_expression') return true;
    return parent.type === 'field_expression' && parent.parent?.type === 'call_expression';
}

function argument_doc(arg: Node): Doc {
    if (arg.type !== 'assignment_expression') return expression(arg).doc;
    return concat(
        expression_or_raw(arg.childForFieldName('left')).doc,
        '=',
        expression_or_raw(arg.childForFieldName('right')).doc,
    );
}

function type_arguments(node: Node): Doc {
    const types = node.childForFieldName('type_arguments')?.namedChildren ?? [];
    if (types.length === 0) return '';
    return concat('[', join(', ', types.map(type_doc)), ']');
}

function or_expression(left: Expr, right: Expr): Expr {
    return { doc: group(wrap(left, OR), indent(line, 'or ', wrap(right, AND))), precedence: OR };
}

function try_expression(node: Node): Expr {
    const inner = node.namedChildren[0];
    const callee = inner?.type === 'call_expression' ? inner.childForFieldName('function') : null;
    const method = callee?.type === 'field_expression' ? field_text(callee, 'field') : '';
    const receiver = callee?.childForFieldName('value');
    const [error] = inner ? arguments_of(inner) : [];
    if (receiver && error && (method === 'ok_or' || method === 'ok_or_else')) {
        const raised = method === 'ok_or' ? expression(error) : zero_argument_value(error);
        if (raised)
            return {
                doc: group(wrap(expression(receiver), OR), indent(line, 'or raise ', wrap(raised, AND))),
                precedence: OR,
            };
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

function closure_parameter_name(parameter: Node): string | undefined {
    const pattern = parameter.type === 'parameter' ? parameter.childForFieldName('pattern') : parameter;
    const inner =
        pattern?.type === 'mut_pattern' || pattern?.type === 'reference_pattern'
            ? pattern.namedChildren.at(-1)
            : pattern;
    if (inner?.type === 'identifier' || inner?.type === 'tuple_pattern') return inner.text;
    return undefined;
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
            ? concat(closure.parameter, ' is not None')
            : concat('(', closure.parameter, ' := ', subject.doc, ') is not None');
    return ternary(closure.value, { doc: test, precedence: COMPARE }, fallback);
}

function short_ternary(yes: Expr, test: Expr, no: Expr): Expr | undefined {
    const is_short = (expr: Expr) => !has_hardline(expr.doc) && flat_text(expr.doc).length <= TERNARY_BRANCH_WIDTH;
    return is_short(yes) && is_short(no) ? ternary(yes, test, no) : undefined;
}

function ternary(yes: Expr, test: Expr, no: Expr): Expr {
    return {
        doc: group(wrap(yes, OR), indent(line, 'if ', wrap(test, OR), line, 'else ', wrap(no, TERNARY))),
        precedence: TERNARY,
    };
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
        const function_doc_value = expression(map_step.argument).doc;
        return atom(call_doc('list', [call_doc('map', [function_doc_value, expression(map_step.receiver).doc])]));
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
    const condition_doc = filter_test ? concat(line, 'if ', wrap(filter_test, OR)) : '';
    const body = concat(
        wrap(value, TERNARY),
        line,
        'for ',
        closure.parameter,
        ' in ',
        wrap(expression(source), OR),
        condition_doc,
    );
    return atom(group('[', indent(softline, body), softline, ']'));
}

function generator_parts(receiver: Node, predicate: Node): Doc | undefined {
    const closure = single_parameter_closure(predicate);
    if (!closure) return undefined;
    const body = concat(
        wrap(closure.value, TERNARY),
        line,
        'for ',
        closure.parameter,
        ' in ',
        wrap(expression(receiver), OR),
    );
    return group(indent(softline, body), softline);
}

function struct_expression(node: Node): Expr {
    const name = path_doc(node.childForFieldName('name'));
    const fields: { name: string; value: Doc }[] = [];
    let base: Node | undefined;
    for (const field of node.childForFieldName('body')?.namedChildren ?? []) {
        if (field.type === 'shorthand_field_initializer') fields.push({ name: field.text, value: field.text });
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
        const entries = fields.map((field) => concat(field.name, ': ', field.value));
        return atom(bracketed('{', [concat('**', wrap(expression(base), ATOM)), ...entries], '}'));
    }
    return atom(
        call_doc(
            name,
            fields.map((field) => concat(field.name, '=', field.value)),
        ),
    );
}

function array_expression(node: Node): Expr {
    const items = node.namedChildren.filter((child) => !is_comment(child));
    const [item, count] = items;
    if (node.children.some((child) => child.type === ';') && item && count) {
        return { doc: concat('[', expression(item).doc, '] * ', wrap(expression(count), 12)), precedence: 11 };
    }
    return atom(
        bracketed(
            '[',
            items.map((child) => expression(child).doc),
            ']',
        ),
    );
}

function slice_doc(node: Node, separator: string): Doc {
    const children = node.children;
    const operator_index = children.findIndex((child) => child.type === '..' || child.type === '..=');
    const start = children.slice(0, operator_index).find((child) => child.isNamed);
    const end = children.slice(operator_index + 1).find((child) => child.isNamed);
    const inclusive = children[operator_index]?.type === '..=';
    const end_doc = end ? concat(expression(end).doc, inclusive ? ' + 1' : '') : '';
    return concat(start ? expression(start).doc : '', separator, end_doc);
}

function closure_expression(node: Node): Expr {
    const parameter_nodes = closure_parameters(node);
    const parameters = join(', ', parameter_nodes.map(closure_parameter_doc));
    const [only] = parameter_nodes;
    const bare = parameter_nodes.length === 1 && only !== undefined && closure_parameter_name(only) !== undefined;
    const body = node.childForFieldName('body');
    if (!body) return atom(raw(node));
    const is_async = node.children.some((child) => child.type === 'async');
    const head = concat(is_async ? 'async ' : '', bare ? parameters : concat('(', parameters, ')'), ' =>');
    const value = simple_value(body);
    if (value) return { doc: concat(head, ' ', wrap(value, LAMBDA)), precedence: LAMBDA };
    const statements = expression_statements(body, RETURN);
    return {
        doc: concat(
            head,
            indent(
                hardline,
                join(
                    hardline,
                    statements.map((statement) => statement.doc),
                ),
            ),
        ),
        precedence: LAMBDA,
    };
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
    const name_doc = name.replaceAll('::', '.');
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
        if (parsed.repeat && item && count)
            return { doc: concat('[', expression(item).doc, '] * ', expression(count).doc), precedence: 11 };
        return atom(
            bracketed(
                '[',
                parsed.nodes.map((arg) => expression(arg).doc),
                ']',
            ),
        );
    }
    const args = with_format_string(parsed.nodes, FORMAT_STRING_POSITION[short_name]);
    if ((short_name === 'format' || short_name === 'format_args') && args[0] !== undefined) return atom(args[0]);
    if (short_name === 'assert' && args[0] !== undefined)
        return { doc: concat('assert ', join(', ', args)), precedence: LAMBDA };
    if ((short_name === 'assert_eq' || short_name === 'assert_ne') && args[0] !== undefined && args[1] !== undefined) {
        const operator = short_name === 'assert_eq' ? ' == ' : ' != ';
        return {
            doc: concat('assert ', join(', ', [concat(args[0], operator, args[1]), ...args.slice(2)])),
            precedence: LAMBDA,
        };
    }
    if (PRINTING_MACROS.has(short_name)) return atom(call_doc('print', args));
    if (RAISING_MACROS.has(short_name))
        return { doc: concat('raise ', call_doc(short_name, args)), precedence: LAMBDA };
    return atom(call_doc(name_doc, args));
}

function props_expression(token_tree: Node): Expr | undefined {
    const parts = split_tokens(token_tree.children.slice(1, -1), ',');
    const entries: Doc[] = [];
    for (const part of parts) {
        if (part.length === 0) continue;
        const arrow = part.findIndex((token) => token.type === '=>');
        if (arrow < 0) {
            const name = tokens_text(part).trim();
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return undefined;
            entries.push(concat(`"${name}": `, name));
            continue;
        }
        const key = tokens_text(part.slice(0, arrow)).trim();
        const value_text = tokens_text(part.slice(arrow + 1)).trim();
        const parsed = settings.parse(`fn __m() { (${value_text}); }`);
        const paren = parsed.descendantsOfType('parenthesized_expression')[0];
        const value = paren?.namedChildren.find((child) => !is_comment(child));
        if (parsed.hasError || !value) return undefined;
        const quoted_key = key.startsWith('"') ? key : `"${key}"`;
        entries.push(concat(quoted_key, ': ', expression(value).doc));
    }
    return atom(bracketed('{', entries, '}'));
}

function matches_expression(token_tree: Node): Expr | undefined {
    const [value, pattern] = split_tokens(token_tree.children.slice(1, -1), ',', 2);
    if (!value || !pattern) return undefined;
    const parsed = settings.parse(`fn __m() { match ${tokens_text(value)} { ${tokens_text(pattern)} => () } }`);
    const match = parsed.descendantsOfType('match_expression')[0];
    const arm = parsed.descendantsOfType('match_arm')[0];
    if (parsed.hasError || !match || !arm) return undefined;
    const parts = arm_parts(arm);
    const guard = parts.guard ? concat(' if ', condition(parts.guard).doc) : '';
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
    const as_call = settings.parse(`fn __m() { __m(${inner}); }`);
    const call_arguments = as_call.descendantsOfType('arguments')[0];
    if (!as_call.hasError && call_arguments) {
        return {
            kind: 'arguments',
            nodes: call_arguments.namedChildren.filter((child) => !is_comment(child)),
            repeat: false,
        };
    }
    const as_array = settings.parse(`fn __m() { [${inner}]; }`);
    const array = as_array.descendantsOfType('array_expression')[0];
    if (!as_array.hasError && array) {
        return {
            kind: 'arguments',
            nodes: array.namedChildren,
            repeat: array.children.some((child) => child.type === ';'),
        };
    }
    const as_struct = settings.parse(`fn __m() { __S { ${inner} }; }`);
    const struct = as_struct.descendantsOfType('struct_expression')[0];
    if (as_struct.hasError || !struct) return undefined;
    const docs = (struct.childForFieldName('body')?.namedChildren ?? []).flatMap((field) => {
        if (field.type === 'shorthand_field_initializer') return [concat(field.text, '=', field.text)];
        if (field.type !== 'field_initializer') return [];
        return [concat(field_text(field, 'field'), '=', expression_or_raw(field.childForFieldName('value')).doc)];
    });
    return { kind: 'fields', docs };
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

function format_string(literal: string, positional: Node[], named: Map<string, Node>): string {
    let next_positional = 0;
    const flat = (node: Node | undefined) => (node ? flat_text(expression(node).doc) : '?');
    const converted = literal
        .slice(1, -1)
        .replace(/\{\{|\}\}|\{([^{}]*)\}/g, (match, placeholder: string | undefined) => {
            if (placeholder === undefined) return match;
            const [argument = '', spec] = placeholder.split(/:(.*)/s);
            let value: string;
            if (argument === '') value = flat(positional[next_positional++]);
            else if (/^\d+$/.test(argument)) value = flat(positional[Number(argument)]);
            else value = named.has(argument) ? flat(named.get(argument)) : argument;
            if (spec === undefined || spec === '') return `{${value}}`;
            if (spec === '?' || spec === '#?') return `{${value}!r}`;
            return `{${value}:${spec}}`;
        });
    return `f"${converted}"`;
}

function json_value(tokens: Node[]): Doc {
    const [first] = tokens;
    if (!first) return 'None';
    if (tokens.length === 1 && first.type === 'token_tree') {
        const open = first.children[0]?.type;
        const parts = split_tokens(first.children.slice(1, -1), ',');
        if (open === '{') {
            const entries = parts.map((part) => {
                const [key, value] = split_tokens(part, ':', 2);
                return concat(tokens_text(key ?? []), ': ', json_value(value ?? []));
            });
            return bracketed('{', entries, '}');
        }
        if (open === '[') return bracketed('[', parts.map(json_value), ']');
    }
    if (tokens.length === 1 && first.type === 'identifier' && first.text === 'null') return 'None';
    const text = tokens_text(tokens);
    const parsed = settings.parse(`fn __m() { __m(${text}); }`);
    const arg = parsed.descendantsOfType('arguments')[0]?.namedChildren[0];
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
