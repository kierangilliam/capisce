// The syntax pseudocode is written in. Every preset reads the source language's tree and says
// what the code does (a call, a loop, an early return); the flavor decides how that reads:
// Python-like (`if x is None:`), TypeScript-like (`if (x == null) {`) or PHP-like
// (`if ($x === null) {`). A reader picks one flavor and sees every language in it.

import {
    bracketed,
    concat,
    type Doc,
    ends_with_brackets,
    flat,
    flat_text,
    has_hardline,
    group,
    hardline,
    indent,
    join,
    line,
    mark,
    php_needs_semicolon,
    softline,
} from './pretty_printer';

export type FlavorName = 'python' | 'typescript' | 'php';
export const FLAVORS: FlavorName[] = ['python', 'typescript', 'php'];
export const DEFAULT_FLAVOR: FlavorName = 'python';

/** Binding strength, loosest first. Shared by every preset so `wrap` agrees across flavors. */
export const LAMBDA = 0;
export const TERNARY = 1;
export const OR = 2;
export const AND = 3;
export const NOT = 4;
export const COMPARE = 5;
export const BIT_OR = 6;
export const BIT_XOR = 7;
export const BIT_AND = 8;
export const SHIFT = 9;
export const ADD = 10;
export const MULTIPLY = 11;
export const UNARY = 12;
export const ATOM = 16;

export type Expr = { doc: Doc; precedence: number };

export function atom(doc: Doc): Expr {
    return { doc, precedence: ATOM };
}

export function wrap(expr: Expr, minimum: number): Doc {
    return expr.precedence < minimum ? concat('(', expr.doc, ')') : expr.doc;
}

/** One branch of an `if` chain. `at` is the source line its header comes from (0 = unknown). */
export type Branch = { condition: Doc | null; body: Doc[]; at: number };
/** One arm of a `match`/`switch`. A null pattern is the catch-all; a list is alternatives (`A | B`). */
export type Arm = { pattern: Doc | Doc[] | null; guard: Doc | null; body: Doc[]; at: number };
type ArmOrLine = Arm | { line: Doc };
/** A handler of a `try`. */
export type Catch = { binding: Doc | null; type: Doc | null; body: Doc[]; at: number };
export type Param = { name: Doc; type: Doc | null; default_value?: Doc | null; rest?: boolean };
export type FunctionShape = {
    name: Doc;
    params: Doc[];
    returns: Doc | null;
    is_async?: boolean;
    /** Declared inside a class, impl, trait or interface. */
    is_method?: boolean;
    /** Visibility as the source writes it: `pub`, `export`, `private`, ... or ''. */
    visibility?: string;
    is_static?: boolean;
    /** Generic parameters, already rendered (`T`, `K extends string`). */
    generics?: Doc[];
    /** The source language's own word (`fn`, `func`, `function`), for flavors with none of their own (Python). */
    keyword?: string;
};
export type Comprehension = { value: Doc; parameter: Doc; source: Expr; test: Expr | null };
export type FormatPart = { text: string } | { value: Doc; spec?: string; debug?: boolean };

