import { describe, expect, it } from 'vite-plus/test';
import {
    build_blob_url,
    clamp_line_range,
    format_line_hash,
    map_source_range_to_display,
    parse_line_hash,
    source_line_for_display_line,
} from './line_links';
import type { RenderedFile } from './mapper/rust_to_python';

function fake_rendered(): RenderedFile {
    // Simulates a Rust file like:
    //  1: use std::io;
    //  2: use std::fmt;
    //  3: pub fn greet(name: &str) {
    //  4:     println!("hi {}", name);
    //  5: }
    //  6:
    //  7: #[derive(Debug)]
    //  8: pub struct User {
    //  9:     pub id: u64,
    // 10:     pub name: String,
    // 11: }
    // 12:
    // 13: fn compute() -> i32 {
    // 14:     let x = foo(
    // 15:         1,
    // 16:         2,
    // 17:     );
    // 18:     x
    // 19: }
    return {
        uses: { names: {}, globs: [] },
        items: [
            { id: 0, kind: 'function', name: 'greet', start_line: 3, end_line: 5, parent: null },
            { id: 1, kind: 'struct', name: 'User', start_line: 7, end_line: 11, parent: null },
            { id: 2, kind: 'function', name: 'compute', start_line: 13, end_line: 19, parent: null },
        ],
        lines: [
            { text: 'pub fn greet(name: str):', source_line: 3, refs: [], item: 0 }, // display 1
            { text: '    print(f"hi {name}")', source_line: 4, refs: [], item: 0 }, // display 2
            { text: '', source_line: 4, refs: [], item: null }, // display 3 (blank separator)
            { text: 'pub class User:', source_line: 8, refs: [], item: 1 }, // display 4
            { text: '    id: u64', source_line: 9, refs: [], item: 1 }, // display 5
            { text: '    name: str', source_line: 10, refs: [], item: 1 }, // display 6
            { text: '', source_line: 10, refs: [], item: null }, // display 7 (blank separator)
            { text: 'fn compute() -> i32:', source_line: 13, refs: [], item: 2 }, // display 8
            { text: '    x = foo(', source_line: 14, refs: [], item: 2 }, // display 9
            { text: '        1, 2', source_line: 14, refs: [], item: 2 }, // display 10
            { text: '    )', source_line: 14, refs: [], item: 2 }, // display 11
            { text: '    return x', source_line: 18, refs: [], item: 2 }, // display 12
        ],
    };
}

describe('line_links', () => {
    it('parses single lines and ranges', () => {
        expect(parse_line_hash('#L3')).toEqual({ start: 3, end: 3 });
        expect(parse_line_hash('#L3-L10')).toEqual({ start: 3, end: 10 });
        expect(parse_line_hash('#L10-L3')).toEqual({ start: 3, end: 10 });
        expect(parse_line_hash('#l4-12')).toEqual({ start: 4, end: 12 });
        expect(parse_line_hash('')).toBeNull();
        expect(parse_line_hash('#L0')).toBeNull();
        expect(parse_line_hash('#section-heading')).toBeNull();
    });

    it('formats GitHub-style blob URLs and hashes', () => {
        expect(format_line_hash(null)).toBe('');
        expect(format_line_hash({ start: 3, end: 3 })).toBe('#L3');
        expect(format_line_hash({ start: 3, end: 10 })).toBe('#L3-L10');
        expect(build_blob_url('acme', 'demo', 'main', 'src/lib.rs', { start: 3, end: 3 })).toBe(
            '/acme/demo/blob/main/src/lib.rs#L3',
        );
        expect(build_blob_url('acme', 'demo', 'feat/links', 'src/my file.rs', { start: 3, end: 8 })).toBe(
            '/acme/demo/blob/feat/links/src/my%20file.rs#L3-L8',
        );
    });

    it('maps Rust source lines to pseudocode display lines', () => {
        const rendered = fake_rendered();

        // Line 3 in .rs (`pub fn greet`) is line 1 in pseudocode!
        expect(map_source_range_to_display({ start: 3, end: 3 }, rendered)).toEqual({ start: 1, end: 1 });

        // Line 4 in .rs (`println!`) is line 2 in pseudocode (and does NOT include blank separator line 3).
        expect(map_source_range_to_display({ start: 4, end: 4 }, rendered)).toEqual({ start: 2, end: 2 });

        // Stripped `use` on line 1 maps to first rendered line (display 1).
        expect(map_source_range_to_display({ start: 1, end: 1 }, rendered)).toEqual({ start: 1, end: 1 });

        // Stripped `#[derive(Debug)]` on line 7 belongs to `struct User` -> maps to `pub class User:` (display 4).
        expect(map_source_range_to_display({ start: 7, end: 7 }, rendered)).toEqual({ start: 4, end: 4 });

        // Wrapped pseudocode statement from source line 14 highlights all wrapped display lines (9..11).
        expect(map_source_range_to_display({ start: 14, end: 14 }, rendered)).toEqual({ start: 9, end: 11 });

        // Middle of multi-line Rust statement (line 16) maps to its statement's pseudocode lines (9..11).
        expect(map_source_range_to_display({ start: 16, end: 16 }, rendered)).toEqual({ start: 9, end: 11 });

        // Multi-line range L3-L10 in .rs maps to display lines 1..6.
        expect(map_source_range_to_display({ start: 3, end: 10 }, rendered)).toEqual({ start: 1, end: 6 });

        // Range completely inside a single multi-line Rust statement (L15-L17) maps to display lines 9..11.
        expect(map_source_range_to_display({ start: 15, end: 17 }, rendered)).toEqual({ start: 9, end: 11 });
    });

    it('maps clicked pseudocode line back to Rust source line', () => {
        const rendered = fake_rendered();

        expect(source_line_for_display_line(1, rendered)).toBe(3);
        expect(source_line_for_display_line(4, rendered)).toBe(8);
        expect(source_line_for_display_line(10, rendered)).toBe(14);
        expect(source_line_for_display_line(5, null)).toBe(5);
    });

    it('clamps raw ranges safely', () => {
        expect(clamp_line_range({ start: 3, end: 5 }, 10)).toEqual({ start: 3, end: 5 });
        expect(clamp_line_range({ start: 8, end: 99 }, 10)).toEqual({ start: 8, end: 10 });
        expect(clamp_line_range({ start: 1, end: 1 }, 0)).toBeNull();
    });
});
