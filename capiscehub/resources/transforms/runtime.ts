// The plugin runtime evaluated inside the server's QuickJS sandbox. Built-in presets and
// repository scripts share one contract; see docs/transforms.md.

import * as doc from './pretty_printer';
import { build_grammar_index, type GrammarIndex, type SerializedTree, Tree } from './tree';
import type { PrintedLine, RenderedFile, RenderedItem } from './types';

export type Options = Record<string, unknown>;

export type TransformContext = {
    path: string;
    /** Grammar the tree was parsed with, or null when no grammar matches the file. */
    language: string | null;
    /** Effective options: preset defaults < plugin options < `.capisce/config.toml` options. */
    options: Options;
    /** Node-type handler overrides from the plugin (for presets that support them). */
    handlers: Record<string, unknown>;
    /** True when rendering a fragment (e.g. a snippet from the MCP endpoint) rather than a file. */
    snippet: boolean;
    parse(language: string, source: string): Tree;
    presets: Record<string, Preset>;
    doc: typeof doc;
};

/** What `transform` may return: a full rendering, bare lines, or plain text. */
export type TransformResult =
    | RenderedFile
    | { lines: (Partial<PrintedLine> & { text: string })[]; items?: RenderedItem[]; uses?: RenderedFile['uses'] }
    | { text: string }
    | string;

export type Preset = {
    name: string;
    language: string;
    defaults: Options;
    transform(tree: Tree, source: string, ctx: TransformContext): TransformResult;
    /** Ways to wrap a fragment so it parses, e.g. statements inside a function body. */
    snippet_wrappers?: [prefix: string, suffix: string][];
};

export type Plugin = {
    /** Grammar to parse with; defaults to the extended preset's language or the file extension. */
    language?: string;
    /** Built-in preset to start from. */
    extends?: string;
    options?: Options;
    handlers?: Record<string, unknown>;
    /** Full custom rendering. Without it, the extended preset renders with this plugin's options and handlers. */
    transform?(tree: Tree | null, source: string, ctx: TransformContext): TransformResult;
};

type Host = {
    parse(language: string, source: string): Int32Array;
    languages: Record<string, { kinds: string[]; fields: string[] }>;
};

type Request = {
    source: string;
    path: string;
    language: string | null;
    preset: string | null;
    options: Options;
    has_script: boolean;
    snippet: boolean;
};

type Response = { rendered: RenderedFile | null; text: string | null };

declare const __host: Host;

export const presets: Record<string, Preset> = {};

export function register_preset(preset: Preset): void {
    presets[preset.name] = preset;
}

const grammar_cache: Record<string, GrammarIndex> = Object.create(null);
let active_trees: Tree[] | null = null;

function grammar_for(language: string): GrammarIndex {
    let cached = grammar_cache[language];
    if (cached) return cached;
    const raw = __host.languages[language];
    if (!raw) throw new Error(`no grammar for language "${language}"`);
    cached = build_grammar_index(raw.kinds, raw.fields);
    grammar_cache[language] = cached;
    return cached;
}

export function parse(language: string, source: string): Tree {
    const grammar = grammar_for(language);
    const serialized: SerializedTree = {
        nodes: __host.parse(language, source),
        kinds: grammar.kinds,
        fields: grammar.fields,
        grammar,
    };
    const tree = new Tree(source, serialized);
    if (active_trees !== null) active_trees.push(tree);
    return tree;
}

/** Entry point the host calls after evaluating the optional repository script. */
export function run(request_json: string): string {
    const request = JSON.parse(request_json) as Request;
    const trees: Tree[] = [];
    active_trees = trees;
    try {
        const response = execute(request);
        if (response.rendered) {
            // Strip default-valued fields (`refs: []`, `item: null`) for smaller/faster JSON wire encoding;
            // Rust's `#[serde(default)]` restores them identically.
            const lines = response.rendered.lines;
            const compact: unknown[] = [];
            compact.length = lines.length;
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i] as PrintedLine;
                const has_refs = !Array.isArray(line.refs) || line.refs.length > 0;
                const has_item = line.item !== null && line.item !== undefined;
                if (!has_refs && !has_item) {
                    compact[i] = { text: line.text, source_line: line.source_line };
                } else if (!has_refs) {
                    compact[i] = { text: line.text, source_line: line.source_line, item: line.item };
                } else if (!has_item) {
                    compact[i] = { text: line.text, source_line: line.source_line, refs: line.refs };
                } else {
                    compact[i] = line;
                }
            }
            return JSON.stringify({
                rendered: { lines: compact, items: response.rendered.items, uses: response.rendered.uses },
                text: null,
            });
        }
        return JSON.stringify(response);
    } finally {
        active_trees = null;
        for (let i = 0; i < trees.length; i++) (trees[i] as Tree).dispose();
    }
}

