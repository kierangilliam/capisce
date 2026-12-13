// Client-side mirror of the server's "viewed by default" glob matching (globset with default options,
// where `*` also crosses `/`), used for live previews in the settings editor. The server stays the authority.

export type ViewedSettings = {
    viewed_globs: string[];
    auto_view_removed_files: boolean;
    auto_view_style_blocks: boolean;
    configured: boolean;
};

// Used until the page's props arrive with the real settings; mirrors the server's unconfigured defaults.
export const UNCONFIGURED_VIEWED_SETTINGS: ViewedSettings = {
    viewed_globs: ['*.lock', 'package-lock.json', 'pnpm-lock.yaml', 'Cargo.lock'],
    auto_view_removed_files: false,
    auto_view_style_blocks: false,
    configured: false,
};

export type SavedRepositorySettings = ViewedSettings & { repository_id: number; default_branch: string };

export type GlobPreset = { label: string; globs: string[] };

export const GLOB_PRESETS: GlobPreset[] = [
    { label: 'Tests', globs: ['**/*.test.ts', '**/*.spec.ts', '**/tests/**', '**/__tests__/**'] },
    { label: 'Snapshots', globs: ['**/__snapshots__/**', '**/*.snap'] },
    { label: 'Lockfiles', globs: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock', '*.lock'] },
    { label: 'Generated', globs: ['**/*.generated.*', '**/dist/**', '**/*.min.js', '**/*.map'] },
    { label: 'Migrations & fixtures', globs: ['**/migrations/**', '**/fixtures/**'] },
];

// What "Set up" pre-fills: noise nobody reads line by line. Tests stay opt-in since many teams review them.
export const SUGGESTED_GLOBS = [
    '*.lock',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    '**/__snapshots__/**',
    '**/*.snap',
    '**/*.min.js',
];

const MAX_GLOB_LENGTH = 255;

function escape_regex(char: string): string {
    return /[.+^${}()|[\]\\*?]/.test(char) ? `\\${char}` : char;
}

/** Compiles a glob to an anchored RegExp, or throws an Error describing why the glob is invalid. */
export function glob_to_regex(glob: string): RegExp {
    let out = '';
    let in_alternates = false;
    let i = 0;

    while (i < glob.length) {
        const char = glob[i];
        const at_component_start = i === 0 || glob[i - 1] === '/';

        if (char === '*' && glob[i + 1] === '*' && at_component_start) {
            const after = glob[i + 2];
            if (after === '/') {
                out += '(?:.*/)?';
                i += 3;
                continue;
            }
            if (after === undefined || (in_alternates && (after === ',' || after === '}'))) {
                out += '.*';
                i += 2;
                continue;
            }
        }

        switch (char) {
            case '*':
                out += '.*';
                i += 1;
                while (glob[i] === '*') i += 1;
                continue;
            case '?':
                out += '.';
                break;
            case '\\': {
                const next = glob[i + 1];
                if (next === undefined) throw new Error('dangling escape');
                out += escape_regex(next);
                i += 2;
                continue;
            }
            case '[': {
                let j = i + 1;
                let negated = false;
                if (glob[j] === '!' || glob[j] === '^') {
                    negated = true;
                    j += 1;
                }
                let body = '';
                if (glob[j] === ']') {
                    body += '\\]';
                    j += 1;
                }
                while (j < glob.length && glob[j] !== ']') {
                    const c = glob[j];
                    body += c === '\\' || c === '[' || c === '^' ? `\\${c}` : c;
                    j += 1;
                }
                if (j >= glob.length) throw new Error('unclosed character class; missing ]');
                out += `[${negated ? '^' : ''}${body}]`;
                i = j + 1;
                continue;
            }
            case '{':
                if (in_alternates) throw new Error('nested alternate groups are not allowed');
                in_alternates = true;
                out += '(?:';
                break;
            case '}':
                if (!in_alternates) throw new Error('unopened alternate group; missing {');
                in_alternates = false;
                out += ')';
                break;
            case ',':
                out += in_alternates ? '|' : ',';
                break;
            default:
                out += escape_regex(char);
        }
        i += 1;
    }

    if (in_alternates) throw new Error('unclosed alternate group; missing }');
    return new RegExp(`^${out}$`);
}

/** Why a glob would be rejected, or null when it is fine (blank lines are ignored, not errors). */
export function glob_error(glob: string): string | null {
    const pattern = glob.trim();
    if (!pattern) return null;
    if (pattern.length > MAX_GLOB_LENGTH) return `Patterns can be at most ${MAX_GLOB_LENGTH} characters.`;
    try {
        glob_to_regex(pattern);
        return null;
    } catch (caught) {
        return `Not a valid glob: ${caught instanceof Error ? caught.message : String(caught)}.`;
    }
}

/** Trimmed, de-duplicated, non-blank patterns in their original order. */
export function normalize_globs(globs: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of globs) {
        const pattern = raw.trim();
        if (pattern && !seen.has(pattern)) {
            seen.add(pattern);
            out.push(pattern);
        }
    }
    return out;
}

export function compile_globs(globs: string[]): RegExp[] {
    return normalize_globs(globs).flatMap((glob) => {
        try {
            return [glob_to_regex(glob)];
        } catch {
            return [];
        }
    });
}

export type PreviewFile = { path: string; status?: string };

/** The files these settings would auto-mark as viewed, as the server computes `auto_viewed_paths`. */
export function auto_viewed_preview(
    files: PreviewFile[],
    settings: { viewed_globs: string[]; auto_view_removed_files: boolean },
): string[] {
    const matchers = compile_globs(settings.viewed_globs);
    return files
        .filter(
            (file) =>
                (settings.auto_view_removed_files && file.status === 'removed') ||
                matchers.some((matcher) => matcher.test(file.path)),
        )
        .map((file) => file.path);
}

export function glob_match_count(glob: string, paths: string[]): number {
    try {
        const matcher = glob_to_regex(glob.trim());
        return paths.filter((path) => matcher.test(path)).length;
    } catch {
        return 0;
    }
}

/**
 * Applies a new auto-viewed set to the reviewer's viewed state: newly matching files become viewed, and files
 * that only were viewed because of the old settings go back to unviewed unless the reviewer viewed them.
 */
export function reconcile_auto_viewed(
    viewed: Record<string, boolean>,
    previous_auto: string[],
    next_auto: string[],
    manually_viewed: string[],
): Record<string, boolean> {
    const next = { ...viewed };
    const next_set = new Set(next_auto);
    const manual = new Set(manually_viewed);
    for (const path of previous_auto) {
        if (!next_set.has(path) && !manual.has(path)) delete next[path];
    }
    for (const path of next_auto) next[path] = true;
    return next;
}