export type Flavor = {
    name: FlavorName;
    /** Shiki language id to highlight the output with. */
    highlight: string;

    // Values
    none: string;
    bool(value: boolean): string;
    self: string;
    /** A local name: `$name` in PHP. Constants and type names are left alone. */
    variable(name: string): string;
    /** `.` or `->` before a field or method. */
    member: string;
    /** Between a type and something it owns (`Type.new`, `Type::new`). */
    static_member: string;
    /** Between module segments (`models.user`, `models\user`). */
    module_separator: string;
    /** A tuple field such as Rust's `.0`. */
    tuple_index(object: Doc, index: string): Doc;
    string(text: string): string;

    // Operators
    and: string;
    or: string;
    equals: string;
    not_equals: string;
    not(operand: Expr): Expr;
    is_none(subject: Doc): Expr;
    is_not_none(subject: Doc): Expr;
    /** `value or fallback`, `value ?? fallback`. */
    otherwise(value: Expr, fallback: Expr): Expr;
    /** `value or raise error`, `value ?? throw error`. */
    otherwise_raise(value: Expr, error: Expr): Expr;
    ternary(yes: Expr, test: Expr, no: Expr): Expr;
    one_of(subject: Doc, options: Doc[]): Expr;
    /** `(name := value)`; a binding inside an expression. */
    bind(name: Doc, value: Doc): Doc;
    /** String concatenation (PHP has its own operator). */
    concat_operator: string;

    // Collections
    list(items: Doc[]): Doc;
    repeat(item: Doc, count: Expr): Expr;
    tuple(items: Doc[]): Doc;
    /** A map literal; keys are rendered as written (quoted strings or names). */
    dict(entries: [key: Doc, value: Doc][], spread?: Doc[]): Doc;
    spread(value: Doc): Doc;
    /** Gathers items into a set or a map (`set(xs)`, `new Map(entries)`). */
    collection(kind: 'set' | 'map', items: Doc): Doc;
    slice(object: Doc, start: Doc | null, end: Doc | null): Doc;
    comprehension(parts: Comprehension): Expr;
    /** `any(... for x in xs)` / `xs.some(x => ...)`. */
    any_all(kind: 'any' | 'all', parts: Comprehension): Expr;
    map_function(fn: Doc, source: Expr): Expr;
    range(start: Doc, end: Doc): Doc;

    // Calls
    named_argument(name: string, value: Doc): Doc;
    /** Builds a value of a type from named fields (`User(name=n)`, `new User(name: $n)`). */
    construct(type: Doc, fields: [name: string, value: Doc][]): Doc;
    /** Builds a value from positional arguments (Go and TS literals, PHP `new`). */
    instantiate(type: Doc, args: Doc[]): Doc;
    lambda(params: Doc[], body: Doc | Doc[], is_async?: boolean): Expr;
    print(args: Doc[]): Doc;
    format_string(parts: FormatPart[]): Doc;
    await_value(value: Doc): Doc;

    // Statements
    comment(text: string): string;
    /** Wraps a statement that is not a block (PHP ends it with `;`). */
    statement(doc: Doc): Doc;
    block(header: Doc, body: Doc[]): Doc;
    if_chain(branches: Branch[]): Doc;
    while_loop(condition: Doc, body: Doc[]): Doc;
    forever(body: Doc[]): Doc;
    for_each(binding: Doc, iterable: Doc, body: Doc[]): Doc;
    /** `for i in range(a, b)`: a counting loop. */
    for_range(binding: Doc, start: Doc, end: Doc, body: Doc[]): Doc;
    /** `{ line }` entries (comments between arms) are kept as they are. */
    match(subject: Doc, arms: (Arm | { line: Doc })[]): Doc;
    try_catch(body: Doc[], catches: Catch[], finally_body: Doc[] | null): Doc;
    return_value(value: Doc | null): Doc;
    raise(error: Doc): Doc;
    assign(target: Doc, value: Doc): Doc;
    /** A new local (`x = 1`, `const x = 1`, `$x = 1`). `mutable` picks `let` over `const`. */
    declare(target: Doc, type: Doc | null, value: Doc | null, mutable?: boolean): Doc;
    assert(test: Doc, message?: Doc | null): Doc;
    decorator(name: Doc, args: Doc[] | null): Doc;
    defer(body: Doc): Doc;

    // Declarations
    function_header(shape: FunctionShape): Doc;
    /** A function with a body; `body` null is a declaration only. */
    function(shape: FunctionShape, body: Doc[] | null): Doc;
    param(param: Param): Doc;
    self_param: string | null;
    /** `keyword` is the source language's own word (`struct`, `class`, `union`), whatever the flavor. */
    class(name: Doc, body: Doc[], options?: { visibility?: string; extends?: Doc[]; keyword?: string }): Doc;
    field(name: Doc, type: Doc | null, value?: Doc | null): Doc;
    /** `keyword` is the source language's own word (`trait`, `interface`). */
    interface(name: Doc, body: Doc[], visibility?: string, keyword?: string): Doc;
    /** `variants` are lines built with `variant` (and comments). */
    enumeration(name: Doc, variants: Doc[], visibility?: string): Doc;
    /** One whole line of an enumeration. */
    variant(name: Doc, payload: Doc[] | null, value?: Doc | null): Doc;
    /** Rust's `impl Type` / `impl Trait for Type`. */
    implementation(type: Doc, trait: Doc | null, body: Doc[]): Doc;
    /** `keyword` is the source language's own word (`mod`, `namespace`). */
    module(name: Doc, body: Doc[], visibility?: string, keyword?: string): Doc;
    type_alias(name: Doc, type: Doc, visibility?: string): Doc;
    constant(name: Doc, type: Doc | null, value: Doc | null, visibility?: string): Doc;

    // Types
    types: {
        int: string;
        float: string;
        str: string;
        bool: string;
        none: string;
        never: string;
        any: string;
        bytes: string;
        list(of: Doc): Doc;
        set(of: Doc): Doc;
        dict(key: Doc, value: Doc): Doc;
        optional(of: Doc): Doc;
        union(of: Doc[]): Doc;
        tuple(of: Doc[]): Doc;
        callable(params: Doc[], returns: Doc): Doc;
        generic(base: Doc, args: Doc[]): Doc;
        /** A shape written inline (`{ id: int }`). */
        record(fields: [name: string, type: Doc][]): Doc;
    };
};

const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

/** `(a, b)` that breaks one argument to a line; a lone argument hugs the brackets. */
export function argument_list(docs: Doc[]): Doc {
    const [only] = docs;
    if (docs.length !== 1 || only === undefined) return bracketed('(', docs, ')');
    if (ends_with_brackets(only)) return concat('(', only, ')');
    if (has_hardline(only)) return concat('(', only, hardline, ')');
    return concat('(', flat(only), ')');
}

function body_lines(body: Doc[]): Doc {
    return join(hardline, body);
}

function is_blank(body: Doc[]): boolean {
    return body.every((doc) => typeof doc === 'string' && doc.trim() === '');
}

function at(line_number: number): Doc {
    return line_number > 0 ? mark(line_number) : '';
}

function wrapped_lambda_body(body: Doc | Doc[]): { single: Doc | null; lines: Doc[] } {
    if (!Array.isArray(body)) return { single: body, lines: [] };
    return { single: null, lines: body };
}

// ---------------------------------------------------------------- Python

function python_block(header: Doc, body: Doc[]): Doc {
    const lines = is_blank(body) ? [...body.filter((doc) => doc !== ''), 'pass'] : body;
    return concat(header, ':', indent(hardline, body_lines(lines)));
}

