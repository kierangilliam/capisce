import { concat, type Doc, type_ref } from '../pretty_printer';
import { F } from '../flavor';
import type { Node } from '../tree';
import type { Uses } from '../types';

const INTEGER_TYPES = new Set([
    'int',
    'int8',
    'int16',
    'int32',
    'int64',
    'uint',
    'uint8',
    'uint16',
    'uint32',
    'uint64',
    'uintptr',
    'byte',
]);
const BUILTIN_TYPES: Record<string, () => string> = {
    string: () => F.types.str,
    rune: () => F.types.str,
    bool: () => F.types.bool,
    float32: () => F.types.float,
    float64: () => F.types.float,
    any: () => F.types.any,
    error: () => 'error',
    complex64: () => 'complex',
    complex128: () => 'complex',
};

export function is_integer_type(name: string): boolean {
    return INTEGER_TYPES.has(name);
}

export function is_builtin_type(name: string): boolean {
    return INTEGER_TYPES.has(name) || name in BUILTIN_TYPES;
}

/** `orders.Refund` as the reader sees it, linked through the file's imports (`orders::Refund`). */
export function qualified_doc(package_name: string, name: string, kind: 'type' | 'function' = 'type'): Doc {
    return type_ref(`${package_name}${F.module_separator}${name}`, `${package_name}::${name}`, kind);
}

export function type_doc(node: Node | null | undefined): Doc {
    if (!node) return F.types.none;
    switch (node.type) {
        case 'type_identifier': {
            if (INTEGER_TYPES.has(node.text)) return F.types.int;
            const builtin = BUILTIN_TYPES[node.text];
            return builtin ? builtin() : type_ref(node.text, node.text);
        }
        case 'qualified_type':
            return qualified_doc(
                node.childForFieldName('package')?.text ?? '',
                node.childForFieldName('name')?.text ?? '',
            );
        case 'pointer_type':
        case 'parenthesized_type':
        case 'type_constraint':
            return type_doc(node.namedChildren[0]);
        case 'type_elem': {
            const parts = node.namedChildren.map(type_doc);
            return parts.length === 1 ? (parts[0] as Doc) : F.types.union(parts);
        }
        case 'slice_type':
        case 'array_type':
        case 'implicit_length_array_type': {
            const element = node.childForFieldName('element');
            if (element?.text === 'byte') return F.types.bytes;
            return F.types.list(type_doc(element));
        }
        case 'map_type': {
            const value = node.childForFieldName('value');
            const key = type_doc(node.childForFieldName('key'));
            if (value && is_empty_struct(value)) return F.types.set(key);
            return F.types.dict(key, type_doc(value));
        }
        case 'channel_type':
            return F.types.generic('chan', [type_doc(node.childForFieldName('value'))]);
        case 'function_type': {
            const params = parameter_types(node.childForFieldName('parameters'));
            const result = result_types(node.childForFieldName('result'));
            return F.types.callable(params, returns_doc(result) ?? F.types.none);
        }
        case 'interface_type':
            return node.namedChildren.length === 0 ? F.types.any : node.text;
        case 'struct_type':
            return F.types.record(struct_fields(node));
        case 'generic_type': {
            const args = (node.childForFieldName('type_arguments')?.namedChildren ?? []).map(type_doc);
            return F.types.generic(type_doc(node.childForFieldName('type')), args);
        }
        case 'negated_type':
            return concat('~', type_doc(node.namedChildren[0]));
        default:
            return node.text;
    }
}

export function is_empty_struct(node: Node): boolean {
    return node.type === 'struct_type' && (node.namedChildren[0]?.namedChildren.length ?? 0) === 0;
}

function struct_fields(node: Node): [string, Doc][] {
    const list = node.namedChildren.find((child) => child.type === 'field_declaration_list');
    return (list?.namedChildren ?? []).flatMap((field) => {
        if (field.type !== 'field_declaration') return [];
        const type = type_doc(field.childForFieldName('type'));
        const names = field.childrenForFieldName('name');
        if (names.length === 0) return [[field.childForFieldName('type')?.text ?? '', type] as [string, Doc]];
        return names.map((name) => [name.text, type] as [string, Doc]);
    });
}

function parameter_types(list: Node | null): Doc[] {
    return (list?.namedChildren ?? []).flatMap((parameter) => {
        if (parameter.type !== 'parameter_declaration' && parameter.type !== 'variadic_parameter_declaration')
            return [];
        const type = type_doc(parameter.childForFieldName('type'));
        const count = Math.max(1, parameter.childrenForFieldName('name').length);
        return Array.from({ length: count }, () => type);
    });
}

/** The result types of a signature, one node per value (`(a, b int)` gives two). */
export function result_types(result: Node | null): Node[] {
    if (!result) return [];
    if (result.type !== 'parameter_list') return [result];
    return result.namedChildren.flatMap((parameter) => {
        const type = parameter.childForFieldName('type');
        if (!type) return [];
        const count = Math.max(1, parameter.childrenForFieldName('name').length);
        return Array.from({ length: count }, () => type);
    });
}

/** What a function returns once a trailing `error` is read as "may raise". */
export function returns_doc(types: Node[]): Doc | null {
    const shown = types.at(-1)?.text === 'error' ? types.slice(0, -1) : types;
    if (shown.length === 0) return null;
    if (shown.length === 1) return type_doc(shown[0]);
    return F.types.tuple(shown.map(type_doc));
}

/** `import alias "path"`: local package name to import path, so `orders.Refund` links. */
export function collect_uses(root: Node): Uses {
    const uses: Uses = { names: {}, globs: [] };
    for (const spec of root.descendantsOfType('import_spec')) {
        const path = (spec.childForFieldName('path')?.text ?? '').replace(/^["`]|["`]$/g, '');
        const alias = spec.childForFieldName('name');
        if (alias?.type === 'dot') uses.globs.push(path);
        else if (alias?.type === 'package_identifier') uses.names[alias.text] = path;
        else if (!alias) uses.names[package_name_of(path)] = path;
    }
    return uses;
}

function package_name_of(path: string): string {
    const segments = path.split('/');
    let last = segments.at(-1) ?? path;
    if (/^v\d+$/.test(last) && segments.length > 1) last = segments.at(-2) ?? last;
    return last
        .replace(/\.v\d+$/, '')
        .replace(/^go-/, '')
        .replaceAll('-', '_');
}
