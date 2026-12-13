// A read-only syntax tree shaped like web-tree-sitter's `Node`, backed by the flat
// node table the host serializes once per parse. Reading a property is an array lookup,
// so mappers can walk the tree as often as they like without crossing into the host.

export type Point = { row: number; column: number };

/** Layout of one node in `SerializedTree.nodes`; keep in sync with `src/transforms/syntax.rs`. */
export const STRIDE = 11;
const KIND = 0;
const FLAGS = 1;
const START = 2;
const END = 3;
const START_ROW = 4;
const START_COLUMN = 5;
const END_ROW = 6;
const END_COLUMN = 7;
const PARENT = 8;
const SUBTREE_END = 9;
const FIELD = 10;

const NAMED = 1;
const HAS_ERROR = 2;
const MISSING = 4;
const EXTRA = 8;

export type GrammarIndex = {
    kinds: string[];
    fields: string[];
    field_ids: Record<string, number>;
    kind_ids: Record<string, number | number[]>;
    kind_marks: Uint8Array;
    kind_stamp: number;
};

export function build_grammar_index(kinds: string[], fields: string[]): GrammarIndex {
    const field_ids: Record<string, number> = Object.create(null);
    for (let id = 0; id < fields.length; id++) {
        field_ids[fields[id] as string] = id;
    }
    const kind_ids: Record<string, number | number[]> = Object.create(null);
    for (let id = 0; id < kinds.length; id++) {
        const name = kinds[id] as string;
        const existing = kind_ids[name];
        if (existing === undefined) {
            kind_ids[name] = id;
        } else if (typeof existing === 'number') {
            kind_ids[name] = [existing, id];
        } else {
            existing.push(id);
        }
    }
    return {
        kinds,
        fields,
        field_ids,
        kind_ids,
        kind_marks: new Uint8Array(kinds.length),
        kind_stamp: 0,
    };
}

export type SerializedTree = {
    /** STRIDE int32s per node in pre-order; offsets and columns are UTF-16 code units. */
    nodes: Int32Array;
    /** Node kind names indexed by kind id. */
    kinds: string[];
    /** Field names indexed by field id (0 = no field). */
    fields: string[];
    /** Precomputed per-grammar index; built on demand when omitted. */
    grammar?: GrammarIndex;
};

export class Tree {
    readonly source: string;
    readonly rootNode: Node;
    /** @internal */
    readonly _data: Int32Array;
    /** @internal */
    readonly _kinds: string[];
    readonly fields: string[];
    /** @internal */
    readonly _grammar: GrammarIndex;
    /** @internal */
    readonly _field_ids: Record<string, number>;
    /** @internal */
    readonly _cache: (Node | undefined)[];

    constructor(source: string, serialized: SerializedTree) {
        this.source = source;
        this._data = serialized.nodes;
        this._kinds = serialized.kinds;
        this.fields = serialized.fields;
        const grammar = serialized.grammar ?? build_grammar_index(serialized.kinds, serialized.fields);
        this._grammar = grammar;
        this._field_ids = grammar.field_ids;
        this._cache = [];
        this._cache.length = serialized.nodes.length / STRIDE;
        this.rootNode = this.node(0) as Node;
    }

    /** @internal Breaks the `Tree <-> Node` cycle so QuickJS refcounting frees the tree immediately. */
    dispose(): void {
        this._cache.length = 0;
        (this as { rootNode: Node | null }).rootNode = null;
    }

    /** @internal */
    node(index: number): Node | null {
        if (index < 0 || index * STRIDE >= this._data.length) return null;
        let cached = this._cache[index];
        if (cached === undefined) {
            cached = new Node(this, index);
            this._cache[index] = cached;
        }
        return cached;
    }

    /** @internal */
    get(index: number, slot: number): number {
        return this._data[index * STRIDE + slot] as number;
    }

    /** @internal */
    kind(index: number): string {
        return this._kinds[this._data[index * STRIDE + KIND] as number] ?? 'ERROR';
    }

    /** @internal */
    field_id(name: string): number {
        const id = this._field_ids[name];
        return id === undefined ? -1 : id;
    }

    /** @internal Marks the kind IDs for `types` in `_grammar.kind_marks` and returns the active stamp. */
    _mark_kinds(types: string[]): number {
        const g = this._grammar;
        let stamp = g.kind_stamp + 1;
        if (stamp > 255) {
            g.kind_marks.fill(0);
            stamp = 1;
        }
        g.kind_stamp = stamp;
        const marks = g.kind_marks;
        const kind_ids = g.kind_ids;
        for (let i = 0; i < types.length; i++) {
            const entry = kind_ids[types[i] as string];
            if (entry === undefined) continue;
            if (typeof entry === 'number') {
                marks[entry] = stamp;
            } else {
                for (let j = 0; j < entry.length; j++) marks[entry[j] as number] = stamp;
            }
        }
        return stamp;
    }
}

