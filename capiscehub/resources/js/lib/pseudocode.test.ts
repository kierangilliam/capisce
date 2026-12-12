import { describe, expect, it } from 'vite-plus/test';
import {
    github_blob_api_url,
    has_pseudocode_extension,
    offers_pseudocode,
    parse_flavor,
    parse_view_mode,
    shared_language_label,
    source_language_label,
} from './pseudocode';

describe('has_pseudocode_extension', () => {
    it('covers every language the server renders', () => {
        for (const path of [
            'src/main.rs',
            'cmd/serve.go',
            'a.ts',
            'a.mts',
            'a.cts',
            'App.tsx',
            'a.js',
            'a.mjs',
            'a.cjs',
            'A.jsx',
            'pages/Show.svelte',
        ]) {
            expect(has_pseudocode_extension(path)).toBe(true);
        }
    });

    it('leaves other files, and dotfiles named like an extension, as source', () => {
        for (const path of ['README.md', 'Cargo.toml', 'script.py', '.rs', 'src/rs', 'Makefile']) {
            expect(has_pseudocode_extension(path)).toBe(false);
        }
    });
});

describe('source_language_label', () => {
    it('names the language a file is written in', () => {
        expect(source_language_label('src/lib.rs')).toBe('Rust');
        expect(source_language_label('main.go')).toBe('Go');
        expect(source_language_label('lib/flavor.svelte.ts')).toBe('TypeScript');
        expect(source_language_label('App.TSX')).toBe('TSX');
        expect(source_language_label('index.cjs')).toBe('JavaScript');
        expect(source_language_label('Button.jsx')).toBe('JSX');
        expect(source_language_label('Show.svelte')).toBe('Svelte');
        expect(source_language_label('notes.txt')).toBe('Source');
    });
});

describe('shared_language_label', () => {
    it("uses the files' language when they share one, ignoring files without pseudocode", () => {
        expect(shared_language_label(['a.go', 'b/c.go', 'README.md'])).toBe('Go');
        expect(shared_language_label(['a.rs', 'b.ts'])).toBe('Source');
        expect(shared_language_label(['a.ts', 'b.mts'])).toBe('TypeScript');
    });
});

describe('parse_view_mode', () => {
    it('reads current values and the ones older versions saved', () => {
        expect(parse_view_mode('pseudocode')).toBe('pseudocode');
        expect(parse_view_mode('source')).toBe('source');
        expect(parse_view_mode('python')).toBe('pseudocode');
        expect(parse_view_mode('rust')).toBe('source');
        expect(parse_view_mode('weird')).toBeNull();
        expect(parse_view_mode(null)).toBeNull();
    });
});

describe('parse_flavor', () => {
    it('accepts only known flavors', () => {
        expect(parse_flavor('php')).toBe('php');
        expect(parse_flavor('typescript')).toBe('typescript');
        expect(parse_flavor('ruby')).toBeNull();
        expect(parse_flavor(null)).toBeNull();
    });
});

describe('github_blob_api_url', () => {
    it('asks for the flavor', () => {
        expect(github_blob_api_url('o', 'r', 'abc', 'src/a b.go', 'php')).toBe(
            '/api/github/o/r/blob?git_ref=abc&path=src%2Fa%20b.go&flavor=php',
        );
    });
});

describe('offers_pseudocode', () => {
    const rendered = { lines: [], items: [], uses: { names: {}, globs: [] } };

    it('goes by the extension until the blob loads', () => {
        expect(offers_pseudocode('src/lib.rs', undefined)).toBe(true);
        expect(offers_pseudocode('web/app.ts', undefined)).toBe(true);
        expect(offers_pseudocode('README.md', undefined)).toBe(false);
    });

    it('then by whether the server rendered the file', () => {
        expect(offers_pseudocode('web/app.ts', { rendered })).toBe(true);
        expect(offers_pseudocode('pages/Show.svelte', { rendered: null })).toBe(false);
        expect(offers_pseudocode('cmd/main.go', { rendered: null, transform_error: null })).toBe(false);
    });

    it('still offers it when rendering failed, so the error can be shown', () => {
        expect(offers_pseudocode('src/lib.rs', { rendered: null, transform_error: 'parse error' })).toBe(true);
    });
});