const python: Flavor = {
    name: 'python',
    highlight: 'python',
    none: 'None',
    bool: (value) => (value ? 'True' : 'False'),
    self: 'self',
    variable: (name) => name,
    member: '.',
    static_member: '.',
    module_separator: '.',
    tuple_index: (object, index) => concat(object, '.', index),
    string: (text) => text,

    and: 'and',
    or: 'or',
    equals: '==',
    not_equals: '!=',
    not: (operand) => ({ doc: concat('not ', wrap(operand, NOT)), precedence: NOT }),
    is_none: (subject) => ({ doc: concat(subject, ' is None'), precedence: COMPARE }),
    is_not_none: (subject) => ({ doc: concat(subject, ' is not None'), precedence: COMPARE }),
    otherwise: (value, fallback) => ({
        doc: group(wrap(value, OR), indent(line, 'or ', wrap(fallback, AND))),
        precedence: OR,
    }),
    otherwise_raise: (value, error) => ({
        doc: group(wrap(value, OR), indent(line, 'or raise ', wrap(error, AND))),
        precedence: OR,
    }),
    ternary: (yes, test, no) => ({
        doc: group(wrap(yes, OR), indent(line, 'if ', wrap(test, OR), line, 'else ', wrap(no, TERNARY))),
        precedence: TERNARY,
    }),
    one_of: (subject, options) => ({ doc: concat(subject, ' in (', join(', ', options), ')'), precedence: COMPARE }),
    bind: (name, value) => concat('(', name, ' := ', value, ')'),
    concat_operator: '+',

    list: (items) => bracketed('[', items, ']'),
    repeat: (item, count) => ({ doc: concat('[', item, '] * ', wrap(count, UNARY)), precedence: MULTIPLY }),
    tuple: (items) => {
        const [only] = items;
        if (items.length === 1 && only !== undefined) return concat('(', only, ',)');
        return bracketed('(', items, ')');
    },
    dict: (entries, spread = []) =>
        bracketed(
            '{',
            [...spread.map((value) => concat('**', value)), ...entries.map(([key, value]) => dict_entry(key, value))],
            '}',
        ),
    spread: (value) => concat('*', value),
    collection: (kind, items) => concat(kind === 'set' ? 'set(' : 'dict(', items, ')'),
    slice: (object, start, end) => concat(object, '[', start ?? '', ':', end ?? '', ']'),
    comprehension: ({ value, parameter, source, test }) => {
        const condition = test ? concat(line, 'if ', wrap(test, OR)) : '';
        const body = concat(value, line, 'for ', parameter, ' in ', wrap(source, OR), condition);
        return atom(group('[', indent(softline, body), softline, ']'));
    },
    any_all: (kind, { value, parameter, source }) => {
        const body = concat(value, line, 'for ', parameter, ' in ', wrap(source, OR));
        return atom(concat(kind, '(', group(indent(softline, body), softline), ')'));
    },
    map_function: (fn, source) => atom(concat('list', argument_list([concat('map', argument_list([fn, source.doc]))]))),
    range: (start, end) => concat('range(', start, ', ', end, ')'),

    named_argument: (name, value) => concat(name, '=', value),
    construct: (type, fields) => concat(type, argument_list(fields.map(([name, value]) => concat(name, '=', value)))),
    instantiate: (type, args) => concat(type, argument_list(args)),
    lambda: (params, body, is_async) => {
        const [only] = params;
        const bare = params.length === 1 && only !== undefined && /^(\w+|\(.*\))$/.test(flat_text(only));
        const head = concat(
            is_async ? 'async ' : '',
            bare ? (only as Doc) : concat('(', join(', ', params), ')'),
            ' =>',
        );
        const { single, lines } = wrapped_lambda_body(body);
        if (single !== null) return { doc: concat(head, ' ', single), precedence: LAMBDA };
        return { doc: concat(head, indent(hardline, body_lines(lines))), precedence: LAMBDA };
    },
    print: (args) => concat('print', argument_list(args)),
    format_string: (parts) =>
        'f"' +
        parts
            .map((part) => {
                if ('text' in part) return part.text.replaceAll('{', '{{').replaceAll('}', '}}');
                const value = flat_text(part.value);
                if (part.debug) return `{${value}!r}`;
                return part.spec ? `{${value}:${part.spec}}` : `{${value}}`;
            })
            .join('') +
        '"',
    await_value: (value) => value,

    comment: (text) => (text === '' ? '#' : `# ${text}`),
    statement: (doc) => doc,
    block: python_block,
    if_chain: (branches) =>
        join(
            hardline,
            branches.map((branch, index) => {
                const keyword = index === 0 ? 'if ' : branch.condition ? 'elif ' : 'else';
                return concat(at(branch.at), python_block(concat(keyword, branch.condition ?? ''), branch.body));
            }),
        ),
    while_loop: (condition, body) => python_block(concat('while ', condition), body),
    forever: (body) => python_block('while True', body),
    for_each: (binding, iterable, body) => python_block(group('for ', binding, ' in ', iterable), body),
    for_range: (binding, start, end, body) =>
        python_block(group('for ', binding, ' in ', python.range(start, end)), body),
    match: (subject, arms) =>
        python_block(
            group('match ', subject),
            arms.map((arm) =>
                'line' in arm
                    ? arm.line
                    : concat(
                          at(arm.at),
                          python_block(
                              group(
                                  'case ',
                                  Array.isArray(arm.pattern) ? join(' | ', arm.pattern) : (arm.pattern ?? '_'),
                                  arm.guard ? concat(' if ', arm.guard) : '',
                              ),
                              arm.body,
                          ),
                      ),
            ),
        ),
    try_catch: (body, catches, finally_body) =>
        join(hardline, [
            python_block('try', body),
            ...catches.map((handler) =>
                concat(
                    at(handler.at),
                    python_block(
                        concat(
                            'except',
                            handler.type ? concat(' ', handler.type) : '',
                            handler.binding ? concat(handler.type ? ' as ' : ' ', handler.binding) : '',
                        ),
                        handler.body,
                    ),
                ),
            ),
            ...(finally_body ? [python_block('finally', finally_body)] : []),
        ]),
    return_value: (value) => (value === null ? 'return' : concat('return ', value)),
    raise: (error) => concat('raise ', error),
    assign: (target, value) => concat(target, ' = ', value),
    declare: (target, type, value) => {
        const declared = type ? concat(target, ': ', type) : target;
        return value === null ? (type ? declared : concat(target, ' = None')) : concat(declared, ' = ', value);
    },
    assert: (test, message) => concat('assert ', test, message ? concat(', ', message) : ''),
    decorator: (name, args) => concat('@', name, args ? argument_list(args) : ''),
    defer: (body) => concat('defer ', body),

    function_header: (shape) =>
        group(
            shape.visibility ? `${shape.visibility} ` : '',
            shape.is_async ? 'async ' : '',
            shape.keyword ?? 'def',
            ' ',
            shape.name,
            shape.generics?.length ? concat('[', join(', ', shape.generics), ']') : '',
            bracketed('(', shape.params, ')'),
            shape.returns ? concat(' -> ', shape.returns) : '',
        ),
    function: (shape, body) => {
        const header = python.function_header(shape);
        if (body === null) return concat(header, ': ...');
        return python_block(header, body);
    },
    param: ({ name, type, default_value, rest }) =>
        concat(
            rest ? '*' : '',
            name,
            type ? concat(': ', type) : '',
            default_value ? concat(type ? ' = ' : '=', default_value) : '',
        ),
    self_param: 'self',
    class: (name, body, options = {}) =>
        python_block(
            concat(
                options.visibility ? `${options.visibility} ` : '',
                options.keyword ?? 'class',
                ' ',
                name,
                options.extends?.length ? concat('(', join(', ', options.extends), ')') : '',
            ),
            body,
        ),
    field: (name, type, value) => concat(name, type ? concat(': ', type) : '', value ? concat(' = ', value) : ''),
    interface: (name, body, visibility, keyword = 'interface') =>
        python_block(concat(visibility ? `${visibility} ` : '', keyword, ' ', name), body),
    enumeration: (name, variants, visibility) =>
        python_block(concat(visibility ? `${visibility} ` : '', 'enum ', name), variants),
    variant: (name, payload, value) => {
        if (value) return concat(name, ' = ', value);
        if (payload) return concat(name, bracketed('(', payload, ')'));
        return name;
    },
    implementation: (type, trait, body) =>
        python_block(trait ? concat('impl ', trait, ' for ', type) : concat('impl ', type), body),
    module: (name, body, visibility, keyword = 'module') =>
        python_block(concat(visibility ? `${visibility} ` : '', keyword, ' ', name), body),
    type_alias: (name, type, visibility) => concat(visibility ? `${visibility} ` : '', name, ' = ', type),
    constant: (name, type, value, visibility) =>
        concat(
            visibility ? `${visibility} ` : '',
            name,
            type ? concat(': ', type) : '',
            value ? concat(' = ', value) : '',
        ),

    types: {
        int: 'int',
        float: 'float',
        str: 'str',
        bool: 'bool',
        none: 'None',
        never: 'NoReturn',
        any: 'Any',
        bytes: 'bytes',
        list: (of) => concat('list[', of, ']'),
        set: (of) => concat('set[', of, ']'),
        dict: (key, value) => concat('dict[', key, ', ', value, ']'),
        optional: (of) => concat(of, ' | None'),
        union: (of) => join(' | ', of),
        tuple: (of) => concat('tuple[', join(', ', of), ']'),
        callable: (params, returns) => concat('Callable[[', join(', ', params), '], ', returns, ']'),
        generic: (base, args) => (args.length ? concat(base, '[', join(', ', args), ']') : base),
        record: (fields) =>
            concat(
                '{',
                join(
                    ', ',
                    fields.map(([name, type]) => concat(name, ': ', type)),
                ),
                '}',
            ),
    },
};

