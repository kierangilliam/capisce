import {
    concat,
    type Doc,
    flat_length_gt,
    flat_text,
    group,
    indent,
    join,
    line,
    softline,
    type_ref,
} from '../pretty_printer';
import { F } from '../flavor';
import type { Node } from '../tree';
import type { Uses } from '../types';

function predefined_type(name: string): string {
    switch (name) {
        case 'number':
            return F.types.float;
        case 'bigint':
            return F.types.int;
        case 'string':
            return F.types.str;
        case 'boolean':
            return F.types.bool;
        case 'any':
        case 'unknown':
            return F.types.any;
        case 'void':
        case 'undefined':
        case 'null':
            return F.types.none;
        case 'never':
            return F.types.never;
        default:
            return name;
    }
}
const LIST_TYPES = new Set(['Array', 'ReadonlyArray']);
const DICT_TYPES = new Set(['Record', 'Map', 'ReadonlyMap', 'WeakMap']);
const SET_TYPES = new Set(['Set', 'ReadonlySet', 'WeakSet']);
const TRANSPARENT_TYPES = new Set([
    'Promise',
    'PromiseLike',
    'Readonly',
    'Partial',
    'Required',
    'NonNullable',
    'Awaited',
]);
const NONE_TYPES = new Set(['null', 'undefined', 'void']);

/** Built-in globals that are never declared in the repository, so linking them leads nowhere. */
const NOT_LINKED = new Set([
    'Array',
    'Boolean',
    'Date',
    'Error',
    'JSON',
    'Map',
    'Math',
    'Number',
    'Object',
    'Promise',
    'Record',
    'RegExp',
    'Set',
    'String',
    'Symbol',
    'TypeError',
    'URL',
    'URLSearchParams',
    'WeakMap',
    'WeakSet',
    'Uint8Array',
    'HTMLElement',
    'Element',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'Partial',
    'Readonly',
    'Omit',
    'Pick',
]);

export function is_type_name(name: string): boolean {
    if (name.length < 2) return false;
    const first = name.charCodeAt(0);
    if (first < 65 || first > 90) return false;
    for (let i = 1; i < name.length; i++) {
        const c = name.charCodeAt(i);
        if (c >= 97 && c <= 122) return true;
    }
    return false;
}

export function type_name_doc(name: string): Doc {
    return NOT_LINKED.has(name) || !is_type_name(name) ? name : type_ref(name, name);
}

export function type_doc(node: Node | null | undefined): Doc {
    if (!node) return F.types.none;
    switch (node.type) {
        case 'type_annotation':
        case 'opting_type_annotation':
        case 'omitting_type_annotation':
        case 'asserts_annotation':
        case 'parenthesized_type':
        case 'readonly_type':
            return type_doc(node.namedChildren.at(-1));
        case 'predefined_type':
            return predefined_type(node.text);
        case 'literal_type': {
            const literal = node.namedChildren[0];
            if (literal && NONE_TYPES.has(literal.type)) return F.types.none;
            return literal?.type === 'true' || literal?.type === 'false' ? F.bool(literal.type === 'true') : node.text;
        }
        case 'null':
        case 'undefined':
            return F.types.none;
        case 'type_identifier':
            return type_name_doc(node.text);
        case 'nested_type_identifier':
            return node.text.replaceAll('.', F.module_separator);
        case 'generic_type':
            return generic_type_doc(node);
        case 'array_type':
            return F.types.list(type_doc(node.namedChildren[0]));
        case 'tuple_type':
            return F.types.tuple(node.namedChildren.map(type_doc));
        case 'optional_type':
            return F.types.optional(type_doc(node.namedChildren[0]));
        case 'rest_type':
            return concat('...', type_doc(node.namedChildren[0]));
        case 'union_type':
            return union_doc(node);
        case 'intersection_type':
            return join(' & ', node.namedChildren.map(type_doc));
        case 'function_type':
        case 'constructor_type': {
            const params = (node.childForFieldName('parameters')?.namedChildren ?? []).map((param) =>
                type_doc(param.childForFieldName('type')),
            );
            return F.types.callable(params, type_doc(node.childForFieldName('return_type')));
        }
        case 'object_type':
            return object_type_doc(node);
        default:
            return node.text;
    }
}

function generic_type_doc(node: Node): Doc {
    const name = node.childForFieldName('name')?.text ?? '';
    const args = (node.childForFieldName('type_arguments')?.namedChildren ?? []).map(type_doc);
    const [first = F.types.any, second = F.types.any] = args;
    if (LIST_TYPES.has(name)) return F.types.list(first);
    if (SET_TYPES.has(name)) return F.types.set(first);
    if (DICT_TYPES.has(name)) return F.types.dict(first, second);
    // `async` already says a function returns a promise, except in TypeScript, which writes both.
    const keeps_promise = F.name === 'typescript' && name.startsWith('Promise');
    if (TRANSPARENT_TYPES.has(name) && !keeps_promise) return first;
    const base = node.childForFieldName('name');
    return F.types.generic(base ? type_doc(base) : name, args);
}

function union_members(node: Node): Node[] {
    if (node.type !== 'union_type') return [node];
    return node.namedChildren.flatMap(union_members);
}

function is_none_type(node: Node): boolean {
    if (node.type === 'literal_type') return NONE_TYPES.has(node.namedChildren[0]?.type ?? '');
    return node.type === 'predefined_type' && NONE_TYPES.has(node.text);
}

/** TypeScript needs parentheses around a function type inside a union. */
function member_doc(node: Node): Doc {
    const doc = type_doc(node);
    return node.type === 'function_type' && F.name === 'typescript' ? concat('(', doc, ')') : doc;
}

