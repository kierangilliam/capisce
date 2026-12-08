import { describe, expect, it } from 'vite-plus/test';
import { inline_changes, parse_patch_to_hunks } from './diff';

function changes_for(patch: string) {
    const lines = parse_patch_to_hunks(patch)[0]!.lines;
    const changes = inline_changes(lines);
    return lines.map((line) =>
        (changes.get(line) ?? []).map(([start, end]) => line.text.slice(start, end)),
    );
}

describe('inline_changes', () => {
    it('marks only the words that changed within a modified line', () => {
        const patch = [
            '@@ -1,2 +1,2 @@',
            ' return db.table("org_members")',
            '-    .filter(col("role").eq("admin"))',
            '+    .filter(col("role").eq(OrgRole.Admin))',
        ].join('\n');
        expect(changes_for(patch)).toEqual([[], ['"admin"'], ['OrgRole.Admin']]);
    });

    it('pairs deleted and added lines in order within a change block', () => {
        const patch = ['@@ -1,2 +1,2 @@', '-let a = 1;', '-let b = 2;', '+let a = 10;', '+let b = 20;'].join('\n');
        expect(changes_for(patch)).toEqual([['1'], ['2'], ['10'], ['20']]);
    });

    it('leaves rewritten lines and unpaired additions unmarked', () => {
        const patch = ['@@ -1,1 +1,2 @@', '-fn alpha() {}', '+struct Totally { different: u8 }', '+let extra = 1;'].join('\n');
        expect(changes_for(patch)).toEqual([[], [], []]);
    });
});
