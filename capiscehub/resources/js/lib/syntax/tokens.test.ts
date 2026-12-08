import { describe, expect, it } from 'vite-plus/test';
import { assign_hunk_tokens, hunk_side_texts, mark_ranges, render_tokens, slice_html, type TokenLine } from './tokens';

const line: TokenLine = [
    ['let', '#cf222e', 0],
    [' x = ', '', 0],
    ['"a<b"', '#0a3069', 1],
];

describe('render_tokens', () => {
    it('renders styled spans and escapes html', () => {
        expect(render_tokens(line)).toBe(
            '<span style="color:#cf222e">let</span> x = <span style="color:#0a3069;font-style:italic">"a&lt;b"</span>',
        );
    });

    it('slices across token boundaries', () => {
        // "let x = "a<b"" -> chars 2..10 are `t x = "a`
        expect(render_tokens(line, 2, 10)).toBe(
            '<span style="color:#cf222e">t</span> x = <span style="color:#0a3069;font-style:italic">"a</span>',
        );
        expect(render_tokens(line, 4, 4)).toBe('');
    });
});

describe('slice_html', () => {
    it('uses tokens when they match the line text', () => {
        expect(slice_html('let x = "a<b"', line, 0, 3)).toBe('<span style="color:#cf222e">let</span>');
    });

    it('tolerates CRLF line endings', () => {
        expect(slice_html('let x = "a<b"\r', line, 0, 3)).toBe('<span style="color:#cf222e">let</span>');
    });

    it('falls back to the keyword highlighter when tokens are missing or misaligned', () => {
        expect(slice_html('let y', undefined)).toBe('<span class="tok-keyword">let</span> y');
        expect(slice_html('let y', line)).toBe('<span class="tok-keyword">let</span> y');
    });
});

describe('hunk sides', () => {
    const lines = [
        { kind: 'context' as const, text: '/* start' },
        { kind: 'delete' as const, text: 'old' },
        { kind: 'add' as const, text: 'new' },
        { kind: 'add' as const, text: 'newer' },
        { kind: 'context' as const, text: 'end */' },
    ];

    it('reconstructs each side of the hunk as contiguous text', () => {
        expect(hunk_side_texts(lines)).toEqual({
            old_text: '/* start\nold\nend */',
            new_text: '/* start\nnew\nnewer\nend */',
        });
    });

    it('maps side tokens back onto diff lines', () => {
        const tok = (text: string): TokenLine => [[text, '#000', 0]];
        const old_tokens = ['/* start', 'old', 'end */'].map((t) => tok(`o:${t}`));
        const new_tokens = ['/* start', 'new', 'newer', 'end */'].map((t) => tok(`n:${t}`));
        const map = new Map<(typeof lines)[number], TokenLine>();
        assign_hunk_tokens(lines, old_tokens, new_tokens, map);
        expect(lines.map((l) => map.get(l)?.[0]?.[0])).toEqual(['n:/* start', 'o:old', 'n:new', 'n:newer', 'n:end */']);
    });

    it('leaves lines unassigned when a side has no tokens', () => {
        const map = new Map<(typeof lines)[number], TokenLine>();
        assign_hunk_tokens(lines, null, null, map);
        expect(map.size).toBe(0);
    });
});

describe('mark_ranges', () => {
    it('wraps text offsets, counting an entity as one character', () => {
        expect(mark_ranges('a &lt; b', [[2, 3]], 'm')).toBe('a <mark class="m">&lt;</mark> b');
    });

    it('closes and reopens around syntax spans so tags stay nested', () => {
        expect(mark_ranges('eq(<span style="color:red">"admin"</span>)', [[3, 10]], 'm')).toBe(
            'eq(<span style="color:red"><mark class="m">"admin"</mark></span>)',
        );
    });

    it('returns the html unchanged without ranges', () => {
        expect(mark_ranges('<b>x</b>', [], 'm')).toBe('<b>x</b>');
    });
});