/** A long union (often of object shapes) breaks one member per line. */
function breakable_union(members: Doc[]): Doc {
    const flat = F.types.union(members);
    if (members.length < 3 || !flat_length_gt(flat, 60)) return flat;
    const separator = flat_text(F.types.union(['', ''])).trim();
    return group(indent(softline, join(concat(line, `${separator} `), members)));
}

function union_doc(node: Node): Doc {
    const members = union_members(node);
    const rest = members.filter((member) => !is_none_type(member));
    if (rest.length === 0) return F.types.none;
    const inner = rest.length === 1 ? member_doc(rest[0] as Node) : breakable_union(rest.map(member_doc));
    return rest.length < members.length ? F.types.optional(inner) : inner;
}

/** The members of an object type or interface body, as `[name, type]` pairs. */
export function member_types(body: Node): [string, Doc][] {
    return body.namedChildren.flatMap((member) => {
        const field = member_type(member);
        return field ? [field] : [];
    });
}

/** One property, method or index signature as `[name, type]`; optional members get optional types. */
export function member_type(member: Node): [string, Doc] | null {
    if (member.type === 'property_signature') {
        const name = member.childForFieldName('name')?.text ?? '';
        const type_node = member.childForFieldName('type');
        const type = type_doc(type_node);
        return [name, is_optional(member) && !admits_none(type_node) ? F.types.optional(type) : type];
    }
    if (member.type === 'method_signature') {
        const params = (member.childForFieldName('parameters')?.namedChildren ?? []).map((param) =>
            type_doc(param.childForFieldName('type')),
        );
        return [
            member.childForFieldName('name')?.text ?? '',
            F.types.callable(params, type_doc(member.childForFieldName('return_type'))),
        ];
    }
    if (member.type === 'index_signature')
        return [`[${index_key(member)}]`, type_doc(member.childForFieldName('type'))];
    return null;
}

/** Whether a type already allows null or undefined (`T | null`), so marking it optional again would repeat that. */
export function admits_none(node: Node | null | undefined): boolean {
    const inner = node?.type === 'type_annotation' ? node.namedChildren.at(-1) : node;
    if (!inner) return false;
    return union_members(inner).some(is_none_type) || is_none_type(inner);
}

export function is_optional(node: Node): boolean {
    return node.hasChildOfType('?');
}

function index_key(member: Node): string {
    const name = member.childForFieldName('name')?.text ?? 'key';
    const index_type = member.childForFieldName('index_type');
    return index_type ? `${name}: ${flat_type(index_type)}` : name;
}

function flat_type(node: Node): string {
    const doc = type_doc(node);
    return typeof doc === 'string' ? doc : node.text;
}

function object_type_doc(node: Node): Doc {
    const members = node.namedChildren.filter((member) => member.type !== 'comment');
    const [only] = members;
    if (members.length === 1 && only?.type === 'index_signature') {
        const key = only.childForFieldName('index_type');
        return F.types.dict(key ? type_doc(key) : F.types.str, type_doc(only.childForFieldName('type')));
    }
    return F.types.record(member_types(node));
}

/**
 * Imports as `local name -> 'module::exported name'`, so symbol links can find where a name comes from.
 * Re-exports (`export { X } from`) are listed the same way, and `default` names what the file exports as
 * its default: a local name, or a `module::name` when that is itself imported.
 */
export function collect_uses(root: Node): Uses {
    const uses: Uses = { names: {}, globs: [] };
    const local_exports: [string, string][] = [];
    for (const statement of root.namedChildren) {
        const source = string_value(statement.childForFieldName('source'));
        if (statement.type === 'export_statement') {
            const clause = statement.namedChildren.find((child) => child.type === 'export_clause');
            for (const specifier of clause?.namedChildren ?? []) {
                if (specifier.type !== 'export_specifier') continue;
                const name = specifier.childForFieldName('name')?.text ?? '';
                const exported = specifier.childForFieldName('alias')?.text ?? name;
                if (source !== null) uses.names[exported] = `${source}::${name}`;
                else if (exported === 'default') local_exports.push([exported, name]);
            }
            if (source !== null && statement.hasChildOfType('*')) uses.globs.push(source);
            if (source === null && statement.hasChildOfType('default')) {
                const target = statement.childForFieldName('declaration') ?? statement.childForFieldName('value');
                const name = target?.type === 'identifier' ? target.text : target?.childForFieldName('name')?.text;
                if (name) local_exports.push(['default', name]);
            }
            continue;
        }
        if (source === null) continue;
        if (statement.type !== 'import_statement') continue;
        const clause = statement.namedChildren.find((child) => child.type === 'import_clause');
        for (const part of clause?.namedChildren ?? []) {
            if (part.type === 'identifier') uses.names[part.text] = `${source}::default`;
            if (part.type === 'namespace_import') {
                const name = part.namedChildren[0]?.text;
                if (name) uses.names[name] = source;
            }
            if (part.type !== 'named_imports') continue;
            for (const specifier of part.namedChildren) {
                if (specifier.type !== 'import_specifier') continue;
                const name = specifier.childForFieldName('name')?.text ?? '';
                const alias = specifier.childForFieldName('alias')?.text;
                uses.names[alias ?? name] = `${source}::${name}`;
            }
        }
    }
    for (const [exported, name] of local_exports) uses.names[exported] = uses.names[name] ?? name;
    return uses;
}

export function string_value(node: Node | null | undefined): string | null {
    if (!node || node.type !== 'string') return null;
    return node.text.slice(1, -1);
}
