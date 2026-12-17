import { concat, type Doc, type_ref } from '../pretty_printer';
import { F } from '../flavor';
import type { Node } from '../tree';
import type { Uses } from '../types';

const INTEGER_TYPES = new Set(['i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize']);
const BUILTIN_TYPES: Record<string, () => string> = {
    String: () => F.types.str,
    str: () => F.types.str,
    char: () => F.types.str,
    bool: () => F.types.bool,
    f32: () => F.types.float,
    f64: () => F.types.float,
};

function builtin_type(name: string): string | undefined {
    return BUILTIN_TYPES[name]?.();
}
const LIST_TYPES = new Set(['Vec', 'VecDeque', 'LinkedList']);
const DICT_TYPES = new Set(['HashMap', 'BTreeMap', 'IndexMap']);
const SET_TYPES = new Set(['HashSet', 'BTreeSet', 'IndexSet']);
const TRANSPARENT_TYPES = new Set(['Result', 'Box', 'Arc', 'Rc', 'Cow']);
const NOT_LINKED = new Set(['Some', 'Ok', 'Err', 'None', 'Self', 'Option', 'Vec', 'String', 'Box', 'Default']);

export function is_type_name(name: string): boolean {
    if (name.length < 2) return false;
    const first = name.charCodeAt(0);
    if (first < 65 || first > 90) return false;
    for (let i = 1; i < name.length; i++) {
        const c = name.charCodeAt(i);
        if (c >= 97 && c <= 122) return !NOT_LINKED.has(name);
    }
    return false;
}

export function path_segments(node: Node | null | undefined): string[] {
    if (!node) return [];
    if (node.type === 'generic_type') return path_segments(node.childForFieldName('type'));
    if (node.type === 'scoped_identifier' || node.type === 'scoped_type_identifier') {
        const path = node.childForFieldName('path');
        const name = node.childForFieldName('name')?.text ?? '';
        return [...path_segments(path), name];
    }
    return [node.text];
}

export function path_doc(node: Node | null | undefined): Doc {
    return segments_doc(path_segments(node));
}

export function segments_doc(segments: string[]): Doc {
    const shown = segments[0] === 'crate' ? segments.slice(1) : segments;
    const type_index = shown.findIndex(is_type_name);
    if (type_index < 0) {
        const last = shown.at(-1) ?? '';
        if (shown.length > 1 && /^[a-z_][a-z0-9_]*$/.test(last)) {
            return type_ref(shown.join(F.module_separator), segments.join('::'), 'function');
        }
        return shown.join(F.module_separator);
    }
    const linked = shown.slice(0, type_index + 1);
    const written = segments.slice(0, segments.length - shown.length + type_index + 1);
    const rest_segments = shown.slice(type_index + 1);
    const rest: Doc[] = rest_segments.map((segment, index) => {
        if (index === rest_segments.length - 1 && /^[a-z_][a-z0-9_]*$/.test(segment)) {
            return concat(F.static_member, type_ref(segment, [...written, ...rest_segments].join('::'), 'function'));
        }
        return F.static_member + segment;
    });
    return concat(type_ref(linked.join(F.module_separator), written.join('::')), ...rest);
}

export function type_doc(node: Node | null | undefined): Doc {
    if (!node) return F.types.none;
    switch (node.type) {
        case 'primitive_type':
            if (INTEGER_TYPES.has(node.text)) return F.types.int;
            return builtin_type(node.text) ?? node.text;
        case 'type_identifier':
        case 'scoped_type_identifier': {
            const segments = path_segments(node);
            const name = segments.at(-1) ?? '';
            const builtin = segments.length === 1 ? builtin_type(name) : undefined;
            if (builtin) return builtin;
            return segments_doc(segments);
        }
        case 'generic_type':
            return generic_type_doc(node);
        case 'reference_type':
        case 'pointer_type':
            return type_doc(node.childForFieldName('type'));
        case 'array_type':
            return F.types.list(type_doc(node.childForFieldName('element')));
        case 'tuple_type':
            return F.types.tuple(node.namedChildren.map(type_doc));
        case 'unit_type':
            return F.types.none;
        case 'never_type':
            return F.types.never;
        case 'dynamic_type':
        case 'abstract_type':
            return type_doc(node.childForFieldName('trait') ?? node.namedChildren.at(-1));
        case 'bounded_type':
            return type_doc(node.namedChildren.find((child) => child.type !== 'lifetime'));
        case 'function_type': {
            const parameters = node.childForFieldName('parameters')?.namedChildren ?? [];
            const result = node.childForFieldName('return_type');
            return F.types.callable(parameters.map(type_doc), type_doc(result));
        }
        default:
            return node.text.replaceAll('::', F.module_separator);
    }
}

