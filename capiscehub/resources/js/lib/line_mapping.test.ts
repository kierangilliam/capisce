import { describe, expect, it } from 'vite-plus/test';
import { group_at, line_groups } from './line_mapping';

const SOURCE = ['import "x"', '', 'x, err := f()', 'if err != nil {', '    return err', '}', '', 'return x'];
const OUTPUT = [
    { text: 'x = f()', source_line: 3 },
    { text: 'return x', source_line: 8 },
    { text: '}', source_line: 8 },
];

describe('line_groups', () => {
    const groups = line_groups(SOURCE, OUTPUT);

    it('gives dropped error handling to the call before it, without trailing blanks', () => {
        expect(groups[0]).toEqual({ source: [2, 5], output: [0, 0] });
    });

    it('joins output lines that share a source line', () => {
        expect(groups[1]).toEqual({ source: [7, 7], output: [1, 2] });
    });

    it('finds the group of a line on either side, and none for dropped imports', () => {
        expect(group_at(groups, 'source', 4)).toBe(0);
        expect(group_at(groups, 'output', 2)).toBe(1);
        expect(group_at(groups, 'source', 0)).toBeNull();
    });
});