// ---------------------------------------------------------------- Brace flavors (TypeScript, PHP)

function brace_block(header: Doc, body: Doc[]): Doc {
    if (is_blank(body)) return concat(header, ' {}');
    return concat(header, ' {', indent(hardline, body_lines(body)), hardline, '}');
}

/** `} else {` style chains: each later header shares the line of the previous closing brace. */
function brace_chain(parts: { header: Doc; body: Doc[]; at: number }[]): Doc {
    const docs: Doc[] = [];
    for (const [index, part] of parts.entries()) {
        const open =
            index === 0
                ? concat(at(part.at), part.header, ' {')
                : concat(hardline, at(part.at), '} ', part.header, ' {');
        docs.push(open);
        if (!is_blank(part.body)) docs.push(indent(hardline, body_lines(part.body)));
    }
    docs.push(hardline, '}');
    return concat(...docs);
}

function c_style_chain(branches: Branch[]): Doc {
    return brace_chain(
        branches.map((branch, index) => ({
            header:
                index === 0
                    ? concat('if (', branch.condition ?? '', ')')
                    : branch.condition
                      ? concat('else if (', branch.condition, ')')
                      : 'else',
            body: branch.body,
            at: branch.at,
        })),
    );
}

function c_style_switch(subject: Doc, arms: ArmOrLine[], terminate: (doc: Doc) => Doc): Doc {
    return brace_block(
        group('switch (', subject, ')'),
        arms.map((arm) => {
            if ('line' in arm) return arm.line;
            const patterns = Array.isArray(arm.pattern) ? arm.pattern : [arm.pattern];
            const label =
                arm.pattern === null
                    ? 'default'
                    : join(
                          concat(':', hardline),
                          patterns.map((pattern) => concat('case ', pattern ?? '')),
                      );
            const guard = arm.guard ? concat(' if (', arm.guard, ')') : '';
            const body = arm.body.length > 0 ? [...arm.body] : [];
            const last = flat_text(body.at(-1) ?? '').trimStart();
            const ends = /^(return|throw|break|continue)\b/.test(last);
            if (!ends && body.length > 0) body.push(terminate('break'));
            return concat(at(arm.at), label, guard, ':', body.length ? indent(hardline, body_lines(body)) : '');
        }),
    );
}

