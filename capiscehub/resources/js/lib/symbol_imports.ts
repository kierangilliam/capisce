// Finds where the names a file imports are defined elsewhere in the repository, so a symbol popover can
// show types and functions from files the pull request never touched. `import_lookups` turns a rendered
// file's unresolved refs and its `uses` into lookups (pure); `resolve_import` loads candidate files through
// `ImportSources` and finds the top-level item, following re-exports a few hops.
//
// - Rust: paths inside the same crate (`crate::`, `super::`, `self::`) and `pub use` re-exports. Other crates
//   stay unresolved.
// - TypeScript, JavaScript, TSX and Svelte: relative specifiers, plus `compilerOptions.paths` / `baseUrl`
//   aliases (`@/*`) from the nearest tsconfig.json or jsconfig.json, following one `extends`. Extensions,
//   `index.*` and `.js` written for a `.ts` source are tried. `export { X } from` and `export *` are followed,
//   and `default` finds the file's default export. Bare packages (`svelte`, `react`) and Vite-only aliases
//   stay unresolved, as do namespace imports (`ns.thing` isn't a ref).
// - Go: unqualified names in the other `.go` files of the same directory, and `pkg.Name` through the import
//   path once the nearest go.mod's module path is stripped. Packages outside the module stay unresolved, and
//   only a bounded number of files per directory is read.
//
// Exact files come from the commit's file listing (`paths`). Without it, TypeScript probes a few likely
// candidates and Go resolves nothing, since a package can't be found without listing its directory.

import { github_blob_api_url, github_tree_api_url } from './pseudocode';
import type { RenderedFile, RenderedItem } from './rendered';
import type { BlobResponse, PseudocodeFlavor } from './types';

export type ImportLookup =
    /** A name in the module at `root` + `modules` (a crate's `src/` directory and the module path under it). */
    | { kind: 'rust'; root: string; modules: string[]; name: string; local: string }
    /** What `specifier`, imported in `from`, exports as `name` (`default` for a default import). */
    | { kind: 'module'; from: string; specifier: string; name: string; local: string }
    /** `name` in the Go package at `package` (an import path), or in `from`'s own package when null. */
    | { kind: 'go'; from: string; package: string | null; name: string; local: string };

type RustLookup = Extract<ImportLookup, { kind: 'rust' }>;

export type ResolvedImport = { path: string; rendered: RenderedFile; item: RenderedItem };

export type LoadRendered = (path: string) => Promise<RenderedFile | null>;

export type ImportSources = {
    /** A file's pseudocode at the ref, or null when it doesn't exist or doesn't render. */
    render: LoadRendered;
    /** Every file path at the ref, or null when the listing isn't available. */
    paths?: () => Promise<ReadonlySet<string> | null>;
    /** A file's raw text, for config files such as tsconfig.json and go.mod. */
    text?: (path: string) => Promise<string | null>;
};

const MAX_REEXPORT_HOPS = 3;
/** Candidate files TypeScript tries one by one when there is no file listing to pick from. */
const MAX_MODULE_PROBES = 4;
/** Go files read per package directory, those named like the symbol first. */
const MAX_GO_PACKAGE_FILES = 12;
/** Directories walked up from a file looking for its tsconfig.json or go.mod. */
const MAX_CONFIG_DEPTH = 8;

const MODULE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|svelte)$/;
const MODULE_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.mjs', '.svelte'];
/** A `.js` specifier usually names the `.ts` source it compiles from. */
const SOURCE_FOR_OUTPUT: Record<string, string[]> = {
    '.js': ['.ts', '.tsx'],
    '.jsx': ['.tsx'],
    '.mjs': ['.mts'],
    '.cjs': ['.cts'],
};

// ---- Shared ------------------------------------------------------------------------------------------

