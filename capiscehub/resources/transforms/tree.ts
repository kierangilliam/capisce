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

export type SerializedTree = {
    /** STRIDE int32s per node in pre-order; offsets and columns are UTF-16 code units. */
    nodes: Int32Array;
    /** Node kind names indexed by kind id. */
    kinds: string[];
    /** Field names indexed by field id (0 = no field). */
    fields: string[];
};

export class Tree {
    readonly source: string;
    readonly rootNode: Node;
    private readonly data: Int32Array;
    private readonly kinds: string[];
    readonly fields: string[];
    private readonly field_ids: Map<string, number>;
    private readonly cache: (Node | undefined)[];

    constructor(source: string, serialized: SerializedTree) {
        this.source = source;
        this.data = serialized.nodes;
        this.kinds = serialized.kinds;
        this.fields = serialized.fields;
        this.field_ids = new Map(serialized.fields.map((name, id) => [name, id]));
        this.cache = Array.from({ length: serialized.nodes.length / STRIDE });
        this.rootNode = this.node(0) as Node;
    }

    /** @internal */
    node(index: number): Node | null {
        if (index < 0 || index * STRIDE >= this.data.length) return null;
        return (this.cache[index] ??= new Node(this, index));
    }

    /** @internal */
    get(index: number, slot: number): number {
        return this.data[index * STRIDE + slot] as number;
    }

    /** @internal */
    kind(index: number): string {
        return this.kinds[this.get(index, KIND)] ?? 'ERROR';
    }

    /** @internal */
    field_id(name: string): number {
        return this.field_ids.get(name) ?? -1;
    }
}

export class Node {
    readonly tree: Tree;
    readonly id: number;
    private child_list: Node[] | undefined;
    private named_list: Node[] | undefined;

    constructor(tree: Tree, index: number) {
        this.tree = tree;
        this.id = index;
    }

    get type(): string {
        return this.tree.kind(this.id);
    }

    get grammarType(): string {
        return this.type;
    }

    get isNamed(): boolean {
        return (this.tree.get(this.id, FLAGS) & NAMED) !== 0;
    }

    get hasError(): boolean {
        return (this.tree.get(this.id, FLAGS) & HAS_ERROR) !== 0;
    }

    get isError(): boolean {
        return this.type === 'ERROR';
    }

    get isMissing(): boolean {
        return (this.tree.get(this.id, FLAGS) & MISSING) !== 0;
    }

    get isExtra(): boolean {
        return (this.tree.get(this.id, FLAGS) & EXTRA) !== 0;
    }

    get startIndex(): number {
        return this.tree.get(this.id, START);
    }

    get endIndex(): number {
        return this.tree.get(this.id, END);
    }

    get startPosition(): Point {
        return { row: this.tree.get(this.id, START_ROW), column: this.tree.get(this.id, START_COLUMN) };
    }

    get endPosition(): Point {
        return { row: this.tree.get(this.id, END_ROW), column: this.tree.get(this.id, END_COLUMN) };
    }

    get text(): string {
        return this.tree.source.slice(this.startIndex, this.endIndex);
    }

    get parent(): Node | null {
        return this.tree.node(this.tree.get(this.id, PARENT));
    }

    get children(): Node[] {
        if (this.child_list) return this.child_list;
        const list: Node[] = [];
        const end = this.tree.get(this.id, SUBTREE_END);
        for (let index = this.id + 1; index < end; index = this.tree.get(index, SUBTREE_END)) {
            list.push(this.tree.node(index) as Node);
        }
        return (this.child_list = list);
    }

    get namedChildren(): Node[] {
        return (this.named_list ??= this.children.filter((child) => child.isNamed));
    }

    get childCount(): number {
        return this.children.length;
    }

    get namedChildCount(): number {
        return this.namedChildren.length;
    }

    get firstChild(): Node | null {
        return this.children[0] ?? null;
    }

    get lastChild(): Node | null {
        return this.children.at(-1) ?? null;
    }

    get firstNamedChild(): Node | null {
        return this.namedChildren[0] ?? null;
    }

    get lastNamedChild(): Node | null {
        return this.namedChildren.at(-1) ?? null;
    }

    get nextSibling(): Node | null {
        return this.sibling(1, false);
    }

    get previousSibling(): Node | null {
        return this.sibling(-1, false);
    }

    get nextNamedSibling(): Node | null {
        return this.sibling(1, true);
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
        const field = this.tree.field_id(name);
        if (field < 0) return null;
        return this.children.find((child) => this.tree.get(child.id, FIELD) === field) ?? null;
    }

    childrenForFieldName(name: string): Node[] {
        const field = this.tree.field_id(name);
        return this.children.filter((child) => this.tree.get(child.id, FIELD) === field);
    }

    fieldNameForChild(index: number): string | null {
        const child = this.children[index];
        if (!child) return null;
        const field = this.tree.get(child.id, FIELD);
        return field > 0 ? (this.tree.fields[field] ?? null) : null;
    }

    descendantsOfType(types: string | string[]): Node[] {
        const wanted = typeof types === 'string' ? [types] : types;
        const found: Node[] = [];
        const end = this.tree.get(this.id, SUBTREE_END);
        for (let index = this.id + 1; index < end; index++) {
            if (wanted.includes(this.tree.kind(index))) found.push(this.tree.node(index) as Node);
        }
        return found;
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
