import { describe, expect, it } from 'vite-plus/test';
import { format_bytes, is_image_path, is_svg_path, raw_file_url, shared_frame } from './image_diff';

describe('is_image_path', () => {
    it('recognises image extensions in any case', () => {
        expect(is_image_path('topics/elixir/elixir.png')).toBe(true);
        expect(is_image_path('docs/Shot.JPEG')).toBe(true);
        expect(is_image_path('icons/logo.svg')).toBe(true);
    });

    it('ignores other files and dots in directory names', () => {
        expect(is_image_path('src/main.rs')).toBe(false);
        expect(is_image_path('images.png/README')).toBe(false);
        expect(is_image_path('Makefile')).toBe(false);
    });
});

describe('is_svg_path', () => {
    it('only matches svg', () => {
        expect(is_svg_path('a/b.SVG')).toBe(true);
        expect(is_svg_path('a/b.png')).toBe(false);
    });
});

describe('raw_file_url', () => {
    it('encodes the ref and path', () => {
        expect(raw_file_url('o', 'n', 'abc', 'a b/c.png')).toBe('/api/github/o/n/raw?git_ref=abc&path=a%20b%2Fc.png');
    });
});

describe('shared_frame', () => {
    it('fits both versions', () => {
        expect(shared_frame({ width: 10, height: 40 }, { width: 30, height: 20 })).toEqual({ width: 30, height: 40 });
        expect(shared_frame(null, { width: 5, height: 6 })).toEqual({ width: 5, height: 6 });
    });
});

describe('format_bytes', () => {
    it('picks a readable unit', () => {
        expect(format_bytes(512)).toBe('512 B');
        expect(format_bytes(2048)).toBe('2.0 KB');
        expect(format_bytes(3 * 1024 * 1024)).toBe('3.0 MB');
    });
});