/** The imports behind a file's symbol references that the file itself doesn't define. */
export function import_lookups(path: string, rendered: RenderedFile): ImportLookup[] {
    const local = new Set(rendered.items.map((item) => item.name));
    const seen = new Set<string>();
    const lookups: ImportLookup[] = [];
    const add = (lookup: ImportLookup | null) => {
        if (!lookup) return;
        const key = lookup_key(lookup);
        if (seen.has(key)) return;
        seen.add(key);
        lookups.push(lookup);
    };
    const each_ref = (visit: (ref: RenderedFile['lines'][number]['refs'][number]) => void) => {
        for (const line of rendered.lines) {
            for (const ref of line.refs) if (!local.has(ref.name)) visit(ref);
        }
    };

    if (path.endsWith('.rs')) {
        each_ref((ref) => {
            const [first = '', ...rest] = ref.written_path.split('::');
            if ((rest.at(-1) ?? first) !== ref.name) return;
            const imported = rendered.uses.names[first];
            const keep = (lookup: RustLookup | null) => {
                // A type in the module path means the name is a method or variant on it, not an item of its own.
                if (lookup?.modules.some((segment) => /^[A-Z]/.test(segment))) return;
                add(lookup);
            };
            if (imported) {
                keep(lookup_for(path, [imported, ...rest].join('::')));
            } else if (rest.length > 0) {
                keep(lookup_for(path, ref.written_path));
            } else {
                for (const glob of rendered.uses.globs) keep(lookup_for(path, `${glob}::${ref.name}`));
            }
        });
    } else if (MODULE_FILE.test(path)) {
        each_ref((ref) => {
            if (ref.written_path !== ref.name) return;
            const imported = split_written(rendered.uses.names[ref.name]);
            if (imported) add({ kind: 'module', from: path, ...imported, local: ref.name });
        });
    } else if (path.endsWith('.go')) {
        each_ref((ref) => {
            const [first = '', ...rest] = ref.written_path.split('::');
            if (rest.length === 1 && rest[0] === ref.name) {
                const imported = rendered.uses.names[first];
                if (imported) add({ kind: 'go', from: path, package: imported, name: ref.name, local: ref.name });
            } else if (rest.length === 0 && first === ref.name) {
                add({ kind: 'go', from: path, package: null, name: ref.name, local: ref.name });
                for (const glob of rendered.uses.globs) {
                    add({ kind: 'go', from: path, package: glob, name: ref.name, local: ref.name });
                }
            }
        });
    }
    return lookups;
}

export function lookup_key(lookup: ImportLookup): string {
    switch (lookup.kind) {
        case 'rust':
            return `${lookup.root}${lookup.modules.join('::')}::${lookup.name}`;
        case 'module': {
            const where = is_relative(lookup.specifier)
                ? join_path(dirname(lookup.from), lookup.specifier)
                : `${dirname(lookup.from)}:${lookup.specifier}`;
            return `module:${where}::${lookup.name}${lookup.local === lookup.name ? '' : ` as ${lookup.local}`}`;
        }
        case 'go':
            return `go:${lookup.package ?? `./${dirname(lookup.from)}`}::${lookup.name}`;
    }
}

/** Finds the item a lookup names, following re-exports a few hops. */
export async function resolve_import(
    lookup: ImportLookup,
    sources: ImportSources,
    hops = 0,
): Promise<ResolvedImport | null> {
    switch (lookup.kind) {
        case 'rust':
            return resolve_rust(lookup, sources.render, hops);
        case 'module':
            return resolve_module(lookup.from, lookup.specifier, lookup.name, sources, hops);
        case 'go':
            return resolve_go(lookup, sources);
    }
}

function top_level(rendered: RenderedFile, name: string, skip_kinds: string[] = []): RenderedItem | undefined {
    return rendered.items.find((item) => item.name === name && item.parent === null && !skip_kinds.includes(item.kind));
}

/** `'module::name'` split at its last `::`; null for a whole-module import (`import * as ns`). */
function split_written(written: string | undefined): { specifier: string; name: string } | null {
    if (!written) return null;
    const at = written.lastIndexOf('::');
    if (at < 0) return null;
    return { specifier: written.slice(0, at), name: written.slice(at + 2) };
}

export function dirname(path: string): string {
    const at = path.lastIndexOf('/');
    return at < 0 ? '' : path.slice(0, at);
}

/** Joins a relative path onto a repository directory, resolving `.` and `..`; null when it climbs out. */
export function join_path(dir: string, relative: string): string {
    const segments = dir ? dir.split('/') : [];
    for (const part of relative.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') segments.pop();
        else segments.push(part);
    }
    return segments.join('/');
}