function typescript_format_string(parts: FormatPart[]): string {
    if (parts.every((part) => 'text' in part)) {
        return `"${parts.map((part) => ('text' in part ? part.text : '')).join('')}"`;
    }
    const text = parts
        .map((part) => {
            if ('text' in part) return part.text.replaceAll('`', '\\`').replaceAll('${', '\\${');
            const value = flat_text(part.value);
            return part.debug ? `\${JSON.stringify(${value})}` : `\${${value}}`;
        })
        .join('');
    return '`' + text + '`';
}

const typescript: Flavor = {
    name: 'typescript',
    highlight: 'typescript',
    none: 'null',
    bool: (value) => (value ? 'true' : 'false'),
    self: 'this',
    variable: (name) => name,
    member: '.',
    static_member: '.',
    module_separator: '.',
    tuple_index: (object, index) => concat(object, '[', index, ']'),
    string: (text) => text,

    and: '&&',
    or: '||',
    equals: '===',
    not_equals: '!==',
    not: (operand) => ({ doc: concat('!', wrap(operand, UNARY)), precedence: UNARY }),
    is_none: (subject) => ({ doc: concat(subject, ' == null'), precedence: COMPARE }),
    is_not_none: (subject) => ({ doc: concat(subject, ' != null'), precedence: COMPARE }),
    otherwise: (value, fallback) => ({
        doc: group(wrap(value, OR + 1), indent(line, '?? ', wrap(fallback, OR + 1))),
        precedence: OR,
    }),
    otherwise_raise: (value, error) => ({
        doc: group(wrap(value, OR + 1), indent(line, '?? throw ', wrap(error, OR + 1))),
        precedence: OR,
    }),
    ternary: (yes, test, no) => ({
        doc: group(wrap(test, OR), indent(line, '? ', wrap(yes, OR), line, ': ', wrap(no, TERNARY))),
        precedence: TERNARY,
    }),
    one_of: (subject, options) => ({
        doc: concat(bracketed('[', options, ']'), '.includes(', subject, ')'),
        precedence: ATOM,
    }),
    bind: (name, value) => concat('(', name, ' = ', value, ')'),
    concat_operator: '+',

    list: (items) => bracketed('[', items, ']'),
    repeat: (item, count) => atom(concat('Array(', count.doc, ').fill(', item, ')')),
    tuple: (items) => bracketed('[', items, ']'),
    dict: (entries, spread = []) =>
        object_literal([
            ...spread.map((value) => concat('...', value)),
            ...entries.map(([key, value]) => dict_entry(key, value)),
        ]),
    spread: (value) => concat('...', value),
    collection: (kind, items) => concat(kind === 'set' ? 'new Set(' : 'new Map(', items, ')'),
    slice: (object, start, end) => {
        const args = end ? [start ?? '0', end] : start ? [start] : [];
        return concat(object, '.slice(', join(', ', args), ')');
    },
    comprehension: ({ value, parameter, source, test }) => {
        let chain: Doc = wrap(source, ATOM);
        const links: Doc[] = [];
        if (test) links.push(concat('.filter(', arrow(parameter, test.doc), ')'));
        if (flat_text(value) !== flat_text(parameter)) links.push(concat('.map(', arrow(parameter, value), ')'));
        if (links.length === 0) return atom(concat('[...', chain, ']'));
        if (links.length === 1) return atom(concat(chain, ...links));
        chain = group(chain, indent(...links.map((link) => concat(softline, link))));
        return atom(chain);
    },
    any_all: (kind, { value, parameter, source }) =>
        atom(concat(wrap(source, ATOM), kind === 'any' ? '.some(' : '.every(', arrow(parameter, value), ')')),
    map_function: (fn, source) => atom(concat(wrap(source, ATOM), '.map(', fn, ')')),
    range: (start, end) => concat('range(', start, ', ', end, ')'),

    named_argument: (name, value) => concat(name, ': ', value),
    construct: (type, fields) =>
        concat(
            'new ',
            type,
            '(',
            object_literal(
                fields.map(([name, value]) => (flat_text(value) === name ? name : concat(name, ': ', value))),
            ),
            ')',
        ),
    instantiate: (type, args) => concat('new ', type, argument_list(args)),
    lambda: (params, body, is_async) => {
        const head = concat(is_async ? 'async ' : '', '(', join(', ', params), ') =>');
        const { single, lines } = wrapped_lambda_body(body);
        if (single !== null) return { doc: concat(head, ' ', single), precedence: LAMBDA };
        return { doc: concat(head, ' {', indent(hardline, body_lines(lines)), hardline, '}'), precedence: LAMBDA };
    },
    print: (args) => concat('console.log', argument_list(args)),
    format_string: typescript_format_string,
    await_value: (value) => concat('await ', value),

    comment: (text) => (text === '' ? '//' : `// ${text}`),
    statement: (doc) => doc,
    block: brace_block,
    if_chain: c_style_chain,
    while_loop: (condition, body) => brace_block(concat('while (', condition, ')'), body),
    forever: (body) => brace_block('while (true)', body),
    for_each: (binding, iterable, body) => brace_block(group('for (const ', binding, ' of ', iterable, ')'), body),
    for_range: (binding, start, end, body) =>
        brace_block(group('for (let ', binding, ' = ', start, '; ', binding, ' < ', end, '; ', binding, '++)'), body),
    match: (subject, arms) => c_style_switch(subject, arms, (doc) => doc),
    try_catch: (body, catches, finally_body) =>
        brace_chain([
            { header: 'try', body, at: 0 },
            ...catches.map((handler) => ({
                header: concat('catch', handler.binding ? concat(' (', handler.binding, ')') : ''),
                body: handler.type
                    ? [typescript.comment(`${flat_text(handler.type)} only`), ...handler.body]
                    : handler.body,
                at: handler.at,
            })),
            ...(finally_body ? [{ header: 'finally', body: finally_body, at: 0 }] : []),
        ]),
    return_value: (value) => (value === null ? 'return' : concat('return ', value)),
    raise: (error) => concat('throw ', error),
    assign: (target, value) => concat(target, ' = ', value),
    declare: (target, type, value, mutable) =>
        concat(
            mutable || value === null ? 'let ' : 'const ',
            target,
            type ? concat(': ', type) : '',
            value === null ? '' : concat(' = ', value),
        ),
    assert: (test, message) => concat('assert(', test, message ? concat(', ', message) : '', ')'),
    decorator: (name, args) => concat('@', name, args ? argument_list(args) : ''),
    defer: (body) => concat('defer ', body),

    function_header: (shape) =>
        group(
            typescript_visibility(shape),
            shape.is_static && shape.is_method ? 'static ' : '',
            shape.is_async ? 'async ' : '',
            shape.is_method ? '' : 'function ',
            shape.name,
            shape.generics?.length ? concat('<', join(', ', shape.generics), '>') : '',
            bracketed('(', shape.params, ')'),
            shape.returns ? concat(': ', shape.returns) : '',
        ),
    function: (shape, body) => {
        const header = typescript.function_header(shape);
        return body === null ? header : brace_block(header, body);
    },
    param: ({ name, type, default_value, rest }) =>
        concat(
            rest ? '...' : '',
            name,
            type ? concat(': ', type) : '',
            default_value ? concat(' = ', default_value) : '',
        ),
    self_param: null,
    class: (name, body, options = {}) =>
        brace_block(
            concat(
                typescript_export(options.visibility),
                options.keyword ?? 'class',
                ' ',
                name,
                options.extends?.length ? concat(' extends ', join(', ', options.extends)) : '',
            ),
            body,
        ),
    field: (name, type, value) => concat(name, type ? concat(': ', type) : '', value ? concat(' = ', value) : ''),
    interface: (name, body, visibility, keyword = 'interface') =>
        brace_block(concat(typescript_export(visibility), keyword, ' ', name), body),
    enumeration: (name, variants, visibility) =>
        brace_block(concat(typescript_export(visibility), 'enum ', name), variants),
    variant: (name, payload, value) => {
        if (value) return concat(name, ' = ', value, ',');
        if (payload) return concat(name, bracketed('(', payload, ')'), ',');
        return concat(name, ',');
    },
    implementation: (type, trait, body) =>
        brace_block(trait ? concat('impl ', trait, ' for ', type) : concat('impl ', type), body),
    module: (name, body, visibility, keyword = 'namespace') =>
        brace_block(concat(typescript_export(visibility), keyword, ' ', name), body),
    type_alias: (name, type, visibility) => concat(typescript_export(visibility), 'type ', name, ' = ', type),
    constant: (name, type, value, visibility) =>
        concat(
            typescript_export(visibility),
            'const ',
            name,
            type ? concat(': ', type) : '',
            value ? concat(' = ', value) : '',
        ),

    types: {
        int: 'number',
        float: 'number',
        str: 'string',
        bool: 'boolean',
        none: 'void',
        never: 'never',
        any: 'unknown',
        bytes: 'Uint8Array',
        list: (of) => (/^[\w.]+$/.test(flat_text(of)) ? concat(of, '[]') : concat('Array<', of, '>')),
        set: (of) => concat('Set<', of, '>'),
        dict: (key, value) => concat('Map<', key, ', ', value, '>'),
        optional: (of) => concat(of, ' | null'),
        union: (of) => join(' | ', of),
        tuple: (of) => concat('[', join(', ', of), ']'),
        callable: (params, returns) =>
            concat(
                '(',
                join(
                    ', ',
                    params.map((param, index) => concat(`arg${index}: `, param)),
                ),
                ') => ',
                returns,
            ),
        generic: (base, args) => (args.length ? concat(base, '<', join(', ', args), '>') : base),
        record: (fields) =>
            concat(
                '{ ',
                join(
                    '; ',
                    fields.map(([name, type]) => concat(name, ': ', type)),
                ),
                ' }',
            ),
    },
};

