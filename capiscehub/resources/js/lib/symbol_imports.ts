// Finds where the names a Rust file imports are defined elsewhere in the repository, so a symbol popover can
// show types and functions from files the pull request never touched. Only paths inside the same crate
// (`crate::`, `super::`, `self::`) can be followed; anything from another crate stays unresolved. Other
// languages yield no lookups, so their symbol links resolve within the changed files only.

import type { RenderedFile, RenderedItem } from './rendered';

/** A name to look for, in the module at `root` + `modules` (a crate's `src/` directory and the module path under it). */
export type ImportLookup = { root: string; modules: string[]; name: string };

export type ResolvedImport = { path: string; rendered: RenderedFile; item: RenderedItem };

export type LoadRendered = (path: string) => Promise<RenderedFile | null>;

const MAX_REEXPORT_HOPS = 3;

/** The `src/` directory a file's crate starts from, and the file's module path below it. */
export function crate_module(path: string): { root: string; modules: string[] } | null {
    if (!path.endsWith('.rs')) return null;
    const segments = path.split('/');
    const src = segments.lastIndexOf('src', segments.length - 2);
    if (src < 0) return null;
    const root = segments.slice(0, src + 1).join('/') + '/';
    const modules = segments.slice(src + 1);
    const file = modules.pop()!.slice(0, -'.rs'.length);
    if (file !== 'mod' && !(modules.length === 0 && (file === 'lib' || file === 'main'))) modules.push(file);
    return { root, modules };
}

/** The files a module can live in, most likely first. */
export function module_files(root: string, modules: string[]): string[] {
    if (modules.length === 0) return [`${root}lib.rs`, `${root}main.rs`];
    const base = root + modules.join('/');
    return [`${base}.rs`, `${base}/mod.rs`];
}

/** Turns a `use` path written in `from_path` into a lookup, or null when it points outside the crate. */
export function lookup_for(from_path: string, written: string): ImportLookup | null {
    const here = crate_module(from_path);
    if (!here) return null;
    const segments = written.split('::').filter(Boolean);
    let modules: string[];
    if (segments[0] === 'crate') {
        modules = [];
        segments.shift();
    } else if (segments[0] === 'self' || segments[0] === 'super') {
        modules = [...here.modules];
        while (segments[0] === 'self' || segments[0] === 'super') {
            if (segments.shift() === 'super') {
                if (modules.length === 0) return null;
                modules.pop();
            }
        }
    } else {
        return null;
    }
    const name = segments.pop();
    if (!name) return null;
    return { root: here.root, modules: [...modules, ...segments], name };
}

/** The in-crate imports behind a file's symbol references that the file itself doesn't define. */
export function import_lookups(path: string, rendered: RenderedFile): ImportLookup[] {
    const local = new Set(rendered.items.map((item) => item.name));
    const seen = new Set<string>();
    const lookups: ImportLookup[] = [];
    const add = (lookup: ImportLookup | null) => {
        if (!lookup) return;
        // A type in the module path means the name is a method or variant on it, not an item of its own.
        if (lookup.modules.some((segment) => /^[A-Z]/.test(segment))) return;
        const key = lookup_key(lookup);
        if (seen.has(key)) return;
        seen.add(key);
        lookups.push(lookup);
    };
    for (const line of rendered.lines) {
        for (const ref of line.refs) {
            if (local.has(ref.name)) continue;
            const [first = '', ...rest] = ref.written_path.split('::');
            if ((rest.at(-1) ?? first) !== ref.name) continue;
            const imported = rendered.uses.names[first];
            if (imported) {
                add(lookup_for(path, [imported, ...rest].join('::')));
            } else if (rest.length > 0) {
                add(lookup_for(path, ref.written_path));
            } else {
                for (const glob of rendered.uses.globs) add(lookup_for(path, `${glob}::${ref.name}`));
            }
        }
    }
    return lookups;
}

export function lookup_key(lookup: ImportLookup): string {
    return `${lookup.root}${lookup.modules.join('::')}::${lookup.name}`;
}

/** Finds the item a lookup names, following `pub use` re-exports a few hops. */
export async function resolve_import(
    lookup: ImportLookup,
    load: LoadRendered,
    hops = 0,
): Promise<ResolvedImport | null> {
    for (const path of module_files(lookup.root, lookup.modules)) {
        const rendered = await load(path);
        if (!rendered) continue;
        const item = rendered.items.find((candidate) => candidate.name === lookup.name && candidate.parent === null);
        if (item) return { path, rendered, item };
        if (hops >= MAX_REEXPORT_HOPS) return null;
        const reexported = rendered.uses.names[lookup.name];
        // A re-export like `pub use user::User;` usually names a child module, so try it relative to this one.
        const onward = (reexported ? [reexported] : rendered.uses.globs.map((glob) => `${glob}::${lookup.name}`)).map(
            (written) => lookup_for(path, written) ?? lookup_for(path, `self::${written}`),
        );
        for (const next of onward) {
            if (!next) continue;
            const found = await resolve_import(next, load, hops + 1);
            if (found) return found;
        }
        return null;
    }
    return null;
}