/** Each directory from `dir` up to the repository root, nearest first. */
function ancestors(dir: string): string[] {
    const out: string[] = [];
    let current = dir;
    for (let depth = 0; depth < MAX_CONFIG_DEPTH; depth++) {
        out.push(current);
        if (current === '') break;
        current = dirname(current);
    }
    return out;
}

/** The nearest of `names` in `dir` or above it: from the listing, or by trying to read each one. */
async function nearest_file(
    dir: string,
    names: string[],
    sources: ImportSources,
): Promise<{ path: string; text: string } | null> {
    if (!sources.text) return null;
    const listed = (await sources.paths?.()) ?? null;
    for (const ancestor of ancestors(dir)) {
        for (const name of names) {
            const path = ancestor ? `${ancestor}/${name}` : name;
            if (listed && !listed.has(path)) continue;
            const text = await sources.text(path);
            if (text !== null) return { path, text };
        }
    }
    return null;
}

// ---- Rust --------------------------------------------------------------------------------------------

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
export function lookup_for(from_path: string, written: string): RustLookup | null {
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
    return { kind: 'rust', root: here.root, modules: [...modules, ...segments], name, local: name };
}

async function resolve_rust(lookup: RustLookup, load: LoadRendered, hops: number): Promise<ResolvedImport | null> {
    for (const path of module_files(lookup.root, lookup.modules)) {
        const rendered = await load(path);
        if (!rendered) continue;
        const item = top_level(rendered, lookup.name);
        if (item) return { path, rendered, item };
        if (hops >= MAX_REEXPORT_HOPS) return null;
        const reexported = rendered.uses.names[lookup.name];
        // A re-export like `pub use user::User;` usually names a child module, so try it relative to this one.
        const onward = (reexported ? [reexported] : rendered.uses.globs.map((glob) => `${glob}::${lookup.name}`)).map(
            (written) => lookup_for(path, written) ?? lookup_for(path, `self::${written}`),
        );
        for (const next of onward) {
            if (!next) continue;
            const found = await resolve_rust(next, load, hops + 1);
            if (found) return found;
        }
        return null;
    }
    return null;
}

// ---- TypeScript, JavaScript, Svelte ------------------------------------------------------------------

/** Path aliases from a tsconfig/jsconfig, with targets already made repository-relative. */
export type ModuleConfig = { paths: Record<string, string[]>; base_url: string | null };

function is_relative(specifier: string): boolean {
    return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../');
}

/** Parses JSON with comments and trailing commas, as tsconfig.json allows; null when it isn't valid. */
export function parse_jsonc(text: string): unknown {
    let out = '';
    let index = 0;
    while (index < text.length) {
        const char = text[index]!;
        if (char === '"') {
            const start = index++;
            while (index < text.length && text[index] !== '"') index += text[index] === '\\' ? 2 : 1;
            out += text.slice(start, ++index);
        } else if (char === '/' && text[index + 1] === '/') {
            while (index < text.length && text[index] !== '\n') index++;
        } else if (char === '/' && text[index + 1] === '*') {
            const end = text.indexOf('*/', index + 2);
            index = end < 0 ? text.length : end + 2;
        } else {
            out += char;
            index++;
        }
    }
    try {
        return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
    } catch {
        return null;
    }
}

/** Reads `compilerOptions.paths` and `baseUrl` from a config at `path`, resolving targets against it. */
export function module_config_from(path: string, json: unknown, inherited: ModuleConfig | null): ModuleConfig {
    const options = (json as { compilerOptions?: { paths?: unknown; baseUrl?: unknown } } | null)?.compilerOptions;
    const dir = dirname(path);
    const base_url = typeof options?.baseUrl === 'string' ? join_path(dir, options.baseUrl) : null;
    let paths = inherited?.paths ?? {};
    if (options?.paths && typeof options.paths === 'object') {
        // Targets are relative to baseUrl when there is one, otherwise to the config file itself.
        const against = base_url ?? dir;
        paths = Object.fromEntries(
            Object.entries(options.paths as Record<string, unknown>).map(([pattern, targets]) => [
                pattern,
                (Array.isArray(targets) ? targets : [])
                    .filter((target): target is string => typeof target === 'string')
                    .map((target) => join_path(against, target)),
            ]),
        );
    }
    return { paths, base_url: base_url ?? inherited?.base_url ?? null };
}

