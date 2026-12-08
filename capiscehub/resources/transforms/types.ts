// The output contract every transform (built-in preset or repo script) produces.
// The server serializes it as `rendered` on the blob response and the browser consumes it
// for display, line links, Cmd+I positioning, item folding, and symbol popovers.

export type RefKind = 'type' | 'function' | 'attribute';

/** A clickable symbol reference inside one output line (`start`/`end` are columns). */
export type TypeRef = { start: number; end: number; name: string; written_path: string; kind: RefKind };

/** One output line. `source_line` is the 1-based source line it came from (0 = unknown). */
export type PrintedLine = { text: string; source_line: number; refs: TypeRef[]; item: number | null };

/** A top-level or nested declaration (function, struct, impl, ...), in source line terms. */
export type RenderedItem = {
    id: number;
    kind: string;
    name: string;
    start_line: number;
    end_line: number;
    parent: number | null;
};

/** Imports in scope: local name -> written path, plus glob imports. Used to resolve symbol links. */
export type Uses = { names: Record<string, string>; globs: string[] };

export type RenderedFile = { lines: PrintedLine[]; uses: Uses; items: RenderedItem[] };
