import type { Node } from '../tree';
import type { PrintedLine, RenderedFile, RenderedItem } from '../types';
import {
    bracketed,
    bracketed_group,
    concat,
    type Doc,
    ends_with_brackets,
    flat,
    flat_length_gt,
    flat_text,
    group,
    hardline,
    has_hardline,
    if_break,
    indent,
    item_edge,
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
    type Catch,
    COMPARE,
    DEFAULT_FLAVOR,
    type Expr,
    F,
    type FlavorName,
    type FormatPart,
    type FunctionShape,
    LAMBDA,
    MULTIPLY,
    OR,
    SHIFT,
    TERNARY,
    UNARY,
    use_flavor,
    wrap,
} from '../flavor';
import { admits_none, collect_uses, is_type_name, member_type, type_doc, type_name_doc } from './typescript_types';

export type TypeScriptOptions = {
    /** Target line width before groups break across lines. */
    width: number;
    /** Show `name: type` for function parameters; `false` shows only the names. */
    parameter_types: boolean;
    /** The syntax to write pseudocode in: `python`, `typescript` or `php`. */
    flavor: FlavorName;
};

export const DEFAULT_TYPESCRIPT_OPTIONS: TypeScriptOptions = {
    width: 80,
    parameter_types: true,
    flavor: DEFAULT_FLAVOR,
};

/** The helpers a handler override receives; see `RustApi`. */
export type TypeScriptApi = {
    expression(node: Node): Doc;
    statements(node: Node): Doc[];
    type(node: Node | null): Doc;
    pattern(node: Node | null): Doc;
    options: TypeScriptOptions;
};

export type TypeScriptHandler = (node: Node, api: TypeScriptApi, fallback: () => Doc) => Doc | Doc[] | undefined | null;

export type TypeScriptHandlers = {
    statements?: Record<string, TypeScriptHandler>;
    expressions?: Record<string, TypeScriptHandler>;
};

export type TypeScriptSettings = {
    options: TypeScriptOptions;
    handlers: TypeScriptHandlers;
};

type Statement = { doc: Doc; code: boolean };
type Lambda = { parameter: Doc; value: Expr };

const BINARY: Record<string, [string | (() => string), number]> = {
    '||': [() => F.or, OR],
    '&&': [() => F.and, AND],
    '===': [() => F.equals, COMPARE],
    '==': [() => F.equals, COMPARE],
    '!==': [() => F.not_equals, COMPARE],
    '!=': [() => F.not_equals, COMPARE],
    '<': ['<', COMPARE],
    '>': ['>', COMPARE],
    '<=': ['<=', COMPARE],
    '>=': ['>=', COMPARE],
    in: ['in', COMPARE],
    instanceof: ['instanceof', COMPARE],
    '|': ['|', BIT_OR],
    '^': ['^', BIT_XOR],
    '&': ['&', BIT_AND],
    '<<': ['<<', SHIFT],
    '>>': ['>>', SHIFT],
    '>>>': ['>>>', SHIFT],
    '+': ['+', ADD],
    '-': ['-', ADD],
    '*': ['*', MULTIPLY],
    '/': ['/', MULTIPLY],
    '%': ['%', MULTIPLY],
    '**': ['**', UNARY],
};
const PRINT_METHODS = new Set(['log', 'info', 'debug', 'warn', 'error']);
const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const ITEM_TYPES = new Set([
    'function_declaration',
    'generator_function_declaration',
    'function_signature',
    'class_declaration',
    'abstract_class_declaration',
    'interface_declaration',
    'type_alias_declaration',
    'enum_declaration',
    'internal_module',
    'module',
    'method_definition',
    'abstract_method_signature',
]);
const SKIPPED = new Set(['import_statement', 'empty_statement', 'debugger_statement', 'hash_bang_line', ';']);
const TRANSPARENT_EXPRESSIONS = new Set([
    'as_expression',
    'satisfies_expression',
    'non_null_expression',
    'type_assertion',
    'instantiation_expression',
]);

let items: RenderedItem[] = [];
let settings: TypeScriptSettings;
let stmt_handlers: Record<string, TypeScriptHandler> | undefined;
let expr_handlers: Record<string, TypeScriptHandler> | undefined;
/** Names bound as plain values somewhere in the file; calling one goes through `F.variable`. */
let names: Names = { values: new Set(), functions: new Set() };
/** Names declared around the code being rendered, such as a Svelte template's script. */
let outer: Names | undefined;
let depth = 0;
const EMPTY_NAMES: Names = { values: new Set(), functions: new Set() };
const NAME_NODE_TYPES = [
    'required_parameter',
    'optional_parameter',
    'formal_parameters',
    'variable_declarator',
    'catch_clause',
    'for_in_statement',
    'arrow_function',
    'function_declaration',
    'generator_function_declaration',
];

const api: TypeScriptApi = {
    expression: (node) => expression(node).doc,
    statements: (node) => statements_of(node).map((statement) => statement.doc),
    type: (node) => type_doc(node),
    pattern: (node) => pattern_doc(node),
    get options() {
        return settings.options;
    },
};

/** Renders a parsed TypeScript, TSX or JavaScript program. */
export function render_typescript(
    root: Node,
    with_settings: TypeScriptSettings,
    precomputed_names?: Names,
): RenderedFile {
    begin(root, with_settings, precomputed_names);
    const statements = block_statements(root.namedChildren);
    while (statements.at(-1)?.doc === '') statements.pop();
    while (statements[0]?.doc === '') statements.shift();
    const lines = print_doc(
        join(
            hardline,
            statements.map((statement) => statement.doc),
        ),
        settings.options.width,
    );
    return { lines, uses: collect_uses(root), items: with_parents(items) };
}

/** Renders one expression (for template languages that embed TypeScript), or null when it is not one. */
export function render_expression_text(root: Node, with_settings: TypeScriptSettings, scope?: Names): string | null {
    const statement = root.namedChildren[0];
    const node = statement?.type === 'expression_statement' ? statement.namedChildren[0] : undefined;
    if (root.hasError || !node || root.namedChildren.length !== 1) return null;
    return render_expression_statement(statement as Node, with_settings, scope);
}

/** Renders an already-validated `expression_statement` node (used by batched template rendering). */
export function render_expression_statement(
    statement: Node,
    with_settings: TypeScriptSettings,
    scope?: Names,
): string | null {
    const node = statement.namedChildren[0];
    if (!node) return null;
    const local_names = statement.hasAnyDescendantOfTypes(NAME_NODE_TYPES) ? names_in(statement) : EMPTY_NAMES;
    begin(statement, with_settings, local_names);
    outer = scope;
    const inner = node.type === 'parenthesized_expression' ? (node.namedChildren[0] ?? node) : node;
    const doc = expression(inner).doc;
    if (!has_hardline(doc)) return flat_text(doc).trimEnd();
    return print_doc(flat(doc), with_settings.options.width)
        .map((printed: PrintedLine) => printed.text)
        .join('\n');
}

/** Renders a binding pattern, such as the item of a Svelte `{#each}`. */
export function render_pattern_text(node: Node, with_settings: TypeScriptSettings): string {
    settings = with_settings;
    use_flavor(settings.options.flavor);
    return flat_text(pattern_doc(node));
}

function non_empty_handlers(
    table: Record<string, TypeScriptHandler> | undefined,
): Record<string, TypeScriptHandler> | undefined {
    if (!table) return undefined;
    for (const _ in table) return table;
    return undefined;
}

function begin(root: Node, with_settings: TypeScriptSettings, precomputed_names?: Names): void {
    settings = with_settings;
    stmt_handlers = non_empty_handlers(with_settings.handlers.statements);
    expr_handlers = non_empty_handlers(with_settings.handlers.expressions);
    use_flavor(settings.options.flavor);
    items = [];
    depth = 0;
    names = precomputed_names ?? names_in(root);
    outer = undefined;
}

export type Names = { values: Set<string>; functions: Set<string> };

function is_value_name(name: string): boolean {
    return names.values.has(name) || outer?.values.has(name) === true;
}

function is_function_name(name: string): boolean {
    return names.functions.has(name) || outer?.functions.has(name) === true;
}

/** The names a program binds to plain values and to functions. */
export function names_in(root: Node): Names {
    const found: Names = { values: new Set(), functions: new Set() };
    const matched = root.descendantsOfType(NAME_NODE_TYPES);
    for (let i = 0; i < matched.length; i++) {
        const node = matched[i] as Node;
        const type = node.type;
        if (type === 'function_declaration' || type === 'generator_function_declaration') {
            const name = node.fieldText('name');
            if (name) found.functions.add(name);
        } else if (type === 'formal_parameters') {
            for (const child of node.namedChildren) add_bound_names(found, child);
        } else if (type === 'variable_declarator') {
            const value = node.childForFieldName('value');
            const name = node.childForFieldName('name');
            if (value && FUNCTION_VALUES.has(value.type) && name?.type === 'identifier') found.functions.add(name.text);
            else add_bound_names(found, name);
        } else if (type === 'catch_clause') {
            add_bound_names(found, node.childForFieldName('parameter'));
        } else if (type === 'for_in_statement') {
            add_bound_names(found, node.childForFieldName('left'));
        } else if (type === 'arrow_function') {
            add_bound_names(found, node.childForFieldName('parameter'));
        } else {
            add_bound_names(found, node.childForFieldName('pattern'));
        }
    }
    return found;
}