function execute(request: Request): Response {
    const scope = globalThis as { plugin?: Plugin; transform?: unknown };
    if (request.has_script && !scope.plugin) {
        if (typeof scope.transform !== 'function') {
            throw new Error('script must set `globalThis.plugin` or define a global transform(source, path) function');
        }
        // Text-only scripts from before structured transforms: transform(source, path) -> string.
        const legacy = scope.transform as (source: string, path: string) => TransformResult;
        return normalize(legacy(request.source, request.path));
    }

    const plugin: Plugin = request.has_script ? (scope.plugin as Plugin) : { extends: request.preset ?? undefined };
    const base = plugin.extends ? presets[plugin.extends] : undefined;
    if (plugin.extends && !base) throw new Error(`unknown preset "${plugin.extends}"`);
    if (!base && !plugin.transform) throw new Error('plugin must set `extends` or define transform(tree, source, ctx)');

    const language = plugin.language ?? base?.language ?? request.language;
    const ctx: TransformContext = {
        path: request.path,
        language,
        options: { ...base?.defaults, ...plugin.options, ...request.options },
        handlers: plugin.handlers ?? {},
        snippet: request.snippet,
        parse,
        presets,
        doc,
    };
    const render = (source: string) => {
        const tree = language ? parse(language, source) : null;
        if (plugin.transform) return plugin.transform(tree, source, ctx);
        return (base as Preset).transform(tree as Tree, source, ctx);
    };

    if (request.snippet && language && base?.snippet_wrappers) {
        return render_snippet(request.source, language, base.snippet_wrappers, render);
    }
    const result = render(request.source);
    // Built-in presets already return normalized `RenderedFile` objects.
    if (!request.has_script && typeof result === 'object' && result !== null && 'lines' in result) {
        return { rendered: result as RenderedFile, text: null };
    }
    return normalize(result);
}

function normalize(result: TransformResult): Response {
    if (typeof result === 'string') return { rendered: null, text: result };
    if ('lines' in result) {
        const lines = result.lines.map((line) => ({
            text: String(line.text),
            source_line: line.source_line ?? 0,
            refs: line.refs ?? [],
            item: line.item ?? null,
        }));
        return {
            rendered: { lines, items: result.items ?? [], uses: result.uses ?? { names: {}, globs: [] } },
            text: null,
        };
    }
    if ('text' in result) return { rendered: null, text: String(result.text) };
    throw new Error('transform must return a string, { text }, or { lines }');
}

/**
 * Fragments (a lone method, a few statements) often do not parse at the top level. Try the
 * fragment as-is and inside each wrapper, keep the parse with the fewest errors, and strip the
 * wrapper's lines back out of the rendering.
 */
function render_snippet(
    source: string,
    language: string,
    wrappers: [string, string][],
    render: (source: string) => TransformResult,
): Response {
    let best = { prefix: '', suffix: '', errors: error_count(parse(language, source)) };
    for (const [prefix, suffix] of wrappers) {
        if (best.errors === 0) break;
        const errors = error_count(parse(language, prefix + source + suffix));
        if (errors < best.errors) best = { prefix, suffix, errors };
    }
    const response = normalize(render(best.prefix + source + best.suffix));
    if (!best.prefix || !response.rendered) return response;

    const offset = best.prefix.split('\n').length - 1;
    const last_line = offset + source.split('\n').length;
    const kept = response.rendered.lines.filter((line) => line.source_line > offset && line.source_line <= last_line);
    const indent = Math.min(
        ...kept
            .filter((line) => line.text.trim() !== '')
            .map((line) => line.text.length - line.text.trimStart().length),
    );
    const dedent = Number.isFinite(indent) ? indent : 0;
    const wrapper_items = new Set(
        response.rendered.items.filter((item) => item.start_line <= offset).map((item) => item.id),
    );
    return {
        rendered: {
            uses: response.rendered.uses,
            lines: kept.map((line) => ({
                text: line.text.slice(Math.min(dedent, line.text.length - line.text.trimStart().length)),
                source_line: line.source_line - offset,
                refs: line.refs.map((ref) => ({ ...ref, start: ref.start - dedent, end: ref.end - dedent })),
                item: line.item !== null && wrapper_items.has(line.item) ? null : line.item,
            })),
            items: response.rendered.items
                .filter((item) => !wrapper_items.has(item.id))
                .map((item) => ({
                    ...item,
                    start_line: item.start_line - offset,
                    end_line: Math.min(item.end_line - offset, last_line - offset),
                    parent: item.parent !== null && wrapper_items.has(item.parent) ? null : item.parent,
                })),
        },
        text: null,
    };
}

function error_count(tree: Tree): number {
    const root = tree.rootNode;
    if (!root.hasError) return 0;
    return root.descendantsOfType('ERROR').length + 1;
}
