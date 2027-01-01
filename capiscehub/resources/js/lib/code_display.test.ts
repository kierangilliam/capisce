import { describe, expect, it } from 'vite-plus/test';
import { hanging_indent } from './code_display';

describe('hanging_indent', () => {
    it('hangs continuation lines just past the line’s own indentation', () => {
        expect(hanging_indent('return x')).toBe(2);
        expect(hanging_indent('        return x')).toBe(10);
        expect(hanging_indent('')).toBe(2);
    });

    it('hangs tab-indented lines by whole tabs', () => {
        expect(hanging_indent('\t\treturn x')).toBe(12);
    });

    it('caps deep indentation', () => {
        expect(hanging_indent(' '.repeat(40) + 'x')).toBe(20);
        expect(hanging_indent('\t'.repeat(9) + 'x')).toBe(20);
    });
});
