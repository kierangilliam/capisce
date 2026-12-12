import { describe, expect, it } from 'vite-plus/test';
import type { RenderedFile } from './rendered';
import { crate_module, import_lookups, lookup_for, module_files, resolve_import } from './symbol_imports';

function rendered(
    items: { name: string; parent?: number | null }[],
    uses: RenderedFile['uses'] = { names: {}, globs: [] },
    refs: { name: string; written_path: string }[] = [],
): RenderedFile {
    return {
        items: items.map((item, id) => ({
            id,
            kind: 'struct',
            name: item.name,
            start_line: id + 1,
            end_line: id + 1,
            parent: item.parent ?? null,
        })),
        lines: [
            {
                text: '',
                source_line: 1,
                item: null,
                refs: refs.map((ref) => ({ start: 0, end: 1, kind: 'type' as const, ...ref })),
            },
        ],
        uses,
    };
}

describe('crate_module', () => {
    it('finds the crate root and module path', () => {
        expect(crate_module('server/src/config/mail.rs')).toEqual({ root: 'server/src/', modules: ['config', 'mail'] });
        expect(crate_module('src/models/mod.rs')).toEqual({ root: 'src/', modules: ['models'] });
        expect(crate_module('src/lib.rs')).toEqual({ root: 'src/', modules: [] });
        expect(crate_module('src/main.rs')).toEqual({ root: 'src/', modules: [] });
        expect(crate_module('tests/feature.rs')).toBeNull();
        expect(crate_module('src/app.ts')).toBeNull();
    });
});

describe('module_files', () => {
    it('lists the file and mod.rs forms, or the crate root files', () => {
        expect(module_files('src/', ['config', 'settings'])).toEqual([
            'src/config/settings.rs',
            'src/config/settings/mod.rs',
        ]);
        expect(module_files('src/', [])).toEqual(['src/lib.rs', 'src/main.rs']);
    });
});

describe('lookup_for', () => {
    it('resolves crate, self and super paths', () => {
        const from = 'server/src/config/mail.rs';
        expect(lookup_for(from, 'crate::config::settings::Settings')).toEqual({
            root: 'server/src/',
            modules: ['config', 'settings'],
            name: 'Settings',
        });
        expect(lookup_for(from, 'super::settings::Settings')?.modules).toEqual(['config', 'settings']);
        expect(lookup_for(from, 'self::Inner')?.modules).toEqual(['config', 'mail']);
        expect(lookup_for(from, 'super::super::Top')?.modules).toEqual([]);
    });

    it('leaves other crates alone', () => {
        expect(lookup_for('src/config/mail.rs', 'laravel::mail::Mail')).toBeNull();
        expect(lookup_for('src/lib.rs', 'super::Thing')).toBeNull();
    });
});

describe('import_lookups', () => {
    it('looks up imported names the file uses but does not define', () => {
        const file = rendered(
            [{ name: 'mail' }],
            {
                names: {
                    Settings: 'crate::config::settings::Settings',
                    Mail: 'laravel::mail::Mail',
                    models: 'crate::models',
                },
                globs: ['super::helpers'],
            },
            [
                { name: 'Settings', written_path: 'Settings' },
                { name: 'from_env', written_path: 'Settings::from_env' },
                { name: 'Mail', written_path: 'Mail' },
                { name: 'User', written_path: 'models::User' },
                { name: 'helper', written_path: 'helper' },
                { name: 'mail', written_path: 'mail' },
                { name: 'Settings', written_path: 'Settings' },
            ],
        );
        expect(import_lookups('src/config/mail.rs', file)).toEqual([
            { root: 'src/', modules: ['config', 'settings'], name: 'Settings' },
            { root: 'src/', modules: ['models'], name: 'User' },
            { root: 'src/', modules: ['config', 'helpers'], name: 'helper' },
        ]);
    });

    it('finds nothing to follow in other languages, whose links stay within the changed files', () => {
        const file = rendered([{ name: 'load' }], { names: { Settings: './settings' }, globs: [] }, [
            { name: 'Settings', written_path: 'Settings' },
        ]);
        expect(import_lookups('src/lib/load.ts', file)).toEqual([]);
        expect(import_lookups('pkg/server/load.go', file)).toEqual([]);
    });
});

describe('resolve_import', () => {
    it('finds the item in the module file, trying mod.rs too', async () => {
        const files: Record<string, RenderedFile> = {
            'src/config/settings/mod.rs': rendered([{ name: 'Settings' }]),
        };
        const loaded: string[] = [];
        const found = await resolve_import(
            { root: 'src/', modules: ['config', 'settings'], name: 'Settings' },
            async (p) => {
                loaded.push(p);
                return files[p] ?? null;
            },
        );
        expect(found?.path).toBe('src/config/settings/mod.rs');
        expect(found?.item.name).toBe('Settings');
        expect(loaded).toEqual(['src/config/settings.rs', 'src/config/settings/mod.rs']);
    });

    it('follows pub use re-exports and globs', async () => {
        const files: Record<string, RenderedFile> = {
            'src/models/mod.rs': rendered([], { names: { User: 'user::User' }, globs: ['self::post'] }),
            'src/models/user.rs': rendered([{ name: 'User' }]),
            'src/models/post.rs': rendered([{ name: 'Post' }]),
        };
        const load = async (p: string) => files[p] ?? null;
        expect((await resolve_import({ root: 'src/', modules: ['models'], name: 'User' }, load))?.path).toBe(
            'src/models/user.rs',
        );
        expect((await resolve_import({ root: 'src/', modules: ['models'], name: 'Post' }, load))?.path).toBe(
            'src/models/post.rs',
        );
    });

    it('ignores nested items and gives up when nothing matches', async () => {
        const files: Record<string, RenderedFile> = {
            'src/a.rs': rendered([{ name: 'Impl' }, { name: 'new', parent: 0 }]),
        };
        const load = async (p: string) => files[p] ?? null;
        expect(await resolve_import({ root: 'src/', modules: ['a'], name: 'new' }, load)).toBeNull();
        expect(await resolve_import({ root: 'src/', modules: ['missing'], name: 'X' }, load)).toBeNull();
    });
});