export class Node {
    readonly tree: Tree;
    readonly id: number;
    /** @internal */
    readonly _off: number;
    readonly type: string;
    private child_list: Node[] | undefined;
    private named_list: Node[] | undefined;

    constructor(tree: Tree, index: number) {
        this.tree = tree;
        this.id = index;
        const off = index * STRIDE;
        this._off = off;
        this.type = tree._kinds[tree._data[off] as number] ?? 'ERROR';
    }

    get grammarType(): string {
        return this.type;
    }

    get isNamed(): boolean {
        return ((this.tree._data[this._off + FLAGS] as number) & NAMED) !== 0;
    }

    get hasError(): boolean {
        return ((this.tree._data[this._off + FLAGS] as number) & HAS_ERROR) !== 0;
    }

    get isError(): boolean {
        return this.type === 'ERROR';
    }

    get isMissing(): boolean {
        return ((this.tree._data[this._off + FLAGS] as number) & MISSING) !== 0;
    }

    get isExtra(): boolean {
        return ((this.tree._data[this._off + FLAGS] as number) & EXTRA) !== 0;
    }

    get startIndex(): number {
        return this.tree._data[this._off + START] as number;
    }

    get endIndex(): number {
        return this.tree._data[this._off + END] as number;
    }

    get startRow(): number {
        return this.tree._data[this._off + START_ROW] as number;
    }

    get startColumn(): number {
        return this.tree._data[this._off + START_COLUMN] as number;
    }

    get endRow(): number {
        return this.tree._data[this._off + END_ROW] as number;
    }

    get endColumn(): number {
        return this.tree._data[this._off + END_COLUMN] as number;
    }

    get startPosition(): Point {
        const data = this.tree._data;
        const off = this._off;
        return { row: data[off + START_ROW] as number, column: data[off + START_COLUMN] as number };
    }

    get endPosition(): Point {
        const data = this.tree._data;
        const off = this._off;
        return { row: data[off + END_ROW] as number, column: data[off + END_COLUMN] as number };
    }

    get text(): string {
        const data = this.tree._data;
        const off = this._off;
        return this.tree.source.slice(data[off + START] as number, data[off + END] as number);
    }

    get parent(): Node | null {
        return this.tree.node(this.tree._data[this._off + PARENT] as number);
    }

