// Pairs pseudocode lines with the source lines they came from, for the landing page's side-by-side view.

export type MappedLine = { text: string; source_line: number };

/** Inclusive 0-based line ranges on both sides that say the same thing. */
export type LineGroup = { source: [number, number]; output: [number, number] };

/**
 * Each run of output lines sharing a source line owns the source from there up to the next run, so a dropped
 * `if err != nil { ... }` belongs to the call it followed. Trailing blank source lines belong to nobody.
 */
export function line_groups(source: string[], output: MappedLine[]): LineGroup[] {
    const groups: LineGroup[] = [];
    output.forEach((line, index) => {
        if (line.source_line < 1) return;
        const start = line.source_line - 1;
        const last = groups.at(-1);
        if (last && last.source[0] === start) last.output[1] = index;
        else groups.push({ source: [start, start], output: [index, index] });
    });
    groups.forEach((group, index) => {
        let end = (groups[index + 1]?.source[0] ?? source.length) - 1;
        while (end > group.source[0] && !source[end]?.trim()) end--;
        group.source[1] = Math.max(group.source[0], end);
    });
    return groups;
}

export function group_at(groups: LineGroup[], side: 'source' | 'output', line: number): number | null {
    const index = groups.findIndex((group) => line >= group[side][0] && line <= group[side][1]);
    return index < 0 ? null : index;
}
