import { bundledLanguages } from 'shiki/langs';
import { describe, expect, it } from 'vite-plus/test';
import { detect_language, known_language_ids } from './language';

describe('detect_language', () => {
    it('maps common extensions to grammar ids', () => {
        expect(detect_language('resources/js/components/CodeViewer.svelte')).toBe('svelte');
        expect(detect_language('src/main.rs')).toBe('rust');
        expect(detect_language('lib/thing.ts')).toBe('typescript');
        expect(detect_language('App.tsx')).toBe('tsx');
        expect(detect_language('a/b/c.vue')).toBe('vue');
        expect(detect_language('script.py')).toBe('python');
        expect(detect_language('config/app.yml')).toBe('yaml');
        expect(detect_language('README.md')).toBe('markdown');
        expect(detect_language('Cargo.toml')).toBe('toml');
    });

    it('is case-insensitive', () => {
        expect(detect_language('src/Main.RS')).toBe('rust');
    });

    it('recognises extensionless and dotfile names', () => {
        expect(detect_language('Dockerfile')).toBe('docker');
        expect(detect_language('docker/Dockerfile.dev')).toBe('docker');
        expect(detect_language('Makefile')).toBe('make');
        expect(detect_language('.env.local')).toBe('dotenv');
        expect(detect_language('Cargo.lock')).toBe('toml');
    });

    it('returns null for unknown or missing extensions', () => {
        expect(detect_language('LICENSE')).toBeNull();
        expect(detect_language('notes.unknownext')).toBeNull();
        expect(detect_language('.gitignore')).toBeNull();
        expect(detect_language('weird.')).toBeNull();
        expect(detect_language('')).toBeNull();
    });

    it('only maps to grammars that are bundled', () => {
        for (const id of known_language_ids()) {
            expect(bundledLanguages, id).toHaveProperty(id);
        }
    });
});