/** The repository paths a non-relative specifier may refer to under a config's aliases. */
export function alias_targets(specifier: string, config: ModuleConfig): string[] {
    const out: string[] = [];
    for (const [pattern, targets] of Object.entries(config.paths)) {
        const star = pattern.indexOf('*');
        if (star < 0) {
            if (pattern === specifier) out.push(...targets);
            continue;
        }
        const prefix = pattern.slice(0, star);
        const suffix = pattern.slice(star + 1);
        if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
        if (specifier.length < prefix.length + suffix.length) continue;
        const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
        out.push(...targets.map((target) => target.replace('*', matched)));
    }
    if (config.base_url !== null) out.push(join_path(config.base_url, specifier));
    return out;
}

/** The files a module path may be, most likely first. */
export function module_candidates(base: string): string[] {
    const out: string[] = [];
    const extension = base.match(/\.[a-z]+$/)?.[0] ?? '';
    if (MODULE_EXTENSIONS.includes(extension) || extension === '.cjs' || extension === '.cts') {
        out.push(base);
        const stem = base.slice(0, -extension.length);
        for (const source of SOURCE_FOR_OUTPUT[extension] ?? []) out.push(stem + source);
    }
    for (const candidate of MODULE_EXTENSIONS) out.push(base + candidate);
    for (const candidate of MODULE_EXTENSIONS) out.push(`${base}/index${candidate}`);
    return [...new Set(out)];
}

async function module_config(from: string, sources: ImportSources): Promise<ModuleConfig | null> {
    const found = await nearest_file(dirname(from), ['tsconfig.json', 'jsconfig.json'], sources);
    if (!found) return null;
    return read_module_config(found.path, found.text, sources, 0);
}

async function read_module_config(
    path: string,
    text: string,
    sources: ImportSources,
    depth: number,
): Promise<ModuleConfig> {
    const json = parse_jsonc(text) as { extends?: unknown } | null;
    let inherited: ModuleConfig | null = null;
    // Only a relative `extends` is followed; a package (`@tsconfig/svelte`) isn't in the repository.
    if (depth < 2 && typeof json?.extends === 'string' && is_relative(json.extends) && sources.text) {
        let parent = join_path(dirname(path), json.extends);
        if (!parent.endsWith('.json')) parent += '.json';
        const parent_text = await sources.text(parent);
        if (parent_text !== null) inherited = await read_module_config(parent, parent_text, sources, depth + 1);
    }
    return module_config_from(path, json, inherited);
}

/** The files to try for `specifier` imported in `from`, in order. */
async function module_targets(from: string, specifier: string, sources: ImportSources): Promise<string[]> {
    let bases: string[];
    if (is_relative(specifier)) {
        bases = [join_path(dirname(from), specifier)];
    } else if (specifier.startsWith('/') || specifier.includes(':')) {
        return [];
    } else {
        const config = await module_config(from, sources);
        bases = config ? alias_targets(specifier, config) : [];
    }
    const candidates = bases.flatMap(module_candidates);
    const listed = (await sources.paths?.()) ?? null;
    if (listed) return candidates.filter((path) => listed.has(path)).slice(0, 1);
    return candidates.slice(0, MAX_MODULE_PROBES);
}

async function resolve_module(
    from: string,
    specifier: string,
    name: string,
    sources: ImportSources,
    hops: number,
): Promise<ResolvedImport | null> {
    for (const path of await module_targets(from, specifier, sources)) {
        const rendered = await sources.render(path);
        if (!rendered) continue;
        return find_export(path, rendered, name, sources, hops);
    }
    return null;
}

/** The item a module file exports as `name`, through its re-exports. */
async function find_export(
    path: string,
    rendered: RenderedFile,
    name: string,
    sources: ImportSources,
    hops: number,
): Promise<ResolvedImport | null> {
    const written = rendered.uses.names[name];
    // `default` names a local item, or a `module::name` when the default export is itself imported.
    const own = name === 'default' ? (written && !written.includes('::') ? written : null) : name;
    const item = own ? top_level(rendered, own) : undefined;
    if (item) return { path, rendered, item };
    if (hops >= MAX_REEXPORT_HOPS) return null;
    const onward = split_written(written);
    if (onward) {
        const found = await resolve_module(path, onward.specifier, onward.name, sources, hops + 1);
        if (found) return found;
    }
    if (name === 'default') return null;
    for (const glob of rendered.uses.globs) {
        const found = await resolve_module(path, glob, name, sources, hops + 1);
        if (found) return found;
    }
    return null;
}

