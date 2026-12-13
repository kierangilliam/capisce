import { describe, expect, it } from 'vite-plus/test';
import { build_rich_diff, inline_changes, parse_patch_to_hunks, replay_changes } from './diff';

function changes_for(patch: string) {
    const lines = parse_patch_to_hunks(patch)[0]!.lines;
    const changes = inline_changes(lines);
    return lines.map((line) => (changes.get(line) ?? []).map(([start, end]) => line.text.slice(start, end)));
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
        const patch = [
            '@@ -1,1 +1,2 @@',
            '-fn alpha() {}',
            '+struct Totally { different: u8 }',
            '+let extra = 1;',
        ].join('\n');
        expect(changes_for(patch)).toEqual([[], [], []]);
    });
});

function replayed_text(from: string[], changed: string[], onto: string[]) {
    const replayed = replay_changes(from, changed, onto);
    return replayed && replayed.map((line) => (line.from === 'changed' ? changed : onto)[line.index]);
}

describe('replay_changes', () => {
    it('keeps what the new base gained and the changes made on top of the old one', () => {
        const old_base = ['use a;', 'fn main() {', '    run();', '}'];
        const viewed = ['use a;', 'fn main() {', '    run();', '    log();', '}'];
        const new_base = ['use a;', 'use b;', 'fn main() {', '    run();', '}'];
        expect(replayed_text(old_base, viewed, new_base)).toEqual([
            'use a;',
            'use b;',
            'fn main() {',
            '    run();',
            '    log();',
            '}',
        ]);
    });

    it('replays changes at the start and end of the file', () => {
        expect(replayed_text(['a', 'b', 'c', 'd'], ['x', 'b', 'c', 'd', 'e'], ['a', 'b', 'B', 'c', 'd'])).toEqual([
            'x',
            'b',
            'B',
            'c',
            'd',
            'e',
        ]);
    });

    it('gives up where the new base changed a line next to a change', () => {
        expect(replayed_text(['a', 'b', 'c'], ['a', 'x', 'c'], ['a', 'b', 'C'])).toBeNull();
    });
});

describe('build_rich_diff with a rebase', () => {
    it('shows only what changed since viewed, not what the base gained', () => {
        const old_base = 'use a;\nfn main() {\n    run();\n}\n';
        const viewed = 'use a;\nfn main() {\n    run();\n    log();\n}\n';
        const new_base = 'use a;\nuse b;\nfn main() {\n    run();\n}\n';
        const head = 'use a;\nuse b;\nfn main() {\n    run();\n    log(1);\n}\n';
        const built = build_rich_diff({
            filename: 'src/main.rs',
            base_raw: viewed,
            head_raw: head,
            rebase: { old_base: { raw: old_base, rendered: null }, new_base: { raw: new_base, rendered: null } },
            full: false,
        });
        const changed = built.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.kind !== 'context');
        expect(changed.map((line) => [line.kind, line.text])).toEqual([
            ['delete', '    log();'],
            ['add', '    log(1);'],
        ]);
    });
});