function add_bound_names(names: Names, node: Node | null | undefined): void {
    if (!node) return;
    if (node.type === 'identifier' || node.type === 'shorthand_property_identifier_pattern') {
        names.values.add(node.text);
        return;
    }
    if (node.type === 'pair_pattern') return add_bound_names(names, node.childForFieldName('value'));
    if (node.type === 'assignment_pattern' || node.type === 'object_assignment_pattern') {
        return add_bound_names(names, node.childForFieldName('left') ?? node.namedChildren[0]);
    }
    for (const child of node.namedChildren) add_bound_names(names, child);
}

// ---------------------------------------------------------------- Items

function item_name(node: Node): string {
    const declaration = declaration_of(node);
    if (declaration.type === 'lexical_declaration' || declaration.type === 'variable_declaration') {
        return (
            declaration.namedChildren.find((child) => child.type === 'variable_declarator')?.childForFieldName('name')
                ?.text ?? ''
        );
    }
    return declaration.fieldText('name');
}

const ITEM_KINDS: Record<string, string> = {
    function_declaration: 'function',
    generator_function_declaration: 'function',
    function_signature: 'function',
    class_declaration: 'class',
    abstract_class_declaration: 'class',
    interface_declaration: 'interface',
    type_alias_declaration: 'type',
    enum_declaration: 'enum',
    internal_module: 'module',
    module: 'module',
    method_definition: 'method',
    abstract_method_signature: 'method',
    lexical_declaration: 'function',
    variable_declaration: 'function',
};

function declaration_of(node: Node): Node {
    if (node.type === 'export_statement' || node.type === 'ambient_declaration') {
        const inner = node.childForFieldName('declaration') ?? node.namedChildren.find((child) => is_item(child));
        return inner ? declaration_of(inner) : node;
    }
    if (node.type === 'expression_statement' && node.namedChildren[0]?.type === 'internal_module') {
        return node.namedChildren[0];
    }
    return node;
}

/** A declaration that folds: functions, classes, types, and top-level `const f = () => ...`. */
function is_item(node: Node): boolean {
    const declaration = declaration_of(node);
    if (ITEM_TYPES.has(declaration.type)) return true;
    if (declaration.type !== 'lexical_declaration' && declaration.type !== 'variable_declaration') return false;
    if (depth > 0) return false;
    const declarators = declaration.namedChildren.filter((child) => child.type === 'variable_declarator');
    const value = declarators[0]?.childForFieldName('value');
    return declarators.length === 1 && value !== null && value !== undefined && FUNCTION_VALUES.has(value.type);
}