function arrow(parameter: Doc, body: Doc): Doc {
    const text = flat_text(parameter);
    return concat(text.startsWith('(') ? parameter : concat('(', parameter, ')'), ' => ', body);
}

/** `key: value`, or just `key` when the value is a local of the same name (`{**user, headers}`). */
function dict_entry(key: Doc, value: Doc): Doc {
    return typeof key === 'string' && key === value ? key : concat(key, ': ', value);
}

function object_literal(entries: Doc[]): Doc {
    if (entries.length === 0) return '{}';
    return group('{', indent(line, join(concat(',', line), entries)), line, '}');
}

function typescript_export(visibility: string | undefined): string {
    if (!visibility) return '';
    return visibility.startsWith('pub') || visibility === 'export' ? 'export ' : '';
}

function typescript_visibility(shape: FunctionShape): string {
    const visibility = shape.visibility ?? '';
    if (!shape.is_method) return typescript_export(visibility);
    if (visibility.startsWith('pub') || visibility === '') return '';
    return `${visibility} `;
}

function php_visibility(visibility: string | undefined, is_method: boolean): string {
    if (!is_method) return '';
    if (!visibility || visibility === 'pub(crate)' || visibility === 'pub(super)')
        return visibility ? 'public ' : 'private ';
    if (visibility.startsWith('pub') || visibility === 'export') return 'public ';
    return `${visibility} `;
}