/**
 * Whether a type keeps something a plain list would lose: a set drops duplicates, a map keys its
 * entries. `Result<HashSet<_>, _>` and `Option<...>` look through to the collection.
 */
export function collection_kind(node: Node | null | undefined): 'set' | 'map' | undefined {
    if (node?.type !== 'generic_type' && node?.type !== 'type_identifier' && node?.type !== 'scoped_type_identifier')
        return undefined;
    const base = node.type === 'generic_type' ? node.childForFieldName('type') : node;
    const name = path_segments(base).at(-1) ?? '';
    if (SET_TYPES.has(name)) return 'set';
    if (DICT_TYPES.has(name)) return 'map';
    if (name !== 'Option' && !TRANSPARENT_TYPES.has(name)) return undefined;
    const first = node.childForFieldName('type_arguments')?.namedChildren.find((arg) => arg.type !== 'lifetime');
    return collection_kind(first);
}

function generic_type_doc(node: Node): Doc {
    const base = node.childForFieldName('type');
    const name = path_segments(base).at(-1) ?? '';
    const args = (node.childForFieldName('type_arguments')?.namedChildren ?? [])
        .filter((arg) => arg.type !== 'lifetime')
        .map(type_doc);
    const [first = F.types.none, second = F.types.none] = args;
    if (name === 'Option') return F.types.optional(first);
    if (LIST_TYPES.has(name)) return F.types.list(first);
    if (SET_TYPES.has(name)) return F.types.set(first);
    if (DICT_TYPES.has(name)) return F.types.dict(first, second);
    if (TRANSPARENT_TYPES.has(name)) return first;
    return F.types.generic(path_doc(base), args);
}

export function collect_uses(root: Node): Uses {
    const uses: Uses = { names: {}, globs: [] };
    for (const declaration of root.descendantsOfType('use_declaration')) {
        const argument = declaration.childForFieldName('argument');
        if (argument) collect_use(argument, [], uses);
    }
    return uses;
}

function collect_use(node: Node, prefix: string[], uses: Uses): void {
    switch (node.type) {
        case 'identifier':
        case 'scoped_identifier':
        case 'crate':
        case 'super': {
            const segments = [...prefix, ...node.text.split('::')];
            uses.names[segments.at(-1) ?? ''] = segments.join('::');
            return;
        }
        case 'self':
            if (prefix.length > 0) uses.names[prefix.at(-1) ?? ''] = prefix.join('::');
            return;
        case 'use_as_clause': {
            const path = node.childForFieldName('path');
            const alias = node.childForFieldName('alias');
            if (path && alias) uses.names[alias.text] = [...prefix, ...path.text.split('::')].join('::');
            return;
        }
        case 'use_wildcard': {
            const path = node.namedChildren[0];
            uses.globs.push([...prefix, ...(path ? path.text.split('::') : [])].join('::'));
            return;
        }
        case 'scoped_use_list': {
            const path = node.childForFieldName('path');
            const list = node.childForFieldName('list');
            const next = path ? [...prefix, ...path.text.split('::')] : prefix;
            if (list) collect_use(list, next, uses);
            return;
        }
        case 'use_list':
            for (const child of node.namedChildren) collect_use(child, prefix, uses);
            return;
    }
}
