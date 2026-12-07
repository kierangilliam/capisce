import { describe, expect, it } from 'vite-plus/test';
import { clamp_chip_left, pick_comment_span } from './comment_chip';

describe('pick_comment_span', () => {
    it('returns null when nothing meaningful is selected', () => {
        expect(pick_comment_span([])).toBeNull();
        expect(
            pick_comment_span([
                { column: 'U', text: '' },
                { column: 'U', text: '  \n' },
            ]),
        ).toBeNull();
    });

    it('targets a single line selection', () => {
        expect(pick_comment_span([{ column: 'U', text: 'foo' }])).toEqual({ first: 0, last: 0 });
    });

    it('targets the last line of a multi-line selection and anchors on the first', () => {
        const cells = [
            { column: 'U', text: 'let x' },
            { column: 'U', text: 'let y = 2;' },
            { column: 'U', text: 'let z' },
        ];
        expect(pick_comment_span(cells)).toEqual({ first: 0, last: 2 });
    });

    it('ignores a trailing line the selection only touches at its start', () => {
        const cells = [
            { column: 'U', text: 'fn a() {' },
            { column: 'U', text: '    b();\n' },
            { column: 'U', text: '' },
        ];
        expect(pick_comment_span(cells)).toEqual({ first: 0, last: 1 });
    });

    it('ignores a leading line the selection only touches with whitespace', () => {
        const cells = [
            { column: 'U', text: '\n' },
            { column: 'U', text: 'b();' },
        ];
        expect(pick_comment_span(cells)).toEqual({ first: 1, last: 1 });
    });

    it('stays in the column the selection starts in for split diffs', () => {
        // Document order interleaves left and right cells row by row: dragging down the right
        // column from new 1 to the very start of new 3 also spans old 2 and old 3 entirely.
        const cells = [
            { column: 'R', text: 'new 1' },
            { column: 'L', text: 'old 2' },
            { column: 'R', text: 'new 2' },
            { column: 'L', text: 'old 3' },
            { column: 'R', text: '' },
        ];
        expect(pick_comment_span(cells)).toEqual({ first: 0, last: 2 });
    });

    it('prefers the column the drag started in', () => {
        const cells = [
            { column: 'R', text: 'ew 1' },
            { column: 'L', text: 'old 2' },
            { column: 'R', text: 'new 2' },
            { column: 'L', text: 'ol' },
        ];
        expect(pick_comment_span(cells, 'L')).toEqual({ first: 1, last: 3 });
        expect(pick_comment_span(cells, 'R')).toEqual({ first: 0, last: 2 });
    });

    it('falls back to the first selected column when the drag column has no text', () => {
        expect(pick_comment_span([{ column: 'R', text: 'x' }], 'L')).toEqual({ first: 0, last: 0 });
    });
});

describe('clamp_chip_left', () => {
    it('positions the chip near the pointer', () => {
        expect(clamp_chip_left(100, 600)).toBe(88);
    });

    it('keeps the chip inside the cell', () => {
        expect(clamp_chip_left(5, 600)).toBe(0);
        expect(clamp_chip_left(590, 600)).toBe(504);
        expect(clamp_chip_left(50, 40)).toBe(0);
    });
});
