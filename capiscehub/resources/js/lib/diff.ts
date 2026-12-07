import { createTwoFilesPatch } from 'diff';

export type DiffLine = {
    kind: 'hunk' | 'add' | 'del' | 'context';
    old_line: number | null;
    new_line: number | null;
    text: string;
};

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function diff_texts(filename: string, old_text: string, new_text: string): DiffLine[] {
    const unified = createTwoFilesPatch(filename, filename, old_text, new_text, '', '', { context: 3 });
    const lines = unified.split('\n');
    const first_hunk = lines.findIndex((line) => line.startsWith('@@ '));
    if (first_hunk < 0) return [];
    return parse_patch(lines.slice(first_hunk).join('\n'));
}

export function parse_patch(patch: string): DiffLine[] {
    const result: DiffLine[] = [];
    let old_line = 0;
    let new_line = 0;

    for (const raw of patch.split('\n')) {
        const hunk = raw.match(HUNK_RE);
        if (hunk) {
            old_line = Number(hunk[1]);
            new_line = Number(hunk[2]);
            result.push({ kind: 'hunk', old_line: null, new_line: null, text: raw });
            continue;
        }
        if (raw.startsWith('+')) {
            result.push({ kind: 'add', old_line: null, new_line, text: raw.slice(1) });
            new_line += 1;
            continue;
        }
        if (raw.startsWith('-')) {
            result.push({ kind: 'del', old_line, new_line: null, text: raw.slice(1) });
            old_line += 1;
            continue;
        }
        if (raw.startsWith('\\')) {
            result.push({ kind: 'hunk', old_line: null, new_line: null, text: raw });
            continue;
        }
        const text = raw.startsWith(' ') ? raw.slice(1) : raw;
        result.push({ kind: 'context', old_line, new_line, text });
        old_line += 1;
        new_line += 1;
    }

    return result;
}