function register_item(first: Node, node: Node): number {
    const id = items.length;
    items.push({
        id,
        kind: ITEM_KINDS[declaration_of(node).type] ?? 'item',
        name: item_name(node),
        start_line: first.startRow + 1,
        end_line: end_row(node) + 1,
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

function item_regions(nodes: Node[]): Map<number, number> | null {
    let regions: Map<number, number> | null = null;
    for (let index = 0; index < nodes.length; index++) {
        if (!is_item(nodes[index] as Node)) continue;
        let start = index;
        while (is_item_prefix(nodes[start - 1], nodes[start])) start--;
        (regions ??= new Map()).set(start, index);
    }
    return regions;
}

/** A doc comment or decorator directly above a declaration belongs to it. */
function is_item_prefix(node: Node | undefined, next: Node | undefined): boolean {
    if (!node || !next || end_row(node) + 1 < next.startRow) return false;
    return node.type === 'decorator' || node.type === 'comment';
}

function close_item(statements: Statement[], from: number, id: number): void {
    const first = statements.slice(from).find((statement) => statement.doc !== '');
    const last = statements.at(-1);
    if (!first || !last || statements.length <= from) return;
    first.doc = concat(item_edge(id, 'start'), first.doc);
    last.doc = concat(last.doc, item_edge(id, 'end'));
}

// ---------------------------------------------------------------- Statements

function code(node: Node, doc: Doc): Statement {
    return { doc: concat(mark(node.startRow + 1), F.statement(doc)), code: true };
}

/** The docs of a body. One without code (only comments) gets an explicit empty statement in Python. */
function docs_of(statements: Statement[]): Doc[] {
    const docs = statements.map((statement) => statement.doc);
    while (docs.at(-1) === '') docs.pop();
    if (docs.length > 0 && !statements.some((statement) => statement.code) && F.name === 'python') {
        return [...docs, 'pass'];
    }
    return docs;
}

function field_text(node: Node | null | undefined, field: string): string {
    return node ? node.fieldText(field) : '';
}

function is_comment(node: Node): boolean {
    return node.type === 'comment' || node.type === 'html_comment';
}

function end_row(node: Node): number {
    const row = node.endRow;
    return node.endColumn === 0 && row > node.startRow ? row - 1 : row;
}

function block_statements(nodes: Node[]): Statement[] {
    const regions = item_regions(nodes);
    const statements: Statement[] = [];
    let previous: Node | undefined;
    let open: { id: number; from: number; end_index: number } | undefined;
    for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index] as Node;
        if (SKIPPED.has(node.type)) continue;
        const region_end = regions ? regions.get(index) : undefined;
        if (region_end !== undefined && !open) {
            open = {
                id: register_item(node, nodes[region_end] as Node),
                from: statements.length,
                end_index: region_end,
            };
        }
        const last = statements.at(-1);
        if (previous && is_comment(node) && node.startRow === end_row(previous) && last && last.doc !== '') {
            last.doc = concat(last.doc, suffix('  ' + comment_text(node)));
            previous = node;
            continue;
        }
        const produced = statements_of(node);
        if (previous && node.startRow > end_row(previous) + 1 && last && last.doc !== '' && produced.length) {
            statements.push({ doc: '', code: false });
        }
        statements.push(...produced);
        if (produced.length > 0 || is_comment(node)) previous = node;
        if (open && index === open.end_index) {
            close_item(statements, open.from, open.id);
            open = undefined;
        }
    }
    return statements;
}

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

function body_statements(node: Node | null | undefined): Statement[] {
    if (!node) return [];
    depth++;
    try {
        if (node.type === 'statement_block' || node.type === 'class_body') return block_statements(node.namedChildren);
        return statements_of(node);
    } finally {
        depth--;
    }
}

function body_docs(node: Node | null | undefined): Doc[] {
    return docs_of(body_statements(node));
}

function builtin_statements(node: Node): Statement[] {
    switch (node.type) {
        case 'comment':
        case 'html_comment':
            return [{ doc: concat(mark(node.startPosition.row + 1), comment_text(node)), code: false }];
        case 'import_statement':
        case 'empty_statement':
        case 'debugger_statement':
            return [];
        case 'export_statement':
            return export_statements(node);
        case 'ambient_declaration': {
            const inner = node.namedChildren.find((child) => !is_comment(child));
            return inner && inner.type !== 'statement_block' ? statements_of(inner) : [code(node, raw(node))];
        }
        case 'expression_statement': {
            const inner = node.namedChildren[0];
            if (!inner || (inner.type === 'string' && node.parent?.type === 'program')) return [];
            if (inner.type === 'internal_module') return statements_of(inner);
            return expression_statements(inner);
        }
        case 'lexical_declaration':
        case 'variable_declaration':
            return declaration_statements(node, '');
        case 'function_declaration':
        case 'generator_function_declaration':
        case 'function_signature':
            return [code(node, function_doc(node, ''))];
        case 'class_declaration':
        case 'abstract_class_declaration':
            return [code(node, class_doc(node, ''))];
        case 'interface_declaration':
            return [code(node, interface_doc(node, ''))];
        case 'type_alias_declaration':
            return [code(node, type_alias_doc(node, ''))];
        case 'enum_declaration':
            return [code(node, enum_doc(node, ''))];
        case 'internal_module':
        case 'module':
            return [
                code(
                    node,
                    F.module(
                        module_name(node),
                        body_docs(node.childForFieldName('body')),
                        '',
                        node.type === 'module' ? 'module' : 'namespace',
                    ),
                ),
            ];
        case 'statement_block':
            return block_statements(node.namedChildren);
        case 'if_statement':
            return [code(node, if_doc(node))];
        case 'for_statement':
            return [code(node, for_doc(node))];
        case 'for_in_statement':
            return [code(node, for_in_doc(node))];
        case 'while_statement':
            return [code(node, F.while_loop(condition_doc(node), body_docs(node.childForFieldName('body'))))];
        case 'do_statement': {
            const body = F.block('do', body_docs(node.childForFieldName('body')));
            const test = condition_doc(node);
            const until = F.name === 'python' ? concat(hardline, 'while ', test) : concat(' while (', test, ')');
            return [code(node, concat(body, until))];
        }
        case 'switch_statement':
            return [code(node, switch_doc(node))];
        case 'try_statement':
            return [code(node, try_doc(node))];
        case 'return_statement': {
            const value = node.namedChildren.find((child) => !is_comment(child));
            return [code(node, F.return_value(value ? expression(value).doc : null))];
        }
        case 'throw_statement': {
            const value = node.namedChildren.find((child) => !is_comment(child));
            return [code(node, F.raise(value ? expression(value).doc : ''))];
        }
        case 'break_statement':
        case 'continue_statement': {
            const keyword = node.type === 'break_statement' ? 'break' : 'continue';
            const label = node.childForFieldName('label');
            return [code(node, label ? `${keyword} ${label.text}` : keyword)];
        }
        case 'labeled_statement': {
            const label = field_text(node, 'label');
            const body = node.childForFieldName('body');
            const inner = body ? statements_of(body) : [];
            const [first, ...rest] = inner;
            if (!first) return [];
            return [{ ...first, doc: concat(mark(node.startPosition.row + 1), `${label}: `, first.doc) }, ...rest];
        }
        case 'decorator':
            return [code(node, decorator_doc(node))];
        default:
            return [code(node, raw(node))];
    }
}

function comment_text(node: Node): string {
    const text = node.text.trim();
    if (text.startsWith('//')) return F.comment(text.replace(/^\/\/+\s?/, '').trimEnd());
    if (text.startsWith('<!--')) return F.comment(text.slice(4, -3).trim());
    const body = text.replace(/^\/\*+!?/, '').replace(/\*\/$/, '');
    return body
        .split('\n')
        .map((part) => part.replace(/^\s*\*?\s?/, '').trimEnd())
        .filter((part, index, all) => part !== '' || (index > 0 && index < all.length - 1))
        .map((part) => F.comment(part))
        .join('\n');
}

function export_statements(node: Node): Statement[] {
    const declaration = node.childForFieldName('declaration');
    const is_default = node.hasChildOfType('default');
    const visibility = F.name === 'python' ? '' : 'export';
    if (declaration) {
        const decorators = node.namedChildren.filter((child) => child.type === 'decorator').map(decorator_doc);
        const rendered = export_declaration(declaration, visibility);
        if (decorators.length === 0) return rendered;
        return [code(node, join(hardline, [...decorators, ...rendered.map((statement) => statement.doc)]))];
    }
    const value = node.childForFieldName('value') ?? node.namedChildren.find((child) => !is_comment(child));
    if (is_default && value && value.type !== 'export_clause' && value.type !== 'string') {
        if (FUNCTION_VALUES.has(value.type) || value.type === 'class') return [code(node, raw(node))];
        return [code(node, concat('export default ', expression(value).doc))];
    }
    return [];
}

function export_declaration(node: Node, visibility: string): Statement[] {
    switch (node.type) {
        case 'lexical_declaration':
        case 'variable_declaration':
            return declaration_statements(node, visibility);
        case 'function_declaration':
        case 'generator_function_declaration':
        case 'function_signature':
            return [code(node, function_doc(node, visibility))];
        case 'class_declaration':
        case 'abstract_class_declaration':
            return [code(node, class_doc(node, visibility))];
        case 'interface_declaration':
            return [code(node, interface_doc(node, visibility))];
        case 'type_alias_declaration':
            return [code(node, type_alias_doc(node, visibility))];
        case 'enum_declaration':
            return [code(node, enum_doc(node, visibility))];
        default:
            return statements_of(node);
    }
}

function module_name(node: Node): string {
    return field_text(node, 'name').replace(/^['"]|['"]$/g, '');
}

// ---------------------------------------------------------------- Declarations

function declaration_statements(node: Node, visibility: string): Statement[] {
    const kind = node.fieldText('kind') || (node.type === 'variable_declaration' ? 'var' : 'const');
    const declarators = node.namedChildren.filter((child) => child.type === 'variable_declarator');
    return declarators.map((declarator) => code(declarator, declarator_doc(declarator, kind, visibility)));
}

function declarator_doc(node: Node, kind: string, visibility: string): Doc {
    const name = node.childForFieldName('name');
    const value = node.childForFieldName('value');
    const type = node.childForFieldName('type');
    if (value && name?.type === 'identifier' && FUNCTION_VALUES.has(value.type)) {
        return function_doc(value, visibility, name.text);
    }
    const typed = typed_object_pattern(name, type);
    const target = typed ?? pattern_doc(name);
    const shown_type = type && !typed && !is_obvious_type(type, value) ? type_doc(type) : null;
    const value_doc = value ? expression(value).doc : null;
    if (depth === 0 && kind === 'const' && name?.type === 'identifier' && /^[A-Z][A-Z0-9_]*$/.test(name.text)) {
        return F.constant(name.text, shown_type, value_doc, visibility);
    }
    return F.declare(target, shown_type, value_doc, kind !== 'const');
}

function is_obvious_type(type: Node, value: Node | null): boolean {
    if (!value) return false;
    const text = type.text.replace(/^:\s*/, '');
    if (value.type === 'number') return text === 'number';
    if (value.type === 'string' || value.type === 'template_string') return text === 'string';
    if (value.type === 'true' || value.type === 'false') return text === 'boolean';
    return false;
}

function parameter_nodes(node: Node): Node[] {
    const single = node.childForFieldName('parameter');
    if (single) return [single];
    return (node.childForFieldName('parameters')?.namedChildren ?? []).filter((child) => !is_comment(child));
}

/**
 * Python has no typed destructuring, so `{ a, b = 1 }: { a: A; b?: B }` reads as one entry per
 * name with its type: `{ a: A, b: B | None = 1 }`. Renames (`{ a: x }`) keep the plain pattern.
 */
function typed_object_pattern(pattern: Node | null, type: Node | null): Doc | null {
    const object_type = type?.namedChildren.at(-1);
    if (F.name !== 'python' || pattern?.type !== 'object_pattern' || object_type?.type !== 'object_type') return null;
    const types = new Map(
        object_type.namedChildren.flatMap((member) => {
            const typed = member_type(member);
            return typed ? [typed] : [];
        }),
    );
    const entries: Doc[] = [];
    for (const child of pattern.namedChildren) {
        if (is_comment(child)) continue;
        if (child.type === 'rest_pattern') {
            entries.push(concat('**', pattern_doc(child.namedChildren[0])));
            continue;
        }
        const is_default = child.type === 'object_assignment_pattern';
        const name_node = is_default ? (child.childForFieldName('left') ?? child.namedChildren[0]) : child;
        if (name_node?.type !== 'shorthand_property_identifier_pattern') return null;
        const default_node = is_default ? (child.childForFieldName('right') ?? child.namedChildren[1]) : null;
        const member = types.get(name_node.text);
        entries.push(
            concat(
                F.variable(name_node.text),
                member ? concat(': ', member) : '',
                default_node ? concat(' = ', expression(default_node).doc) : '',
            ),
        );
    }
    return bracketed('{', entries, '}');
}

function parameter_doc(node: Node, with_types: boolean): Doc | null {
    if (node.type === 'required_parameter' || node.type === 'optional_parameter') {
        const pattern = node.childForFieldName('pattern');
        if (pattern?.type === 'this') return null;
        const type = node.childForFieldName('type');
        const value = node.childForFieldName('value');
        const rest = pattern?.type === 'rest_pattern';
        const typed = with_types ? typed_object_pattern(pattern, type) : null;
        if (typed) return F.param({ name: typed, type: null });
        const name = rest ? pattern_doc(pattern?.namedChildren[0]) : pattern_doc(pattern);
        let shown: Doc | null = type && with_types ? type_doc(type) : null;
        if (shown && node.type === 'optional_parameter' && !value && !admits_none(type))
            shown = F.types.optional(shown);
        return F.param({ name, type: shown, default_value: value ? expression(value).doc : null, rest });
    }
    if (node.type === 'assignment_pattern') {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        return F.param({ name: pattern_doc(left), type: null, default_value: right ? expression(right).doc : null });
    }
    if (node.type === 'rest_pattern')
        return F.param({ name: pattern_doc(node.namedChildren[0]), type: null, rest: true });
    return F.param({ name: pattern_doc(node), type: null });
}

function parameters_doc(node: Node, with_types: boolean): Doc[] {
    return parameter_nodes(node).flatMap((parameter) => {
        const doc = parameter_doc(parameter, with_types);
        return doc === null ? [] : [doc];
    });
}

function generics_doc(node: Node): Doc[] {
    return (node.childForFieldName('type_parameters')?.namedChildren ?? [])
        .filter((parameter) => parameter.type === 'type_parameter')
        .map((parameter) => field_text(parameter, 'name'));
}

function is_async(node: Node): boolean {
    return node.hasChildOfType('async');
}

function function_doc(node: Node, visibility: string, name?: string): Doc {
    const params = parameters_doc(node, settings.options.parameter_types);
    const return_type = node.childForFieldName('return_type');
    const shape: FunctionShape = {
        keyword: 'function',
        name: name ?? field_text(node, 'name'),
        params,
        returns: return_type ? type_doc(return_type) : null,
        is_async: is_async(node),
        visibility,
        generics: generics_doc(node),
    };
    const body = node.childForFieldName('body');
    if (!body) return F.function(shape, null);
    if (body.type !== 'statement_block')
        return F.function(shape, [code(body, F.return_value(expression(body).doc)).doc]);
    return F.function(shape, body_docs(body));
}

function decorator_doc(node: Node): Doc {
    const inner = node.namedChildren[0];
    if (inner?.type === 'call_expression') {
        const callee = inner.childForFieldName('function');
        const args = arguments_of(inner).map((arg) => expression(arg).doc);
        return F.decorator(callee ? decorator_name(callee) : '', args);
    }
    return F.decorator(inner ? decorator_name(inner) : '', null);
}

function decorator_name(node: Node): Doc {
    return node.type === 'identifier' ? type_ref(node.text, node.text, 'attribute') : node.text;
}

function class_doc(node: Node, visibility: string): Doc {
    const bases: Doc[] = [];
    const heritage = node.namedChildren.find((child) => child.type === 'class_heritage');
    for (const clause of heritage?.namedChildren ?? []) {
        if (clause.type === 'extends_clause') {
            const value = clause.childForFieldName('value');
            if (value) bases.push(value.type === 'identifier' ? type_name_doc(value.text) : expression(value).doc);
        } else if (clause.type === 'implements_clause') {
            bases.push(...clause.namedChildren.map(type_doc));
        } else {
            bases.push(expression(clause).doc);
        }
    }
    const decorators = node.namedChildren.filter((child) => child.type === 'decorator').map(decorator_doc);
    const body = class_members(node.childForFieldName('body'));
    const name = field_text(node, 'name');
    const doc = F.class(name ? type_ref(name, name) : 'Anonymous', body, { visibility, extends: bases });
    return decorators.length ? join(hardline, [...decorators, doc]) : doc;
}

function class_members(body: Node | null): Doc[] {
    if (!body) return [];
    depth++;
    try {
        const members = body.namedChildren;
        const regions = item_regions(members);
        const statements: Statement[] = [];
        let pending_decorators: Doc[] = [];
        let previous: Node | undefined;
        let open: { id: number; from: number; end_index: number } | undefined;
        for (let index = 0; index < members.length; index++) {
            const member = members[index] as Node;
            const region_end = regions ? regions.get(index) : undefined;
            if (region_end !== undefined && !open) {
                open = {
                    id: register_item(member, members[region_end] as Node),
                    from: statements.length,
                    end_index: region_end,
                };
            }
            const last = statements.at(-1);
            if (previous && is_comment(member) && member.startPosition.row === end_row(previous) && last) {
                last.doc = concat(last.doc, suffix('  ' + comment_text(member)));
            } else if (member.type === 'decorator') {
                pending_decorators.push(decorator_doc(member));
            } else {
                if (previous && member.startPosition.row > end_row(previous) + 1 && last && last.doc !== '')
                    statements.push({ doc: '', code: false });
                const doc = member_doc(member);
                if (doc !== null) {
                    const with_decorators = pending_decorators.length
                        ? join(hardline, [...pending_decorators, doc])
                        : doc;
                    statements.push(
                        is_comment(member)
                            ? { doc: concat(mark(member.startPosition.row + 1), doc), code: false }
                            : code(member, with_decorators),
                    );
                }
                pending_decorators = [];
            }
            previous = member;
            if (open && index === open.end_index) {
                close_item(statements, open.from, open.id);
                open = undefined;
            }
        }
        return docs_of(statements);
    } finally {
        depth--;
    }
}

function member_doc(member: Node): Doc | null {
    switch (member.type) {
        case 'comment':
            return comment_text(member);
        case 'public_field_definition':
        case 'field_definition': {
            const name = member.childForFieldName('name') ?? member.childForFieldName('property');
            const type = member.childForFieldName('type');
            const value = member.childForFieldName('value');
            const field_name = (name?.text ?? '').replace(/^#/, '');
            const shown = type && !(value && is_obvious_type(type, value)) ? type_doc(type) : null;
            const is_static = member.hasChildOfType('static');
            const field = F.field(field_name, shown, value ? expression(value).doc : null);
            return is_static && F.name !== 'python' ? concat('static ', field) : field;
        }
        case 'method_definition':
        case 'method_signature':
        case 'abstract_method_signature':
            return method_doc(member);
        case 'class_static_block':
            return F.block('static', body_docs(member.childForFieldName('body')));
        case 'index_signature':
            return F.field(`[${field_text(member, 'name')}]`, type_doc(member.childForFieldName('type')));
        case ';':
            return null;
        default:
            return raw(member);
    }
}

function method_name(member: Node, name: string): Doc {
    if (name === 'constructor') return F.name === 'python' ? '__init__' : F.name === 'php' ? '__construct' : name;
    return name.replace(/^#/, '');
}

function method_doc(member: Node): Doc {
    const accessibility = member.namedChildren.find((child) => child.type === 'accessibility_modifier')?.text ?? '';
    const is_static = member.hasChildOfType('static');
    const accessor = member.hasChildOfType('get') ? 'get' : member.hasChildOfType('set') ? 'set' : undefined;
    const raw_name = field_text(member, 'name');
    const private_name = raw_name.startsWith('#');
    const params = parameters_doc(member, settings.options.parameter_types);
    if (!is_static && F.self_param) params.unshift(F.self_param);
    const return_type = member.childForFieldName('return_type');
    let name = method_name(member, raw_name);
    if (accessor && F.name === 'typescript') name = concat(accessor, ' ', name);
    const shape: FunctionShape = {
        keyword: 'function',
        name,
        params,
        returns: return_type ? type_doc(return_type) : null,
        is_async: is_async(member),
        is_method: true,
        is_static,
        visibility: accessibility || (private_name ? 'private' : F.name === 'php' ? 'public' : ''),
    };
    const body = member.childForFieldName('body');
    const doc = F.function(shape, body ? body_docs(body) : null);
    if (accessor && F.name === 'python') {
        return join(hardline, [F.decorator(accessor === 'get' ? 'property' : `${raw_name}.setter`, null), doc]);
    }
    return doc;
}

function interface_doc(node: Node, visibility: string): Doc {
    const name = field_text(node, 'name');
    const body = node.childForFieldName('body');
    const bases = (node.namedChildren.find((child) => child.type === 'extends_type_clause')?.namedChildren ?? []).map(
        type_doc,
    );
    return shape_doc(name, body, bases, visibility);
}

/** An interface or object type: plain data reads as a class with fields, anything with methods as an interface. */
function shape_doc(name: string, body: Node | null, bases: Doc[], visibility: string): Doc {
    const members = body?.namedChildren ?? [];
    const has_methods = members.some((member) => member.type === 'method_signature');
    const statements = interface_members(members);
    const linked = type_ref(name, name);
    if (has_methods) {
        const header =
            bases.length === 0
                ? linked
                : F.name === 'python'
                  ? concat(linked, '(', join(', ', bases), ')')
                  : concat(linked, ' extends ', join(', ', bases));
        return F.interface(header, statements, visibility);
    }
    return F.class(linked, statements, {
        visibility,
        extends: bases,
        keyword: 'interface',
    });
}

function interface_members(members: Node[]): Doc[] {
    const statements: Statement[] = [];
    let previous: Node | undefined;
    for (const member of members) {
        const last = statements.at(-1);
        if (previous && is_comment(member) && member.startPosition.row === end_row(previous) && last) {
            last.doc = concat(last.doc, suffix('  ' + comment_text(member)));
        } else if (is_comment(member)) {
            statements.push({ doc: concat(mark(member.startPosition.row + 1), comment_text(member)), code: false });
        } else if (member.type === 'property_signature' || member.type === 'index_signature') {
            const [name, type] = member_type(member) ?? ['', ''];
            statements.push(code(member, F.field(name, type)));
        } else if (member.type === 'method_signature') {
            statements.push(code(member, method_doc(member)));
        } else {
            statements.push(code(member, raw(member)));
        }
        previous = member;
    }
    return docs_of(statements);
}

function type_alias_doc(node: Node, visibility: string): Doc {
    const name = field_text(node, 'name');
    const value = node.childForFieldName('value');
    if (value?.type === 'object_type' && value.namedChildren.filter((child) => !is_comment(child)).length > 1) {
        return shape_doc(name, value, [], visibility);
    }
    const generics = generics_doc(node);
    const shown = generics.length ? F.types.generic(type_ref(name, name), generics) : type_ref(name, name);
    return F.type_alias(shown, type_doc(value), visibility);
}

function enum_doc(node: Node, visibility: string): Doc {
    const statements: Statement[] = [];
    for (const member of node.childForFieldName('body')?.namedChildren ?? []) {
        if (is_comment(member)) {
            statements.push({ doc: comment_text(member), code: false });
        } else if (member.type === 'enum_assignment') {
            const value = member.childForFieldName('value');
            statements.push(
                code(member, F.variant(field_text(member, 'name'), null, value ? expression(value).doc : null)),
            );
        } else {
            statements.push(code(member, F.variant(member.text, null)));
        }
    }
    const name = field_text(node, 'name');
    return F.enumeration(type_ref(name, name), docs_of(statements), visibility);
}

// ---------------------------------------------------------------- Control flow

function condition_doc(node: Node): Doc {
    return flat(condition_expr(node.childForFieldName('condition')).doc);
}

function condition_expr(node: Node | null): Expr {
    if (!node) return atom('');
    if (node.type === 'parenthesized_expression') {
        const inner = node.namedChildren.find((child) => !is_comment(child));
        return inner ? expression(inner) : atom('');
    }
    return expression(node);
}

function if_doc(node: Node): Doc {
    const branches: Branch[] = [];
    let current: Node | undefined = node;
    while (current) {
        const at = current === node ? 0 : current.startPosition.row + 1;
        branches.push({
            condition: condition_doc(current),
            body: body_docs(current.childForFieldName('consequence')),
            at,
        });
        const alternative: Node | undefined = current
            .childForFieldName('alternative')
            ?.namedChildren.find((child) => !is_comment(child));
        if (alternative?.type === 'if_statement') {
            current = alternative;
            continue;
        }
        if (alternative) {
            branches.push({ condition: null, body: body_docs(alternative), at: alternative.startPosition.row + 1 });
        }
        current = undefined;
    }
    return F.if_chain(branches);
}

/** `for (let i = a; i < b; i++)` reads as a counting loop; anything else stays a C-style loop. */
function for_doc(node: Node): Doc {
    const initializer = node.childForFieldName('initializer');
    const test = node.childForFieldName('condition');
    const increment = node.childForFieldName('increment');
    const body = body_docs(node.childForFieldName('body'));
    const declarator = initializer?.namedChildren.find((child) => child.type === 'variable_declarator');
    const name = declarator?.childForFieldName('name')?.text;
    const start = declarator?.childForFieldName('value');
    const counts_up =
        increment?.type === 'update_expression' &&
        increment.text.replace(/\s/g, '').replace(/^\+\+/, '').replace(/\+\+$/, '') === name;
    const bound = test?.type === 'binary_expression' && field_text(test, 'left') === name ? test : null;
    const operator = bound?.childForFieldName('operator')?.text;
    const end = bound?.childForFieldName('right');
    if (name && start && counts_up && end && (operator === '<' || operator === '<=')) {
        const end_doc = operator === '<=' ? concat(wrap(expression(end), ADD), ' + 1') : expression(end).doc;
        return F.for_range(F.variable(name), expression(start).doc, end_doc, body);
    }
    const parts = [initializer, test?.isNamed ? test : null, increment].map((part) =>
        part ? flat_text(statement_or_expression(part)).replace(/;$/, '') : '',
    );
    return F.block(concat('for (', parts.join('; '), ')'), body);
}

function statement_or_expression(node: Node): Doc {
    if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
        return join(
            ', ',
            declaration_statements(node, '').map((statement) => statement.doc),
        );
    }
    if (node.type === 'expression_statement' && node.namedChildren[0]) return expression(node.namedChildren[0]).doc;
    return expression(node).doc;
}

function for_in_doc(node: Node): Doc {
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    const operator = node.childForFieldName('operator')?.text;
    const body = body_docs(node.childForFieldName('body'));
    const binding = pattern_doc(left);
    const iterable = right ? expression(right).doc : '';
    if (operator === 'in') {
        const keys =
            F.name === 'python' ? iterable : concat(F.name === 'php' ? 'array_keys(' : 'Object.keys(', iterable, ')');
        return F.for_each(binding, keys, body);
    }
    return F.for_each(binding, iterable, body);
}

function switch_doc(node: Node): Doc {
    const arms: (Arm | { line: Doc })[] = [];
    let patterns: Doc[] = [];
    let first_at = 0;
    for (const clause of node.childForFieldName('body')?.namedChildren ?? []) {
        if (is_comment(clause)) {
            arms.push({ line: comment_text(clause) });
            continue;
        }
        const value = clause.childForFieldName('value');
        const body = clause.namedChildren.filter((child) => child.id !== value?.id);
        if (patterns.length === 0) first_at = clause.startPosition.row + 1;
        if (clause.type === 'switch_case' && value) patterns.push(expression(value).doc);
        if (clause.type === 'switch_case' && body.length === 0) continue;
        const statements = block_statements(
            body.flatMap((child) => (child.type === 'statement_block' ? child.namedChildren : [child])),
        );
        while (is_break(statements.at(-1))) statements.pop();
        const is_default = clause.type === 'switch_default';
        if (is_default && statements.length === 0) continue;
        arms.push({
            pattern: is_default
                ? F.name === 'python'
                    ? '_'
                    : null
                : join(F.name === 'python' ? ' | ' : ', ', patterns),
            guard: null,
            body: docs_of(statements),
            at: first_at,
        });
        patterns = [];
    }
    return F.match(condition_doc_of(node.childForFieldName('value')), arms);
}

function is_break(statement: Statement | undefined): boolean {
    return statement !== undefined && flat_text(statement.doc).trim().replace(/;$/, '') === 'break';
}

function condition_doc_of(node: Node | null): Doc {
    return flat(condition_expr(node).doc);
}

function try_doc(node: Node): Doc {
    const handler = node.childForFieldName('handler');
    const finalizer = node.childForFieldName('finalizer');
    const catches: Catch[] = [];
    if (handler) {
        const parameter = handler.childForFieldName('parameter');
        const type = handler.childForFieldName('type');
        catches.push({
            binding: parameter ? pattern_doc(parameter) : null,
            type: type ? type_doc(type) : parameter && F.name === 'python' ? 'Exception' : null,
            body: body_docs(handler.childForFieldName('body')),
            at: handler.startPosition.row + 1,
        });
    }
    return F.try_catch(
        body_docs(node.childForFieldName('body')),
        catches,
        finalizer ? body_docs(finalizer.childForFieldName('body')) : null,
    );
}

function expression_statements(node: Node): Statement[] {
    const for_each = for_each_statement(node);
    if (for_each) return [code(node, for_each)];
    if (node.type === 'update_expression' && F.name === 'python') {
        const argument = node.childForFieldName('argument');
        const operator = node.childForFieldName('operator')?.text === '--' ? '-=' : '+=';
        if (argument) return [code(node, concat(expression(argument).doc, ` ${operator} 1`))];
    }
    if (node.type === 'assignment_expression') {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        return [code(node, F.assign(assignment_target(left), right ? expression(right).doc : ''))];
    }
    return [code(node, expression(node).doc)];
}

/** `xs.forEach((x) => { ... })` as a statement is a loop. */
function for_each_statement(node: Node): Doc | undefined {
    if (node.type !== 'call_expression') return undefined;
    const callee = node.childForFieldName('function');
    const [callback] = arguments_of(node);
    if (callee?.type !== 'member_expression' || field_text(callee, 'property') !== 'forEach') return undefined;
    const receiver = callee.childForFieldName('object');
    if (!receiver || !callback || arguments_of(node).length !== 1 || !FUNCTION_VALUES.has(callback.type))
        return undefined;
    const parameters = parameter_nodes(callback);
    const [parameter] = parameters;
    if (parameters.length !== 1 || !parameter) return undefined;
    const body = callback.childForFieldName('body');
    const docs =
        body?.type === 'statement_block' ? body_docs(body) : body ? [code(body, expression(body).doc).doc] : [];
    return F.for_each(lambda_parameter(parameter), expression(receiver).doc, docs);
}

function assignment_target(node: Node | null): Doc {
    if (!node) return '';
    if (node.type === 'object_pattern' || node.type === 'array_pattern') return pattern_doc(node);
    return expression(node).doc;
}

// ---------------------------------------------------------------- Patterns

function pattern_doc(node: Node | null | undefined): Doc {
    if (!node) return '_';
    switch (node.type) {
        case 'identifier':
        case 'shorthand_property_identifier_pattern':
            return F.variable(node.text);
        case 'this':
            return F.self;
        case 'object_pattern':
            return F.name === 'php' ? php_object_pattern_doc(node) : object_pattern_doc(node);
        case 'array_pattern':
            return F.list(
                node.children
                    .filter((child) => child.isNamed || child.type === ',')
                    .reduce<Doc[]>((all, child, index, children) => {
                        if (child.type !== ',') all.push(pattern_doc(child));
                        else if (index === 0 || children[index - 1]?.type === ',') all.push('_');
                        return all;
                    }, []),
            );
        case 'rest_pattern':
            return F.spread(pattern_doc(node.namedChildren[0]));
        case 'assignment_pattern':
            return concat(
                pattern_doc(node.childForFieldName('left')),
                ' = ',
                expression_or_empty(node.childForFieldName('right')),
            );
        case 'object_assignment_pattern':
            return concat(
                pattern_doc(node.childForFieldName('left') ?? node.namedChildren[0]),
                ' = ',
                expression_or_empty(node.childForFieldName('right') ?? node.namedChildren[1]),
            );
        case 'pair_pattern':
            return concat(field_text(node, 'key'), ': ', pattern_doc(node.childForFieldName('value')));
        case 'member_expression':
        case 'subscript_expression':
            return expression(node).doc;
        case 'lexical_declaration':
        case 'variable_declaration':
            return pattern_doc(
                node.namedChildren.find((child) => child.type === 'variable_declarator')?.childForFieldName('name'),
            );
        default:
            return node.text;
    }
}

function object_pattern_doc(node: Node): Doc {
    const parts = node.namedChildren
        .filter((child) => !is_comment(child))
        .map((child) =>
            child.type === 'rest_pattern' ? concat('...', pattern_doc(child.namedChildren[0])) : pattern_doc(child),
        );
    if (parts.length === 0) return '{}';
    return group('{', indent(line, join(concat(',', line), parts)), line, '}');
}

/** PHP destructures arrays by key: `['id' => $id, 'name' => $label] = $user`. */
function php_object_pattern_doc(node: Node): Doc {
    const parts = node.namedChildren
        .filter((child) => !is_comment(child) && child.type !== 'rest_pattern')
        .map((child) => {
            if (child.type === 'pair_pattern') {
                return concat(`'${field_text(child, 'key')}' => `, pattern_doc(child.childForFieldName('value')));
            }
            const name = child.type === 'object_assignment_pattern' ? (child.namedChildren[0] ?? child) : child;
            return concat(`'${name.text}' => `, pattern_doc(child));
        });
    return bracketed('[', parts, ']');
}

function expression_or_empty(node: Node | null | undefined): Doc {
    return node ? expression(node).doc : '';
}

// ---------------------------------------------------------------- Expressions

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
    if (TRANSPARENT_EXPRESSIONS.has(node.type)) {
        const inner = node.namedChildren.find((child) => !is_comment(child));
        return inner ? expression(inner) : atom(raw(node));
    }
    switch (node.type) {
        case 'identifier':
            return atom(identifier_doc(node.text));
        case 'shorthand_property_identifier':
            return atom(F.variable(node.text));
        case 'property_identifier':
        case 'private_property_identifier':
            return atom(node.text.replace(/^#/, ''));
        case 'this':
            return atom(F.self);
        case 'super':
            return atom(F.name === 'python' ? 'super()' : F.name === 'php' ? 'parent' : 'super');
        case 'number':
        case 'regex':
        case 'string':
            return atom(node.text);
        case 'true':
        case 'false':
            return atom(F.bool(node.type === 'true'));
        case 'null':
        case 'undefined':
            return atom(F.none);
        case 'template_string':
            return atom(template_doc(node));
        case 'parenthesized_expression': {
            const inner = node.namedChildren.find((child) => !is_comment(child));
            if (!inner) return atom(raw(node));
            return expression(inner);
        }
        case 'await_expression': {
            const inner = node.namedChildren.find((child) => !is_comment(child));
            if (!inner) return atom(raw(node));
            const value = expression(inner);
            return F.name === 'python' ? value : { doc: F.await_value(wrap(value, UNARY)), precedence: UNARY };
        }
        case 'unary_expression':
            return unary_expression(node);
        case 'update_expression': {
            const argument = node.childForFieldName('argument');
            const operator = node.childForFieldName('operator')?.text ?? '++';
            const value = argument ? wrap(expression(argument), UNARY) : '';
            const prefix = node.firstChild?.type === operator;
            return { doc: prefix ? concat(operator, value) : concat(value, operator), precedence: UNARY };
        }
        case 'binary_expression':
            return binary_expression(node);
        case 'ternary_expression':
            return ternary_expression(node);
        case 'assignment_expression': {
            const right = node.childForFieldName('right');
            return {
                doc: F.assign(assignment_target(node.childForFieldName('left')), right ? expression(right).doc : ''),
                precedence: LAMBDA,
            };
        }
        case 'augmented_assignment_expression':
            return augmented_assignment(node);
        case 'member_expression':
            return member_expression(node);
        case 'subscript_expression': {
            const object = node.childForFieldName('object');
            const index = node.childForFieldName('index');
            if (!object || !index) return atom(raw(node));
            const optional = F.name === 'typescript' && has_optional_chain(node) ? '?.' : '';
            return atom(concat(receiver_doc(expression(object)), optional, '[', expression(index).doc, ']'));
        }
        case 'call_expression':
            return call_expression(node);
        case 'new_expression':
            return new_expression(node);
        case 'arrow_function':
        case 'function_expression':
        case 'function':
        case 'generator_function':
            return lambda_expression(node);
        case 'array':
            return atom(F.list(node.namedChildren.filter((child) => !is_comment(child)).map(element_doc)));
        case 'object':
            return atom(object_doc(node));
        case 'spread_element':
            return atom(F.spread(wrap(expression_of_first(node), ATOM)));
        case 'sequence_expression':
            return {
                doc: join(
                    ', ',
                    node.namedChildren.map((child) => expression(child).doc),
                ),
                precedence: LAMBDA,
            };
        case 'yield_expression': {
            const inner = node.namedChildren[0];
            return { doc: inner ? concat('yield ', expression(inner).doc) : 'yield', precedence: LAMBDA };
        }
        case 'jsx_element':
        case 'jsx_self_closing_element':
        case 'jsx_fragment':
            return atom(jsx_doc(node));
        default:
            return atom(raw(node));
    }
}

function expression_of_first(node: Node): Expr {
    const inner = node.namedChildren.find((child) => !is_comment(child));
    return inner ? expression(inner) : atom('');
}

function element_doc(node: Node): Doc {
    return expression(node).doc;
}

/** Something a member, index or call hangs off; a parenthesized operand stays on one line. */
function receiver_doc(expr: Expr): Doc {
    return expr.precedence >= ATOM ? expr.doc : concat('(', flat(expr.doc), ')');
}

function identifier_doc(name: string): Doc {
    if (name === 'undefined') return F.none;
    if (is_type_name(name) && !is_value_name(name)) return type_name_doc(name);
    if (is_function_name(name) && !is_value_name(name)) return type_ref(name, name, 'function');
    return F.variable(name);
}

function has_optional_chain(node: Node): boolean {
    return node.hasChildOfTypes2('optional_chain', '?.');
}

function member_expression(node: Node): Expr {
    const object = node.childForFieldName('object');
    const property = node.childForFieldName('property');
    if (!object || !property) return atom(raw(node));
    const raw_name = property.text;
    const name = raw_name.charCodeAt(0) === 35 ? raw_name.slice(1) : raw_name;
    if (raw_name === 'length' && F.name !== 'typescript' && !has_optional_chain(node)) {
        return atom(concat(F.name === 'python' ? 'len(' : 'count(', expression(object).doc, ')'));
    }
    if (is_namespace(object)) return atom(concat(receiver_doc(expression(object)), F.static_member, name));
    return atom(chain_doc(chain_parts(node)));
}

/** `xs.length` reads as `len(xs)` / `count($xs)`. */
function is_length(node: Node): boolean {
    return field_text(node, 'property') === 'length' && F.name !== 'typescript' && !has_optional_chain(node);
}

/** `JSON.parse`, `Math.max`, `Store.count`: members of a type or namespace, not of a value. */
function is_namespace(node: Node): boolean {
    if (node.type !== 'identifier') return false;
    return node.text === 'JSON' || (is_type_name(node.text) && !is_value_name(node.text));
}

function member_separator(node: Node): string {
    if (F.name === 'python' || !has_optional_chain(node)) return F.member;
    return F.name === 'typescript' ? '?.' : '?->';
}

type Chain = { head: Doc; links: Doc[]; head_called: boolean };

/** `a.b().c().d()` as a head and links, so a long chain breaks one call per line. */
function chain_parts(node: Node): Chain {
    if (node.type === 'call_expression') {
        const callee = node.childForFieldName('function');
        const object = callee?.childForFieldName('object');
        const argument_node = node.childForFieldName('arguments');
        if (
            callee?.type === 'member_expression' &&
            object &&
            argument_node?.type === 'arguments' &&
            !is_namespace(object)
        ) {
            const args = arguments_of(node);
            const special = method_call(callee, args);
            if (special) return { head: receiver_doc(special), links: [], head_called: true };
            const parts = chain_parts(object);
            const optional = F.name === 'typescript' && has_optional_chain(node) ? '?.' : '';
            const link = concat(
                member_separator(callee),
                field_text(callee, 'property').replace(/^#/, ''),
                optional,
                arguments_doc(args),
            );
            return add_link(parts, link, true);
        }
    }
    if (node.type === 'member_expression') {
        const object = node.childForFieldName('object');
        const name = field_text(node, 'property').replace(/^#/, '');
        const special = is_length(node) || !object || is_namespace(object);
        if (!special) return add_link(chain_parts(object), concat(member_separator(node), name), false);
    }
    return { head: receiver_doc(expression(node)), links: [], head_called: node.type === 'call_expression' };
}

function add_link(chain: Chain, link: Doc, is_call: boolean): Chain {
    if (chain.links.length > 0 && !is_call) {
        return { ...chain, links: [...chain.links.slice(0, -1), concat(chain.links.at(-1) ?? '', link)] };
    }
    if (chain.links.length === 0 && !(is_call && chain.head_called)) {
        return { head: concat(chain.head, link), links: [], head_called: chain.head_called || is_call };
    }
    return { ...chain, links: [...chain.links, link] };
}

function chain_doc(chain: Chain): Doc {
    if (chain.links.length < 2) return concat(chain.head, ...chain.links);
    const last = chain.links.at(-1) ?? '';
    const before = chain.links.slice(0, -1);
    // A callback block at the end of a chain does not force the rest of the chain apart.
    if (has_hardline(last) && !before.some(has_hardline)) {
        return concat(group(chain.head, indent(...before.map((link) => concat(softline, link)))), last);
    }
    return group(chain.head, indent(...chain.links.map((link) => concat(softline, link))));
}

function unary_expression(node: Node): Expr {
    const operator = node.fieldText('operator') || node.firstChild?.text || '';
    const argument = node.childForFieldName('argument') ?? node.namedChildren.at(-1);
    if (!argument) return atom(raw(node));
    const operand = expression(argument);
    if (operator === '!') return F.not(operand);
    // `void promise` only silences a floating-promise lint; `void 0` is undefined.
    if (operator === 'void') return argument.type === 'number' ? atom(F.none) : operand;
    if (operator === 'typeof' || operator === 'delete') {
        return { doc: concat(operator, ' ', wrap(operand, UNARY)), precedence: UNARY };
    }
    return { doc: concat(operator, wrap(operand, UNARY)), precedence: UNARY };
}

function is_none_literal(node: Node | null): boolean {
    return (
        node?.type === 'null' ||
        node?.type === 'undefined' ||
        (node?.type === 'identifier' && node.text === 'undefined')
    );
}

function is_string_like(node: Node | null): boolean {
    return node?.type === 'string' || node?.type === 'template_string';
}

function binary_expression(node: Node): Expr {
    const source_operator = node.fieldText('operator');
    const left_node = node.childForFieldName('left');
    const right_node = node.childForFieldName('right');
    if (!left_node || !right_node) return atom(raw(node));
    if (
        source_operator === '===' ||
        source_operator === '==' ||
        source_operator === '!==' ||
        source_operator === '!='
    ) {
        const negated = source_operator.charCodeAt(0) === 33;
        const test = none_comparison(left_node, right_node, negated) ?? typeof_test(left_node, right_node, negated);
        if (test) return test;
    }
    if (source_operator === '??') {
        // `?? null` only turns undefined into null, which pseudocode does not tell apart.
        const operands = flatten_operands(node, '??').filter(
            (operand, index) => index === 0 || !is_none_literal(operand),
        );
        const [first, ...rest] = operands.map(expression);
        // Both `or` and `??` group to the left, so a chain needs no parentheses.
        return rest.reduce<Expr>(
            (value, fallback) => F.otherwise({ ...value, precedence: Math.max(value.precedence, OR + 1) }, fallback),
            first as Expr,
        );
    }
    if (source_operator === 'instanceof' && F.name === 'python') {
        return atom(concat('isinstance(', expression(left_node).doc, ', ', expression(right_node).doc, ')'));
    }
    const [written, precedence] = BINARY[source_operator] ?? [source_operator, COMPARE];
    let operator = typeof written === 'function' ? written() : written;
    if (operator === '+' && (is_string_like(left_node) || is_string_like(right_node))) operator = F.concat_operator;
    if (precedence === OR || precedence === AND) {
        // `x !== null && x !== undefined` says the same thing twice once both read as "not none".
        const raw_operands = flatten_operands(node, source_operator);
        const seen = new Set<string>();
        const operands: Doc[] = [];
        for (let i = 0; i < raw_operands.length; i++) {
            const doc = wrap(expression(raw_operands[i] as Node), precedence + 1);
            const key = flat_text(doc);
            if (!seen.has(key)) {
                seen.add(key);
                operands.push(doc);
            }
        }
        if (operands.length === 1) return expression_of_operand(node, source_operator);
        const [first = '', ...rest] = operands;
        return {
            doc: group(first, indent(...rest.map((operand) => concat(line, operator, ' ', operand)))),
            precedence,
        };
    }
    const left_minimum = precedence === COMPARE ? COMPARE + 1 : precedence;
    const left = wrap(expression(left_node), left_minimum);
    const right = wrap(expression(right_node), precedence + 1);
    return { doc: concat(left, ` ${operator} `, right), precedence };
}

function expression_of_operand(node: Node, operator: string): Expr {
    const [first] = flatten_operands(node, operator);
    return first ? expression(first) : atom('');
}

function none_comparison(left: Node, right: Node, negated: boolean): Expr | undefined {
    const subject = is_none_literal(right) ? left : is_none_literal(left) ? right : undefined;
    if (!subject) return undefined;
    const doc = wrap(expression(subject), COMPARE + 1);
    return negated ? F.is_not_none(doc) : F.is_none(doc);
}

const PYTHON_TYPEOF: Record<string, string> = {
    string: 'str',
    number: 'float',
    boolean: 'bool',
    object: 'dict',
    bigint: 'int',
};
const PHP_TYPEOF: Record<string, string> = {
    string: 'is_string',
    number: 'is_numeric',
    boolean: 'is_bool',
    object: 'is_object',
    function: 'is_callable',
};

/** `typeof x === 'string'` reads as `isinstance(x, str)` / `is_string($x)`. */
function typeof_test(left: Node, right: Node, negated: boolean): Expr | undefined {
    const [check, literal] = left.type === 'unary_expression' ? [left, right] : [right, left];
    if (check.type !== 'unary_expression' || check.fieldText('operator') !== 'typeof') return undefined;
    const subject_node = check.childForFieldName('argument');
    const type = literal.type === 'string' ? literal.text.slice(1, -1) : undefined;
    if (!subject_node || !type || F.name === 'typescript') return undefined;
    const subject = expression(subject_node).doc;
    let test: Expr | undefined;
    if (type === 'undefined') return negated ? F.is_not_none(subject) : F.is_none(subject);
    if (F.name === 'python' && type === 'function') test = atom(concat('callable(', subject, ')'));
    else if (F.name === 'python' && PYTHON_TYPEOF[type])
        test = atom(concat('isinstance(', subject, ', ', PYTHON_TYPEOF[type], ')'));
    else if (F.name === 'php' && PHP_TYPEOF[type]) test = atom(concat(PHP_TYPEOF[type], '(', subject, ')'));
    if (!test) return undefined;
    return negated ? F.not(test) : test;
}

function flatten_operands(node: Node, operator: string): Node[] {
    if (node.type === 'parenthesized_expression') return [node];
    if (node.type !== 'binary_expression' || node.fieldText('operator') !== operator) return [node];
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    return [...(left ? flatten_operands(left, operator) : []), ...(right ? [right] : [])];
}

function ternary_expression(node: Node): Expr {
    const test = node.childForFieldName('condition');
    const yes = node.childForFieldName('consequence');
    const no = node.childForFieldName('alternative');
    if (!test || !yes || !no) return atom(raw(node));
    return F.ternary(expression(yes), expression(test), expression(no));
}

function augmented_assignment(node: Node): Expr {
    const operator = node.fieldText('operator') || '=';
    const left_node = node.childForFieldName('left');
    const right_node = node.childForFieldName('right');
    const left = left_node ? expression(left_node) : atom('');
    const right = right_node ? expression(right_node) : atom('');
    if (F.name === 'python' && ['??=', '||=', '&&='].includes(operator)) {
        const value =
            operator === '??='
                ? F.otherwise(left, right)
                : {
                      doc: concat(wrap(left, OR + 1), ` ${operator === '||=' ? F.or : F.and} `, wrap(right, OR + 1)),
                      precedence: OR,
                  };
        return { doc: F.assign(left.doc, value.doc), precedence: LAMBDA };
    }
    return { doc: concat(left.doc, ` ${operator} `, right.doc), precedence: LAMBDA };
}

function template_doc(node: Node): Doc {
    const parts: FormatPart[] = [];
    let has_value = false;
    for (const child of node.children) {
        if (child.type === '`') continue;
        if (child.type === 'template_substitution') {
            const inner = child.namedChildren.find((part) => !is_comment(part));
            parts.push({ value: inner ? flat(expression(inner).doc) : '' });
            has_value = true;
        } else {
            parts.push({ text: child.text });
        }
    }
    if (!has_value) {
        const text = parts.map((part) => ('text' in part ? part.text : '')).join('');
        if (!text.includes('\n') && !text.includes("'")) return `'${text}'`;
    }
    return F.format_string(parts);
}

function arguments_of(node: Node): Node[] {
    const list = node.childForFieldName('arguments');
    if (!list) return [];
    const children = list.namedChildren;
    for (let i = 0; i < children.length; i++) {
        if (is_comment(children[i] as Node)) return children.filter((child) => !is_comment(child));
    }
    return children;
}

const HUGGED_ARGUMENT_WIDTH = 60;

function arguments_doc(args: Node[]): Doc {
    const docs = args.map((arg) => expression(arg).doc);
    // Brace flavors close a callback's block and the call together: `run(() => {` ... `}, 120)`.
    if (F.name !== 'python') {
        let cb_index = -1;
        let cb_count = 0;
        for (let i = 0; i < args.length; i++) {
            if (is_block_callback(args[i] as Node)) {
                cb_index = i;
                cb_count++;
            }
        }
        if (cb_count === 1) {
            let all_short = true;
            for (let i = 0; i < docs.length; i++) {
                if (i === cb_index) continue;
                const d = docs[i] as Doc;
                if (has_hardline(d) || flat_length_gt(d, HUGGED_ARGUMENT_WIDTH)) {
                    all_short = false;
                    break;
                }
            }
            if (all_short) {
                return concat(
                    '(',
                    join(
                        ', ',
                        docs.map((doc, index) => (index === cb_index ? doc : flat(doc))),
                    ),
                    ')',
                );
            }
        }
    }
    if (docs.length === 1) {
        const only = docs[0] as Doc;
        if (!ends_with_brackets(only) && !has_hardline(only) && flat_length_gt(only, HUGGED_ARGUMENT_WIDTH)) {
            return bracketed('(', docs, ')');
        }
    }
    return argument_list(docs);
}

function is_block_callback(node: Node): boolean {
    return FUNCTION_VALUES.has(node.type) && node.childForFieldName('body')?.type === 'statement_block';
}

function call_expression(node: Node): Expr {
    const callee = node.childForFieldName('function');
    const argument_node = node.childForFieldName('arguments');
    if (!callee || !argument_node) return atom(raw(node));
    if (argument_node.type === 'template_string') return atom(raw(node));
    const args = arguments_of(node);
    const optional = F.name === 'typescript' && has_optional_chain(node) ? '?.' : '';
    if (callee.type === 'member_expression') {
        const special = method_call(callee, args);
        if (special) return special;
        const object = callee.childForFieldName('object');
        if (argument_node.type === 'arguments' && object && !is_namespace(object)) {
            return atom(chain_doc(chain_parts(node)));
        }
    }
    if (callee.type === 'identifier') {
        const name = callee.text;
        const is_value = is_value_name(name) && !is_function_name(name);
        const callee_doc = is_value
            ? F.variable(name)
            : is_type_name(name)
              ? type_name_doc(name)
              : type_ref(name, name, 'function');
        return atom(concat(callee_doc, optional, arguments_doc(args)));
    }
    if (callee.type === 'super') {
        const call = F.name === 'python' ? 'super().__init__' : F.name === 'php' ? 'parent::__construct' : 'super';
        return atom(concat(call, arguments_doc(args)));
    }
    if (callee.type === 'import') return atom(concat('import', arguments_doc(args)));
    return atom(concat(receiver_doc(expression(callee)), optional, arguments_doc(args)));
}

function method_call(callee: Node, args: Node[]): Expr | undefined {
    const receiver = callee.childForFieldName('object');
    const method = field_text(callee, 'property');
    const [first] = args;
    if (!receiver) return undefined;
    if (receiver.type === 'identifier' && receiver.text === 'console' && PRINT_METHODS.has(method)) {
        return atom(F.print(args.map((arg) => expression(arg).doc)));
    }
    if (has_optional_chain(callee)) return undefined;
    if ((method === 'map' || method === 'filter') && first && args.length === 1) {
        const comprehension = comprehension_expression(receiver, method, first);
        if (comprehension) return comprehension;
    }
    if ((method === 'some' || method === 'every') && first && args.length === 1) {
        const lambda = simple_lambda(first);
        if (lambda) {
            return F.any_all(method === 'some' ? 'any' : 'all', {
                value: wrap(lambda.value, TERNARY),
                parameter: lambda.parameter,
                source: expression(receiver),
                test: null,
            });
        }
    }
    if (method === 'includes' && first && args.length === 1 && F.name !== 'typescript') {
        const needle = wrap(expression(first), COMPARE + 1);
        if (F.name === 'php') return atom(concat('in_array(', needle, ', ', expression(receiver).doc, ')'));
        return { doc: concat(needle, ' in ', wrap(expression(receiver), COMPARE + 1)), precedence: COMPARE };
    }
    if (method === 'slice' && args.length <= 2 && F.name !== 'typescript') {
        const [start_node, end_node] = args;
        const start = start_node && start_node.text !== '0' ? expression(start_node).doc : null;
        const end = end_node ? expression(end_node).doc : null;
        return atom(F.slice(receiver_doc(expression(receiver)), start, end));
    }
    return undefined;
}

function lambda_parameter(node: Node): Doc {
    if (node.type === 'required_parameter' || node.type === 'optional_parameter') {
        return pattern_doc(node.childForFieldName('pattern'));
    }
    return pattern_doc(node);
}

/** `(x) => value` with one parameter and an expression body. */
function simple_lambda(node: Node): Lambda | undefined {
    if (node.type !== 'arrow_function') return undefined;
    const parameters = parameter_nodes(node);
    const [parameter] = parameters;
    const body = node.childForFieldName('body');
    if (parameters.length !== 1 || !parameter || !body || body.type === 'statement_block') return undefined;
    if (parameter.childForFieldName?.('value')) return undefined;
    const value = expression(body);
    if (has_hardline(value.doc)) return undefined;
    return { parameter: lambda_parameter(parameter), value };
}

function comprehension_expression(receiver: Node, method: string, callback: Node): Expr | undefined {
    if (method === 'map' && (callback.type === 'identifier' || callback.type === 'member_expression')) {
        return F.map_function(expression(callback).doc, expression(receiver));
    }
    const lambda = simple_lambda(callback);
    if (!lambda) return undefined;
    let source = receiver;
    let test: Expr | null = method === 'filter' ? lambda.value : null;
    if (method === 'map') {
        const inner = filter_step(receiver);
        const inner_lambda = inner ? simple_lambda(inner.callback) : undefined;
        if (inner && inner_lambda && flat_text(inner_lambda.parameter) === flat_text(lambda.parameter)) {
            test = inner_lambda.value;
            source = inner.receiver;
        }
    }
    const value = method === 'map' ? lambda.value : atom(lambda.parameter);
    return F.comprehension({
        value: wrap(value, TERNARY),
        parameter: lambda.parameter,
        source: expression(source),
        test,
    });
}

function filter_step(node: Node): { receiver: Node; callback: Node } | undefined {
    if (node.type !== 'call_expression') return undefined;
    const callee = node.childForFieldName('function');
    const args = arguments_of(node);
    if (callee?.type !== 'member_expression' || field_text(callee, 'property') !== 'filter' || args.length !== 1)
        return undefined;
    const receiver = callee.childForFieldName('object');
    return receiver && args[0] ? { receiver, callback: args[0] } : undefined;
}

function new_expression(node: Node): Expr {
    const constructor = node.childForFieldName('constructor');
    const args = arguments_of(node).map((arg) => expression(arg).doc);
    if (!constructor) return atom(raw(node));
    const type =
        constructor.type === 'identifier' ? type_name_doc(constructor.text) : wrap(expression(constructor), ATOM);
    return atom(F.instantiate(type, args));
}

function lambda_expression(node: Node): Expr {
    const params = parameter_nodes(node).map((parameter) => {
        const value = parameter.childForFieldName?.('value');
        const name = lambda_parameter(parameter);
        return value ? concat(name, ' = ', expression(value).doc) : name;
    });
    const body = node.childForFieldName('body');
    if (!body) return atom(raw(node));
    if (body.type !== 'statement_block') {
        const value = expression(body);
        return F.lambda(
            params,
            body.type === 'object' ? concat('(', value.doc, ')') : wrap(value, LAMBDA),
            is_async(node),
        );
    }
    const docs = body_docs(body);
    if (docs.length === 0) return F.lambda(params, F.name === 'python' ? F.none : '{}', is_async(node));
    return F.lambda(params, docs, is_async(node));
}

function object_doc(node: Node): Doc {
    const entries: [Doc, Doc][] = [];
    const spreads: Doc[] = [];
    const shorthand: Doc[] = [];
    const ordered: Doc[] = [];
    for (const child of node.namedChildren) {
        if (is_comment(child)) continue;
        if (child.type === 'spread_element') {
            const value = wrap(expression_of_first(child), ATOM);
            spreads.push(value);
            ordered.push(concat('...', value));
        } else if (child.type === 'shorthand_property_identifier') {
            entries.push([key_doc(child.text), F.variable(child.text)]);
            ordered.push(child.text);
            shorthand.push(child.text);
        } else if (child.type === 'pair') {
            const key = child.childForFieldName('key');
            const value = child.childForFieldName('value');
            const key_text = key?.type === 'computed_property_name' ? key.text : key_doc(key?.text ?? '');
            const value_doc = value ? expression(value).doc : '';
            entries.push([key_text, value_doc]);
            ordered.push(concat(key?.text ?? '', ': ', value_doc));
        } else if (child.type === 'method_definition') {
            const name = field_text(child, 'name');
            const value = lambda_expression(child).doc;
            entries.push([key_doc(name), value]);
            ordered.push(concat(name, ': ', value));
        } else {
            ordered.push(raw(child));
        }
    }
    if (F.name === 'typescript') {
        if (ordered.length === 0) return '{}';
        // Marked as bracketed so a lone object argument hugs its call's parentheses.
        return bracketed_group('{', indent(line, join(concat(',', line), ordered), if_break(',')), line, '}');
    }
    return F.dict(entries, spreads);
}

/** Object keys are bare names in TypeScript; Python and PHP maps need them quoted. */
function key_doc(text: string): Doc {
    if (F.name === 'typescript' || /^['"]/.test(text) || /^\d/.test(text)) return text;
    return `'${text}'`;
}

// ---------------------------------------------------------------- JSX

function jsx_doc(node: Node): Doc {
    if (node.type === 'jsx_self_closing_element') return group(jsx_tag(node, true));
    const open = node.childForFieldName('open_tag');
    const close = node.childForFieldName('close_tag');
    const children = jsx_children(node);
    const opening = node.type === 'jsx_fragment' ? '<>' : open ? jsx_tag(open, false) : '';
    const closing = node.type === 'jsx_fragment' ? '</>' : close ? close.text : '';
    if (children.length === 0) return concat(opening, closing);
    const docs = children.map((child) => child.doc);
    const multiline = children.length > 1 || docs.some(has_hardline) || has_hardline(opening);
    const close_at = mark(end_row(node) + 1);
    if (!multiline) {
        const [child] = children;
        return group(opening, indent(softline, mark((child?.row ?? 0) + 1), ...docs), softline, close_at, closing);
    }
    return concat(
        opening,
        indent(...children.map((child) => concat(hardline, mark(child.row + 1), child.doc))),
        hardline,
        close_at,
        closing,
    );
}

function jsx_children(node: Node): { doc: Doc; row: number }[] {
    const children: { doc: Doc; row: number }[] = [];
    for (const child of node.namedChildren) {
        if (child.type === 'jsx_opening_element' || child.type === 'jsx_closing_element') continue;
        if (child.type === 'jsx_text') {
            const lines = child.text.split('\n');
            for (const [index, text] of lines.entries()) {
                const trimmed = text.trim();
                if (trimmed) children.push({ doc: trimmed, row: child.startPosition.row + index });
            }
            continue;
        }
        if (child.type === 'jsx_expression') {
            const inner = child.namedChildren.find((part) => !is_comment(part));
            if (!inner) continue;
            children.push({ doc: concat('{', expression(inner).doc, '}'), row: child.startPosition.row });
            continue;
        }
        children.push({ doc: expression(child).doc, row: child.startPosition.row });
    }
    return children;
}

function jsx_tag(node: Node, self_closing: boolean): Doc {
    const name = node.childForFieldName('name');
    const name_text = name?.text ?? '';
    const name_doc = /^[A-Z]/.test(name_text) ? type_name_doc(name_text) : name_text;
    const attributes = node.namedChildren.filter((child) => child.id !== name?.id && child.type !== 'type_arguments');
    const close = self_closing ? ' />' : '>';
    if (attributes.length === 0) return concat('<', name_doc, close);
    return group(
        '<',
        name_doc,
        indent(
            ...attributes.map((attribute) =>
                concat(line, mark(attribute.startPosition.row + 1), jsx_attribute(attribute)),
            ),
        ),
        self_closing ? line : softline,
        self_closing ? '/>' : '>',
    );
}

function jsx_attribute(node: Node): Doc {
    if (node.type === 'jsx_expression') {
        const inner = node.namedChildren[0];
        return concat('{', inner ? expression(inner).doc : '', '}');
    }
    const [name, value] = node.namedChildren;
    if (!name) return node.text;
    if (!value) return name.text;
    if (value.type === 'jsx_expression') {
        const inner = value.namedChildren.find((part) => !is_comment(part));
        return concat(name.text, '={', inner ? expression(inner).doc : '', '}');
    }
    if (value.type === 'string') return concat(name.text, '=', value.text);
    return concat(name.text, '=', expression(value).doc);
}

function raw(node: Node): string {
    const column = node.startPosition.column;
    return node.text
        .split('\n')
        .map((text, index) => (index === 0 ? text : text.replace(new RegExp(`^ {0,${column}}`), '')))
        .join('\n');
}