// ---- Go ----------------------------------------------------------------------------------------------

/** The module path a go.mod declares. */
export function go_module_path(go_mod: string): string | null {
    return go_mod.match(/^\s*module\s+("?)([^\s"]+)\1/m)?.[2] ?? null;
}

/** The repository directory an import path names, given the module path and the directory go.mod is in. */
export function go_package_dir(import_path: string, module_path: string, module_dir: string): string | null {
    if (import_path === module_path) return module_dir;
    if (!import_path.startsWith(`${module_path}/`)) return null;
    return join_path(module_dir, import_path.slice(module_path.length + 1));
}

/** The Go files of a package directory worth reading for `name`, likeliest first and bounded. */
export function go_package_files(paths: Iterable<string>, dir: string, name: string, from: string): string[] {
    const tests = from.endsWith('_test.go') && dirname(from) === dir;
    const wanted = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const files = [...paths].filter(
        (path) =>
            path !== from && path.endsWith('.go') && dirname(path) === dir && (tests || !path.endsWith('_test.go')),
    );
    const score = (path: string) => {
        const stem = path.slice(dir ? dir.length + 1 : 0, -'.go'.length).toLowerCase();
        if (stem === wanted || stem === wanted.replaceAll('_', '')) return 0;
        if (wanted.split('_').some((word) => word.length > 2 && stem.includes(word))) return 1;
        return 2;
    };
    return files
        .map((path) => ({ path, score: score(path) }))
        .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
        .slice(0, MAX_GO_PACKAGE_FILES)
        .map(({ path }) => path);
}

async function resolve_go(
    lookup: Extract<ImportLookup, { kind: 'go' }>,
    sources: ImportSources,
): Promise<ResolvedImport | null> {
    const listed = (await sources.paths?.()) ?? null;
    if (!listed) return null;
    let dir: string | null = dirname(lookup.from);
    if (lookup.package !== null) {
        const go_mod = await nearest_file(dirname(lookup.from), ['go.mod'], sources);
        const module_path = go_mod ? go_module_path(go_mod.text) : null;
        dir = go_mod && module_path ? go_package_dir(lookup.package, module_path, dirname(go_mod.path)) : null;
        // Only exported names are visible from another package.
        if (!/^[A-Z]/.test(lookup.name)) return null;
    }
    if (dir === null) return null;
    for (const path of go_package_files(listed, dir, lookup.name, lookup.from)) {
        const rendered = await sources.render(path);
        const item = rendered && top_level(rendered, lookup.name, ['method', 'impl']);
        if (rendered && item) return { path, rendered, item };
    }
    return null;
}

// ---- Loading -----------------------------------------------------------------------------------------

/**
 * Sources that read a repository at `git_ref` through the blob and tree APIs, each file once. `cached`
 * returns pseudocode a view already holds, so those files aren't fetched again. Imported files are only read
 * for their pseudocode, so they skip a view's blob cache; a missing file stays null.
 */
export function blob_import_sources(
    owner: string,
    name: string,
    git_ref: string,
    flavor: PseudocodeFlavor,
    cached: (path: string) => RenderedFile | null | undefined = () => undefined,
): ImportSources {
    const blobs = new Map<string, Promise<BlobResponse | null>>();
    let listing: Promise<ReadonlySet<string> | null> | null = null;
    const blob = (path: string) => {
        let pending = blobs.get(path);
        if (!pending) {
            pending = fetch(github_blob_api_url(owner, name, git_ref, path, flavor))
                .then(async (response) => (response.ok ? ((await response.json()) as BlobResponse) : null))
                .catch(() => null);
            blobs.set(path, pending);
        }
        return pending;
    };
    return {
        render: async (path) => cached(path) ?? (await blob(path))?.rendered ?? null,
        text: async (path) => (await blob(path))?.raw ?? null,
        paths: () =>
            (listing ??= fetch(github_tree_api_url(owner, name, git_ref))
                .then(async (response) =>
                    response.ok ? new Set(((await response.json()) as { paths: string[] }).paths) : null,
                )
                .catch(() => null)),
    };
}