    get children(): Node[] {
        if (this.child_list !== undefined) return this.child_list;
        const list: Node[] = [];
        const tree = this.tree;
        const data = tree._data;
        const cache = tree._cache;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1; index < end; index = data[index * STRIDE + SUBTREE_END] as number) {
            let cached = cache[index];
            if (cached === undefined) {
                cached = new Node(tree, index);
                cache[index] = cached;
            }
            list.push(cached);
        }
        return (this.child_list = list);
    }

    get namedChildren(): Node[] {
        if (this.named_list !== undefined) return this.named_list;
        const list: Node[] = [];
        const tree = this.tree;
        const data = tree._data;
        const cache = tree._cache;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (((data[off + FLAGS] as number) & NAMED) !== 0) {
                let cached = cache[index];
                if (cached === undefined) {
                    cached = new Node(tree, index);
                    cache[index] = cached;
                }
                list.push(cached);
            }
            index = data[off + SUBTREE_END] as number;
        }
        return (this.named_list = list);
    }

    get childCount(): number {
        if (this.child_list !== undefined) return this.child_list.length;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        let count = 0;
        for (let index = this.id + 1; index < end; index = data[index * STRIDE + SUBTREE_END] as number) {
            count++;
        }
        return count;
    }

    get namedChildCount(): number {
        if (this.named_list !== undefined) return this.named_list.length;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        let count = 0;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (((data[off + FLAGS] as number) & NAMED) !== 0) count++;
            index = data[off + SUBTREE_END] as number;
        }
        return count;
    }

    get firstChild(): Node | null {
        if (this.child_list !== undefined) return this.child_list[0] ?? null;
        const first = this.id + 1;
        return first < (this.tree._data[this._off + SUBTREE_END] as number) ? this.tree.node(first) : null;
    }

    get lastChild(): Node | null {
        if (this.child_list !== undefined) return this.child_list[this.child_list.length - 1] ?? null;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        let last = -1;
        for (let index = this.id + 1; index < end; index = data[index * STRIDE + SUBTREE_END] as number) {
            last = index;
        }
        return last >= 0 ? this.tree.node(last) : null;
    }

    get firstNamedChild(): Node | null {
        if (this.named_list !== undefined) return this.named_list[0] ?? null;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (((data[off + FLAGS] as number) & NAMED) !== 0) return this.tree.node(index);
            index = data[off + SUBTREE_END] as number;
        }
        return null;
    }

    get lastNamedChild(): Node | null {
        if (this.named_list !== undefined) return this.named_list[this.named_list.length - 1] ?? null;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        let last = -1;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (((data[off + FLAGS] as number) & NAMED) !== 0) last = index;
            index = data[off + SUBTREE_END] as number;
        }
        return last >= 0 ? this.tree.node(last) : null;
    }

    get nextSibling(): Node | null {
        const data = this.tree._data;
        const parent = data[this._off + PARENT] as number;
        if (parent < 0) return null;
        const next = data[this._off + SUBTREE_END] as number;
        return next < (data[parent * STRIDE + SUBTREE_END] as number) ? this.tree.node(next) : null;
    }

    get previousSibling(): Node | null {
        return this.sibling(-1, false);
    }

    get nextNamedSibling(): Node | null {
        const data = this.tree._data;
        const parent = data[this._off + PARENT] as number;
        if (parent < 0) return null;
        const parent_end = data[parent * STRIDE + SUBTREE_END] as number;
        for (let index = data[this._off + SUBTREE_END] as number; index < parent_end;) {
            const off = index * STRIDE;
            if (((data[off + FLAGS] as number) & NAMED) !== 0) return this.tree.node(index);
            index = data[off + SUBTREE_END] as number;
        }
        return null;
    }

    get previousNamedSibling(): Node | null {
        return this.sibling(-1, true);
    }

    child(index: number): Node | null {
        return this.children[index] ?? null;
    }

    namedChild(index: number): Node | null {
        return this.namedChildren[index] ?? null;
    }

    childForFieldName(name: string): Node | null {
        const tree = this.tree;
        const field = tree._field_ids[name];
        if (field === undefined) return null;
        const data = tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (data[off + FIELD] === field) {
                const cache = tree._cache;
                let cached = cache[index];
                if (cached === undefined) {
                    cached = new Node(tree, index);
                    cache[index] = cached;
                }
                return cached;
            }
            index = data[off + SUBTREE_END] as number;
        }
        return null;
    }

    /** @internal Returns the source text of the first child with field `name`, or `''`, without allocating a `Node`. */
    fieldText(name: string): string {
        const tree = this.tree;
        const field = tree._field_ids[name];
        if (field === undefined) return '';
        const data = tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (data[off + FIELD] === field) {
                return tree.source.slice(data[off + START] as number, data[off + END] as number);
            }
            index = data[off + SUBTREE_END] as number;
        }
        return '';
    }

    childrenForFieldName(name: string): Node[] {
        const tree = this.tree;
        const field = tree._field_ids[name];
        if (field === undefined) return [];
        const found: Node[] = [];
        const data = tree._data;
        const cache = tree._cache;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (data[off + FIELD] === field) {
                let cached = cache[index];
                if (cached === undefined) {
                    cached = new Node(tree, index);
                    cache[index] = cached;
                }
                found.push(cached);
            }
            index = data[off + SUBTREE_END] as number;
        }
        return found;
    }

    fieldNameForChild(index: number): string | null {
        const child = this.children[index];
        if (!child) return null;
        const field = this.tree._data[child._off + FIELD] as number;
        return field > 0 ? (this.tree.fields[field] ?? null) : null;
    }

    descendantsOfType(types: string | string[]): Node[] {
        const tree = this.tree;
        const data = tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        const found: Node[] = [];
        if (typeof types === 'string') {
            const entry = tree._grammar.kind_ids[types];
            if (entry === undefined) return found;
            if (typeof entry === 'number') {
                for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
                    if (data[off] === entry) found.push(tree.node(index) as Node);
                }
                return found;
            }
            const stamp = tree._mark_kinds([types]);
            const marks = tree._grammar.kind_marks;
            for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
                if (marks[data[off] as number] === stamp) found.push(tree.node(index) as Node);
            }
            return found;
        }
        const stamp = tree._mark_kinds(types);
        const marks = tree._grammar.kind_marks;
        for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
            if (marks[data[off] as number] === stamp) found.push(tree.node(index) as Node);
        }
        return found;
    }

    /** @internal Returns the first descendant matching `type`, or null without scanning the rest. */
    firstDescendantOfType(type: string): Node | null {
        const tree = this.tree;
        const entry = tree._grammar.kind_ids[type];
        if (entry === undefined) return null;
        const data = tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        if (typeof entry === 'number') {
            for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
                if (data[off] === entry) return tree.node(index);
            }
            return null;
        }
        const stamp = tree._mark_kinds([type]);
        const marks = tree._grammar.kind_marks;
        for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
            if (marks[data[off] as number] === stamp) return tree.node(index);
        }
        return null;
    }

    /** @internal Checks whether any direct child has `type`, without allocating any `Node` or array. */
    hasChildOfType(type: string): boolean {
        const entry = this.tree._grammar.kind_ids[type];
        if (entry === undefined) return false;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        if (typeof entry === 'number') {
            for (let index = this.id + 1; index < end;) {
                const off = index * STRIDE;
                if (data[off] === entry) return true;
                index = data[off + SUBTREE_END] as number;
            }
            return false;
        }
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            if (entry.includes(data[off] as number)) return true;
            index = data[off + SUBTREE_END] as number;
        }
        return false;
    }

    /** @internal Checks whether any direct child has either `type_a` or `type_b` in one pass. */
    hasChildOfTypes2(type_a: string, type_b: string): boolean {
        const kind_ids = this.tree._grammar.kind_ids;
        const a = kind_ids[type_a];
        const b = kind_ids[type_b];
        if (a === undefined) return b !== undefined && this.hasChildOfType(type_b);
        if (b === undefined) return this.hasChildOfType(type_a);
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        if (typeof a === 'number' && typeof b === 'number') {
            for (let index = this.id + 1; index < end;) {
                const off = index * STRIDE;
                const k = data[off] as number;
                if (k === a || k === b) return true;
                index = data[off + SUBTREE_END] as number;
            }
            return false;
        }
        return this.hasChildOfType(type_a) || this.hasChildOfType(type_b);
    }

    /** @internal Returns the kind name of the last direct child, without allocating any `Node` or array. */
    lastChildType(): string | null {
        if (this.child_list !== undefined) return this.child_list[this.child_list.length - 1]?.type ?? null;
        const data = this.tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        let last_off = -1;
        for (let index = this.id + 1; index < end;) {
            const off = index * STRIDE;
            last_off = off;
            index = data[off + SUBTREE_END] as number;
        }
        return last_off >= 0 ? (this.tree._kinds[data[last_off] as number] ?? 'ERROR') : null;
    }

    /** @internal Checks whether any descendant has any of `types`, allocating zero `Node`s. */
    hasAnyDescendantOfTypes(types: string[]): boolean {
        const tree = this.tree;
        const stamp = tree._mark_kinds(types);
        const marks = tree._grammar.kind_marks;
        const data = tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
            if (marks[data[off] as number] === stamp) return true;
        }
        return false;
    }

    /** @internal Checks whether any descendant has `type` without allocating any `Node`. */
    hasDescendantOfType(type: string): boolean {
        const tree = this.tree;
        const entry = tree._grammar.kind_ids[type];
        if (entry === undefined) return false;
        const data = tree._data;
        const end = data[this._off + SUBTREE_END] as number;
        if (typeof entry === 'number') {
            for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
                if (data[off] === entry) return true;
            }
            return false;
        }
        const stamp = tree._mark_kinds([type]);
        const marks = tree._grammar.kind_marks;
        for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
            if (marks[data[off] as number] === stamp) return true;
        }
        return false;
    }

    /** @internal Checks whether any descendant of `type` has exact source text `text`, allocating zero `Node`s. */
    hasDescendantText(type: string, text: string): boolean {
        const tree = this.tree;
        const entry = tree._grammar.kind_ids[type];
        if (entry === undefined) return false;
        const data = tree._data;
        const source = tree.source;
        const text_len = text.length;
        const end = data[this._off + SUBTREE_END] as number;
        if (typeof entry === 'number') {
            for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
                if (data[off] === entry) {
                    const start = data[off + START] as number;
                    if ((data[off + END] as number) - start === text_len && source.startsWith(text, start)) {
                        return true;
                    }
                }
            }
            return false;
        }
        const stamp = tree._mark_kinds([type]);
        const marks = tree._grammar.kind_marks;
        for (let index = this.id + 1, off = index * STRIDE; index < end; index++, off += STRIDE) {
            if (marks[data[off] as number] === stamp) {
                const start = data[off + START] as number;
                if ((data[off + END] as number) - start === text_len && source.startsWith(text, start)) {
                    return true;
                }
            }
        }
        return false;
    }

    toString(): string {
        return `(${this.type})`;
    }

    private sibling(direction: 1 | -1, named: boolean): Node | null {
        const parent = this.parent;
        if (!parent) return null;
        const siblings = named ? parent.namedChildren : parent.children;
        const index = siblings.indexOf(this);
        if (index < 0) return null;
        return siblings[index + direction] ?? null;
    }
}
