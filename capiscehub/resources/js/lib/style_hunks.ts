// Finds the hunks of a Svelte diff that only change CSS inside <style> blocks, so a repository can have them
// start out reviewed. With both sides' source the answer is exact; with only the patch, a hunk counts when the
// <style> or </style> tags in its own lines show every change is inside one.

import type { RichDiffHunk, RichDiffLine } from './diff';

export function hunk_key(index: number, header: string): string {
    return `hunk:${index}:${header}`;
}

export function has_style_blocks(path: string): boolean {
    return path.endsWith('.svelte') || path.endsWith('.vue');
}

const OPEN = /<style[\s>]/i;
const CLOSE = /<\/style\s*>/i;

/** 1-based line numbers inside <style>…</style>, tag lines included. */
export function style_lines(source: string): Set<number> {
    const inside = new Set<number>();
    let open = false;
    source.split('\n').forEach((text, index) => {
        const opens = OPEN.test(text);
        if (opens) open = true;
        if (open) inside.add(index + 1);
        if (CLOSE.test(text) && (open || opens)) open = false;
    });
    return inside;
}

type Sides = { base_raw: string; head_raw: string };

/** Keys (as `hunk_key` makes them) of the hunks whose every change sits inside a <style> block. */
export function style_only_hunks(hunks: RichDiffHunk[], sides?: Sides | null): string[] {
    const base = sides ? style_lines(sides.base_raw) : null;
    const head = sides ? style_lines(sides.head_raw) : null;
    const keys: string[] = [];
    hunks.forEach((hunk, index) => {
        const changes = hunk.lines.filter((line) => line.kind !== 'context');
        if (changes.length === 0) return;
        const all_style =
            base && head
                ? changes.every((line) => {
                      const at = line.source_line ?? (line.kind === 'delete' ? line.old_number : line.new_number);
                      return at !== null && (line.kind === 'delete' ? base : head).has(at);
                  })
                : patch_only_style(hunk.lines);
        if (all_style) keys.push(hunk_key(index, hunk.header));
    });
    return keys;
}

// Without the files, reads the tags the hunk itself shows: lines before the first tag are inside a block when
// that tag closes one. A hunk with no tags at all can't be placed, so it doesn't count.
function patch_only_style(lines: RichDiffLine[]): boolean {
    const first_tag = lines.findIndex((line) => OPEN.test(line.text) || CLOSE.test(line.text));
    if (first_tag < 0) return false;
    let inside = !OPEN.test(lines[first_tag]!.text);
    return lines.every((line) => {
        const opens = OPEN.test(line.text);
        const closes = CLOSE.test(line.text);
        if (opens) inside = true;
        const ok = line.kind === 'context' || inside;
        if (closes) inside = false;
        return ok;
    });
}
