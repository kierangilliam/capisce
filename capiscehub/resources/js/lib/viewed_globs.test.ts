import { describe, expect, it } from 'vite-plus/test';
import {
    auto_viewed_preview,
    glob_error,
    glob_match_count,
    glob_to_regex,
    normalize_globs,
    reconcile_auto_viewed,
} from './viewed_globs';

function matches(glob: string, path: string): boolean {
    return glob_to_regex(glob).test(path);
}

describe('glob_to_regex', () => {
    it('lets a single star cross directories, like the server', () => {
        expect(matches('*.lock', 'Cargo.lock')).toBe(true);
        expect(matches('*.lock', 'web/yarn.lock')).toBe(true);
        expect(matches('*.lock', 'Cargo.lockfile')).toBe(false);
    });

    it('treats a leading **/ as zero or more directories', () => {
        expect(matches('**/*.test.ts', 'app.test.ts')).toBe(true);
        expect(matches('**/*.test.ts', 'src/lib/app.test.ts')).toBe(true);
        expect(matches('**/*.test.ts', 'src/app.ts')).toBe(false);
        expect(matches('**/__snapshots__/**', '__snapshots__/a.snap')).toBe(true);
        expect(matches('**/__snapshots__/**', 'src/x/__snapshots__/a.snap')).toBe(true);
    });

    it('matches everything below a trailing /** but not the directory itself', () => {
        expect(matches('database/migrations/**', 'database/migrations/0001_init.rs')).toBe(true);
        expect(matches('database/migrations/**', 'database/migrations')).toBe(false);
        expect(matches('src/**/gen.rs', 'src/gen.rs')).toBe(true);
        expect(matches('src/**/gen.rs', 'src/a/b/gen.rs')).toBe(true);
    });

    it('supports ?, classes and alternates, and escapes regex metacharacters', () => {
        expect(matches('file?.txt', 'file1.txt')).toBe(true);
        expect(matches('[ab].rs', 'a.rs')).toBe(true);
        expect(matches('[!ab].rs', 'a.rs')).toBe(false);
        expect(matches('*.{js,ts}', 'src/a.ts')).toBe(true);
        expect(matches('*.{js,ts}', 'src/a.rs')).toBe(false);
        expect(matches('a+b(1).txt', 'a+b(1).txt')).toBe(true);
    });
});

describe('glob_error', () => {
    it('ignores blank lines and accepts valid globs', () => {
        expect(glob_error('  ')).toBeNull();
        expect(glob_error('**/*.snap')).toBeNull();
    });

    it('explains malformed globs', () => {
        expect(glob_error('src/[abc')).toMatch(/missing \]/);
        expect(glob_error('*.{js,ts')).toMatch(/missing \}/);
        expect(glob_error('{a,{b,c}}')).toMatch(/nested/);
        expect(glob_error('x'.repeat(300))).toMatch(/at most 255/);
    });
});

describe('normalize_globs', () => {
    it('trims, drops blanks and duplicates, and keeps order', () => {
        expect(normalize_globs([' b ', '', 'a', 'b'])).toEqual(['b', 'a']);
    });
});

describe('auto_viewed_preview', () => {
    const files = [
        { path: 'src/app.ts', status: 'modified' },
        { path: 'src/app.test.ts', status: 'added' },
        { path: 'src/old.ts', status: 'removed' },
        { path: 'Cargo.lock', status: 'modified' },
    ];

    it('matches globs, and deleted files only when enabled', () => {
        const globs = ['**/*.test.ts', '*.lock', '[broken'];
        expect(auto_viewed_preview(files, { viewed_globs: globs, auto_view_removed_files: false })).toEqual([
            'src/app.test.ts',
            'Cargo.lock',
        ]);
        expect(auto_viewed_preview(files, { viewed_globs: globs, auto_view_removed_files: true })).toEqual([
            'src/app.test.ts',
            'src/old.ts',
            'Cargo.lock',
        ]);
    });

    it('counts matches per glob', () => {
        expect(
            glob_match_count(
                'src/**',
                files.map((file) => file.path),
            ),
        ).toBe(3);
        expect(glob_match_count('[broken', ['x'])).toBe(0);
    });
});

describe('reconcile_auto_viewed', () => {
    it('views newly matched files and un-views ones that only the old settings viewed', () => {
        const viewed = { 'a.lock': true, 'b.snap': true, 'c.ts': true };
        const next = reconcile_auto_viewed(viewed, ['a.lock', 'b.snap'], ['b.snap', 'd.test.ts'], ['c.ts']);
        expect(next).toEqual({ 'b.snap': true, 'c.ts': true, 'd.test.ts': true });
    });

    it('keeps a previously auto-viewed file the reviewer also viewed themselves', () => {
        expect(reconcile_auto_viewed({ 'a.lock': true }, ['a.lock'], [], ['a.lock'])).toEqual({ 'a.lock': true });
    });
});
