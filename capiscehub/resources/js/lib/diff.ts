export type DiffLine = {
    kind: 'hunk' | 'add' | 'del' | 'context';
    old_line: number | null;
    new_line: number | null;
    text: string;
};

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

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