/** PHP only interpolates variables and properties; anything else is concatenated. */
function php_format_string(parts: FormatPart[]): string {
    const pieces: string[] = [];
    let literal = '';
    const flush = () => {
        if (literal !== '') pieces.push(`"${literal}"`);
        literal = '';
    };
    for (const part of parts) {
        if ('text' in part) {
            literal += part.text.replaceAll('$', '\\$');
            continue;
        }
        const value = flat_text(part.value);
        if (!part.debug && /^\$\w+(->\w+)*$/.test(value)) {
            literal += `{${value}}`;
            continue;
        }
        flush();
        pieces.push(part.debug ? `json_encode(${value})` : value);
    }
    flush();
    return pieces.length === 0 ? '""' : pieces.join(' . ');
}

const php: Flavor = {
    name: 'php',
    highlight: 'php',
    none: 'null',
    bool: (value) => (value ? 'true' : 'false'),
    self: '$this',
    variable: (name) => {
        if (name.length === 0) return '$';
        const first = name.charCodeAt(0);
        if (first >= 97 && first <= 122) return '$' + name;
        if (first === 36 || name === '_') return name;
        return CONSTANT.test(name) ? name : '$' + name;
    },
    member: '->',
    static_member: '::',
    module_separator: '\\',
    tuple_index: (object, index) => concat(object, '[', index, ']'),
    string: (text) => text,

    and: '&&',
    or: '||',
    equals: '===',
    not_equals: '!==',
    not: (operand) => ({ doc: concat('!', wrap(operand, UNARY)), precedence: UNARY }),
    is_none: (subject) => ({ doc: concat(subject, ' === null'), precedence: COMPARE }),
    is_not_none: (subject) => ({ doc: concat(subject, ' !== null'), precedence: COMPARE }),
    otherwise: (value, fallback) => ({
        doc: group(wrap(value, OR + 1), indent(line, '?? ', wrap(fallback, OR + 1))),
        precedence: OR,
    }),
    otherwise_raise: (value, error) => ({
        doc: group(wrap(value, OR + 1), indent(line, '?? throw ', wrap(error, OR + 1))),
        precedence: OR,
    }),
    ternary: (yes, test, no) => ({
        doc: group(wrap(test, OR), indent(line, '? ', wrap(yes, OR), line, ': ', wrap(no, TERNARY + 1))),
        precedence: TERNARY,
    }),
    one_of: (subject, options) => ({
        doc: concat('in_array(', subject, ', ', bracketed('[', options, ']'), ')'),
        precedence: ATOM,
    }),
    bind: (name, value) => concat('(', name, ' = ', value, ')'),
    concat_operator: '.',

    list: (items) => bracketed('[', items, ']'),
    repeat: (item, count) => atom(concat('array_fill(0, ', count.doc, ', ', item, ')')),
    tuple: (items) => bracketed('[', items, ']'),
    dict: (entries, spread = []) =>
        bracketed(
            '[',
            [
                ...spread.map((value) => concat('...', value)),
                ...entries.map(([key, value]) => concat(key, ' => ', value)),
            ],
            ']',
        ),
    spread: (value) => concat('...', value),
    collection: (kind, items) => (kind === 'set' ? concat('array_unique(', items, ')') : items),
    slice: (object, start, end) => {
        const offset = start ?? '0';
        if (!end) return concat('array_slice(', object, ', ', offset, ')');
        const length = start ? concat(end, ' - ', start) : end;
        return concat('array_slice(', object, ', ', offset, ', ', length, ')');
    },
    comprehension: ({ value, parameter, source, test }) => {
        let doc: Doc = source.doc;
        if (test) doc = concat('array_filter(', doc, ', fn(', parameter, ') => ', test.doc, ')');
        if (flat_text(value) !== flat_text(parameter))
            doc = concat('array_map(fn(', parameter, ') => ', value, ', ', doc, ')');
        return atom(group(doc));
    },
    any_all: (kind, { value, parameter, source }) =>
        atom(concat(kind === 'any' ? 'array_any(' : 'array_all(', source.doc, ', fn(', parameter, ') => ', value, ')')),
    map_function: (fn, source) => atom(concat('array_map(', fn, ', ', source.doc, ')')),
    range: (start, end) => concat('range(', start, ', ', end, ' - 1)'),

    named_argument: (name, value) => concat(name, ': ', value),
    construct: (type, fields) =>
        concat('new ', type, argument_list(fields.map(([name, value]) => concat(name, ': ', value)))),
    instantiate: (type, args) => concat('new ', type, argument_list(args)),
    lambda: (params, body, is_async) => {
        const prefix = is_async ? 'async ' : '';
        const { single, lines } = wrapped_lambda_body(body);
        if (single !== null)
            return { doc: concat(prefix, 'fn(', join(', ', params), ') => ', single), precedence: LAMBDA };
        return {
            doc: concat(
                prefix,
                'function (',
                join(', ', params),
                ') {',
                indent(hardline, body_lines(lines)),
                hardline,
                '}',
            ),
            precedence: LAMBDA,
        };
    },
    print: (args) => concat('echo ', join(', ', args)),
    format_string: php_format_string,
    await_value: (value) => concat('await ', value),

    comment: (text) => (text === '' ? '//' : `// ${text}`),
    statement: (doc) => (php_needs_semicolon(doc) ? concat(doc, ';') : doc),
    block: brace_block,
    if_chain: c_style_chain,
    while_loop: (condition, body) => brace_block(concat('while (', condition, ')'), body),
    forever: (body) => brace_block('while (true)', body),
    for_each: (binding, iterable, body) => brace_block(group('foreach (', iterable, ' as ', binding, ')'), body),
    for_range: (binding, start, end, body) =>
        brace_block(group('for (', binding, ' = ', start, '; ', binding, ' < ', end, '; ', binding, '++)'), body),
    match: (subject, arms) => c_style_switch(subject, arms, (doc) => concat(doc, ';')),
    try_catch: (body, catches, finally_body) =>
        brace_chain([
            { header: 'try', body, at: 0 },
            ...catches.map((handler) => ({
                header: concat(
                    'catch (',
                    handler.type ?? 'Throwable',
                    handler.binding ? concat(' ', handler.binding) : '',
                    ')',
                ),
                body: handler.body,
                at: handler.at,
            })),
            ...(finally_body ? [{ header: 'finally', body: finally_body, at: 0 }] : []),
        ]),
    return_value: (value) => (value === null ? 'return' : concat('return ', value)),
    raise: (error) => concat('throw ', error),
    assign: (target, value) => concat(target, ' = ', value),
    declare: (target, _type, value) => concat(target, ' = ', value ?? 'null'),
    assert: (test, message) => concat('assert(', test, message ? concat(', ', message) : '', ')'),
    decorator: (name, args) => concat('#[', name, args ? bracketed('(', args, ')') : '', ']'),
    defer: (body) => concat('defer ', body),

    function_header: (shape) =>
        group(
            php_visibility(shape.visibility, shape.is_method === true),
            shape.is_static ? 'static ' : '',
            shape.is_async ? 'async ' : '',
            'function ',
            shape.name,
            bracketed('(', shape.params, ')'),
            shape.returns ? concat(': ', shape.returns) : '',
        ),
    function: (shape, body) => {
        const header = php.function_header(shape);
        return body === null ? concat(header, ';') : brace_block(header, body);
    },
    param: ({ name, type, default_value, rest }) =>
        concat(
            type ? concat(type, ' ') : '',
            rest ? '...' : '',
            name,
            default_value ? concat(' = ', default_value) : '',
        ),
    self_param: null,
    class: (name, body, options = {}) =>
        brace_block(
            concat(
                options.keyword ?? 'class',
                ' ',
                name,
                options.extends?.length ? concat(' extends ', join(', ', options.extends)) : '',
            ),
            body,
        ),
    field: (name, type, value) =>
        concat(
            'public ',
            type ? concat(type, ' ') : '',
            typeof name === 'string' ? php.variable(name) : name,
            value ? concat(' = ', value) : '',
            ';',
        ),
    interface: (name, body, _visibility, keyword = 'interface') => brace_block(concat(keyword, ' ', name), body),
    enumeration: (name, variants) => brace_block(concat('enum ', name), variants),
    variant: (name, payload, value) => {
        if (value) return concat('case ', name, ' = ', value, ';');
        if (payload) return concat('case ', name, bracketed('(', payload, ')'), ';');
        return concat('case ', name, ';');
    },
    implementation: (type, trait, body) =>
        brace_block(trait ? concat('impl ', trait, ' for ', type) : concat('impl ', type), body),
    module: (name, body, _visibility, keyword = 'namespace') => brace_block(concat(keyword, ' ', name), body),
    type_alias: (name, type) => concat('type ', name, ' = ', type, ';'),
    constant: (name, type, value) =>
        concat('const ', type ? concat(type, ' ') : '', name, value ? concat(' = ', value) : '', ';'),

    types: {
        int: 'int',
        float: 'float',
        str: 'string',
        bool: 'bool',
        none: 'void',
        never: 'never',
        any: 'mixed',
        bytes: 'string',
        list: (of) => concat('array<', of, '>'),
        set: (of) => concat('array<', of, '>'),
        dict: (key, value) => concat('array<', key, ', ', value, '>'),
        optional: (of) => concat('?', of),
        union: (of) => join('|', of),
        tuple: (of) => concat('array{', join(', ', of), '}'),
        callable: () => 'callable',
        generic: (base, args) => (args.length ? concat(base, '<', join(', ', args), '>') : base),
        record: (fields) =>
            concat(
                'array{',
                join(
                    ', ',
                    fields.map(([name, type]) => concat(name, ': ', type)),
                ),
                '}',
            ),
    },
};

const BY_NAME: Record<FlavorName, Flavor> = { python, typescript, php };

/** The flavor every preset renders with; set once per render from the `flavor` option. */
export let F: Flavor = python;

export function flavor_named(name: unknown): Flavor {
    return BY_NAME[(typeof name === 'string' ? name.toLowerCase() : '') as FlavorName] ?? python;
}

export function use_flavor(name: unknown): Flavor {
    F = flavor_named(name);
    return F;
}
