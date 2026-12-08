import { describe, expect, it } from 'vite-plus/test';
import { preview_segments, search_url, visible_hits } from './code_search';

describe('preview_segments', () => {
    it('splits a preview around highlighted ranges', () => {
        expect(
            preview_segments('let answer = answer();', [
                [4, 10],
                [13, 19],
            ]),
        ).toEqual([
            { text: 'let ', hit: false },
            { text: 'answer', hit: true },
            { text: ' = ', hit: false },
            { text: 'answer', hit: true },
            { text: '();', hit: false },
        ]);
    });

    it('ignores overlapping or empty ranges', () => {
        expect(
            preview_segments('abc', [
                [0, 2],
                [1, 3],
                [3, 3],
            ]),
        ).toEqual([
            { text: 'ab', hit: true },
            { text: 'c', hit: false },
        ]);
    });
});

describe('search_url', () => {
    it('encodes the query and omits blank globs', () => {
        expect(
            search_url('acme', 'demo', 'main', {
                query: 'fn (a|b)',
                case_sensitive: true,
                regex: true,
                include: ' src ',
                exclude: '',
            }),
        ).toBe(
            '/api/github/acme/demo/search?git_ref=main&query=fn+%28a%7Cb%29&case_sensitive=true&regex=true&include=src',
        );
    });
});

describe('visible_hits', () => {
    it('skips collapsed files', () => {
        const results = {
            match_count: 3,
            truncated: false,
            files: [
                { path: 'a.rs', matches: [{ line: 1, preview: 'x', ranges: [] }] },
                {
                    path: 'b.rs',
                    matches: [
                        { line: 2, preview: 'x', ranges: [] },
                        { line: 5, preview: 'x', ranges: [] },
                    ],
                },
            ],
        };
        expect(visible_hits(results, new Set(['a.rs']))).toEqual([
            { path: 'b.rs', line: 2 },
            { path: 'b.rs', line: 5 },
        ]);
    });
});
