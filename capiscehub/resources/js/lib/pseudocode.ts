import type { PseudocodeFlavor } from './types';

/** Source languages the server renders as pseudocode, by file extension. */
const SOURCE_LANGUAGES: Record<string, string> = {
    rs: 'Rust',
    go: 'Go',
    ts: 'TypeScript',
    mts: 'TypeScript',
    cts: 'TypeScript',
    tsx: 'TSX',
    js: 'JavaScript',
    mjs: 'JavaScript',
    cjs: 'JavaScript',
    jsx: 'JSX',
    svelte: 'Svelte',
};

export const FLAVORS: PseudocodeFlavor[] = ['python', 'typescript', 'php'];

export const FLAVOR_LABELS: Record<PseudocodeFlavor, string> = {
    python: 'Python',
    typescript: 'TypeScript',
    php: 'PHP',
};

export const FLAVOR_BLURBS: Record<PseudocodeFlavor, string> = {
    python: 'Indentation, and/or/not, None',
    typescript: 'Braces, const, ===, null',
    php: 'Braces, $variables, ->',
};

/** Whether a file is shown as pseudocode or as its own source. */
export type ViewMode = 'pseudocode' | 'source';

function extension(path: string): string {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Whether the server renders this file as pseudocode. Before a blob loads this is all there is to go on. */
export function has_pseudocode_extension(path: string): boolean {
    return extension(path) in SOURCE_LANGUAGES;
}

/**
 * Whether to offer pseudocode for a file: by extension until its blob loads, then by whether the server
 * rendered any. A render that failed still counts, so the reader learns why they see the source.
 */
export function offers_pseudocode(
    path: string,
    loaded: { rendered: unknown; transform_error?: string | null } | undefined,
): boolean {
    if (!has_pseudocode_extension(path)) return false;
    return loaded === undefined || loaded.rendered !== null || Boolean(loaded.transform_error);
}

/** The language a file is written in, for "Show Go" style labels. */
export function source_language_label(path: string): string {
    return SOURCE_LANGUAGES[extension(path)] ?? 'Source';
}

/** One label for a set of files: their shared language, or "Source" when they mix languages. */
export function shared_language_label(paths: string[]): string {
    const labels = new Set(paths.filter(has_pseudocode_extension).map(source_language_label));
    return labels.size === 1 ? [...labels][0]! : 'Source';
}

/** Reads a saved view mode, including the values older versions stored ('python' / 'rust'). */
export function parse_view_mode(raw: unknown): ViewMode | null {
    if (raw === 'pseudocode' || raw === 'python') return 'pseudocode';
    if (raw === 'source' || raw === 'rust') return 'source';
    return null;
}

export function parse_flavor(raw: unknown): PseudocodeFlavor | null {
    return FLAVORS.includes(raw as PseudocodeFlavor) ? (raw as PseudocodeFlavor) : null;
}

export function github_blob_api_url(
    owner: string,
    name: string,
    git_ref: string,
    path: string,
    flavor: PseudocodeFlavor,
): string {
    return `/api/github/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/blob?git_ref=${encodeURIComponent(git_ref)}&path=${encodeURIComponent(path)}&flavor=${flavor}`;
}

/** Every file path at a commit, for following imports into files a view hasn't loaded. */
export function github_tree_api_url(owner: string, name: string, git_ref: string): string {
    return `/api/github/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tree?git_ref=${encodeURIComponent(git_ref)}`;
}
