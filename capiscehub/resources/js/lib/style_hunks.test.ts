import { describe, expect, it } from 'vitest';
import { parse_patch_to_hunks } from './diff';
import { style_lines, style_only_hunks } from './style_hunks';

const BASE = [
    '<script>',
    '    let n = 0;',
    '</script>',
    '',
    '<p>{n}</p>',
    '',
    '<style>',
    '    p { color: red; }',
    '</style>',
].join('\n');

describe('style_lines', () => {
    it('covers the block and its tags', () => {
        expect([...style_lines(BASE)]).toEqual([7, 8, 9]);
    });

    it('handles a one-line block and attributes', () => {
        expect([...style_lines('<style lang="scss">p{}</style>\n<p></p>')]).toEqual([1]);
    });
});

describe('style_only_hunks', () => {
    it('counts a CSS-only change when both sides are known', () => {
        const head = BASE.replace('red', 'blue');
        const hunks = parse_patch_to_hunks('@@ -8,1 +8,1 @@\n-    p { color: red; }\n+    p { color: blue; }');
        expect(style_only_hunks(hunks, { base_raw: BASE, head_raw: head })).toEqual(['hunk:0:@@ -8,1 +8,1 @@']);
    });

    it('leaves out a hunk that also changes markup or script', () => {
        const hunks = parse_patch_to_hunks(
            '@@ -5,4 +5,4 @@\n-<p>{n}</p>\n+<p>{n + 1}</p>\n \n <style>\n-    p { color: red; }\n+    p { color: blue; }',
        );
        expect(style_only_hunks(hunks, { base_raw: BASE, head_raw: BASE })).toEqual([]);
    });

    it('reads the tags in the patch when the files are not loaded', () => {
        const closing = parse_patch_to_hunks(
            '@@ -8,2 +8,2 @@\n-    p { color: red; }\n+    p { color: blue; }\n </style>',
        );
        expect(style_only_hunks(closing)).toEqual(['hunk:0:@@ -8,2 +8,2 @@']);
        const opening_after = parse_patch_to_hunks('@@ -5,3 +5,3 @@\n-<p>{n}</p>\n+<p>{n + 1}</p>\n \n <style>');
        expect(style_only_hunks(opening_after)).toEqual([]);
        const no_tags = parse_patch_to_hunks('@@ -8,1 +8,1 @@\n-    p { color: red; }\n+    p { color: blue; }');
        expect(style_only_hunks(no_tags)).toEqual([]);
    });
});
