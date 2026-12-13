import { describe, expect, it } from 'vite-plus/test';
import type { RenderedFile } from './rendered';
import {
    alias_targets,
    crate_module,
    go_module_path,
    go_package_dir,
    go_package_files,
    import_lookups,
    join_path,
    lookup_for,
    module_candidates,
    module_config_from,
    module_files,
    parse_jsonc,
    resolve_import,
    type ImportLookup,
    type ImportSources,
} from './symbol_imports';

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

function rust(modules: string[], name: string): ImportLookup {
    return { kind: 'rust', root: 'src/', modules, name, local: name };
}

/** Sources over an in-memory repository; `listed: false` withholds the file listing. */
function repo(files: Record<string, RenderedFile | string>, listed = true): ImportSources & { loaded: string[] } {
    const loaded: string[] = [];
    return {
        loaded,
        render: async (path) => {
            loaded.push(path);
            const file = files[path];
            return typeof file === 'object' ? file : null;
        },
        text: async (path) => {
            const file = files[path];
            return typeof file === 'string' ? file : null;
        },
        paths: async () => (listed ? new Set(Object.keys(files)) : null),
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
            kind: 'rust',
            local: 'Settings',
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
            rust(['config', 'settings'], 'Settings'),
            rust(['models'], 'User'),
            rust(['config', 'helpers'], 'helper'),
        ]);
    });
});

describe('resolve_import', () => {
    it('finds the item in the module file, trying mod.rs too', async () => {
        const files: Record<string, RenderedFile> = {
            'src/config/settings/mod.rs': rendered([{ name: 'Settings' }]),
        };
        const loaded: string[] = [];
        const found = await resolve_import(rust(['config', 'settings'], 'Settings'), {
            render: async (p) => {
                loaded.push(p);
                return files[p] ?? null;
            },
        });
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
        const load = { render: async (p: string) => files[p] ?? null };
        expect((await resolve_import(rust(['models'], 'User'), load))?.path).toBe('src/models/user.rs');
        expect((await resolve_import(rust(['models'], 'Post'), load))?.path).toBe('src/models/post.rs');
    });

    it('ignores nested items and gives up when nothing matches', async () => {
        const files: Record<string, RenderedFile> = {
            'src/a.rs': rendered([{ name: 'Impl' }, { name: 'new', parent: 0 }]),
        };
        const load = { render: async (p: string) => files[p] ?? null };
        expect(await resolve_import(rust(['a'], 'new'), load)).toBeNull();
        expect(await resolve_import(rust(['missing'], 'X'), load)).toBeNull();
    });
});

describe('module paths', () => {
    it('joins relative paths', () => {
        expect(join_path('resources/js/pages', '../lib/diff')).toBe('resources/js/lib/diff');
        expect(join_path('', './a/./b')).toBe('a/b');
    });

    it('tries extensions, index files and the .ts behind a .js specifier', () => {
        expect(module_candidates('src/a').slice(0, 3)).toEqual(['src/a.ts', 'src/a.tsx', 'src/a.d.ts']);
        expect(module_candidates('src/a')).toContain('src/a/index.ts');
        expect(module_candidates('src/a.js').slice(0, 3)).toEqual(['src/a.js', 'src/a.ts', 'src/a.tsx']);
        expect(module_candidates('src/A.svelte')[0]).toBe('src/A.svelte');
        // `flavor.svelte` is a module named flavor.svelte.ts, not a component.
        expect(module_candidates('lib/flavor.svelte')).toContain('lib/flavor.svelte.ts');
    });

    it('reads tsconfig paths with comments and trailing commas', () => {
        const json = parse_jsonc(`{
            // aliases
            "compilerOptions": { /* bundler */ "paths": { "@/*": ["./resources/js/*"], }, },
        }`);
        const config = module_config_from('app/tsconfig.json', json, null);
        expect(config).toEqual({ paths: { '@/*': ['app/resources/js/*'] }, base_url: null });
        expect(alias_targets('@/lib/diff', config)).toEqual(['app/resources/js/lib/diff']);
        expect(alias_targets('svelte', config)).toEqual([]);
        expect(parse_jsonc('{ nope')).toBeNull();
    });

    it('resolves paths against baseUrl and inherits them through extends', () => {
        const base = module_config_from(
            'tsconfig.base.json',
            { compilerOptions: { baseUrl: 'src', paths: { '~lib': ['lib/index.ts'] } } },
            null,
        );
        expect(base).toEqual({ paths: { '~lib': ['src/lib/index.ts'] }, base_url: 'src' });
        const child = module_config_from('web/tsconfig.json', { compilerOptions: {} }, base);
        expect(alias_targets('~lib', child)).toEqual(['src/lib/index.ts', 'src/~lib']);
        expect(alias_targets('utils/x', child)).toEqual(['src/utils/x']);
    });
});

describe('module imports', () => {
    const importer = rendered(
        [{ name: 'main' }],
        {
            names: {
                Settings: '@/lib/settings::Settings',
                load_it: './load::load',
                Widget: '../components/Widget::default',
                ns: './namespace',
                untrack: 'svelte::untrack',
            },
            globs: [],
        },
        [
            { name: 'Settings', written_path: 'Settings' },
            { name: 'load_it', written_path: 'load_it' },
            { name: 'Widget', written_path: 'Widget' },
            { name: 'ns', written_path: 'ns' },
            { name: 'untrack', written_path: 'untrack' },
            { name: 'main', written_path: 'main' },
        ],
    );
    const from = 'resources/js/pages/Show.svelte';

    it('looks up named, renamed and default imports', () => {
        const lookups = import_lookups(from, importer);
        expect(
            lookups.map((lookup) => lookup.kind === 'module' && [lookup.specifier, lookup.name, lookup.local]),
        ).toEqual([
            ['@/lib/settings', 'Settings', 'Settings'],
            ['./load', 'load', 'load_it'],
            ['../components/Widget', 'default', 'Widget'],
            ['svelte', 'untrack', 'untrack'],
        ]);
    });

    it('resolves aliases, relative paths, re-exports and default exports', async () => {
        const sources = repo({
            'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./resources/js/*"] } } }',
            'resources/js/lib/settings/index.ts': rendered([], { names: {}, globs: ['./types'] }),
            'resources/js/lib/settings/types.ts': rendered([{ name: 'Settings' }]),
            'resources/js/pages/load.ts': rendered([], { names: { load: '../lib/io.js::read' }, globs: [] }),
            'resources/js/lib/io.ts': rendered([{ name: 'read' }]),
            'resources/js/components/Widget.ts': rendered([{ name: 'make_widget' }], {
                names: { default: 'make_widget' },
                globs: [],
            }),
        });
        const found = await Promise.all(
            import_lookups(from, importer).map((lookup) => resolve_import(lookup, sources)),
        );
        expect(found.map((result) => result && `${result.path}#${result.item.name}`)).toEqual([
            'resources/js/lib/settings/types.ts#Settings',
            'resources/js/lib/io.ts#read',
            'resources/js/components/Widget.ts#make_widget',
            null,
        ]);
        // The listing picks exact files: nothing that doesn't exist is fetched.
        expect(new Set(sources.loaded)).toEqual(
            new Set([
                'resources/js/lib/settings/index.ts',
                'resources/js/lib/settings/types.ts',
                'resources/js/pages/load.ts',
                'resources/js/lib/io.ts',
                'resources/js/components/Widget.ts',
            ]),
        );
    });

    it('follows a default export that is itself imported', async () => {
        const sources = repo({
            'src/a.ts': rendered([], { names: { Thing: './b::Thing', default: './b::Thing' }, globs: [] }),
            'src/b.ts': rendered([{ name: 'Thing' }]),
        });
        const lookup: ImportLookup = {
            kind: 'module',
            from: 'src/main.ts',
            specifier: './a',
            name: 'default',
            local: 'A',
        };
        expect((await resolve_import(lookup, sources))?.path).toBe('src/b.ts');
    });

    it('probes a few candidates when there is no file listing', async () => {
        const sources = repo({ 'src/a/index.ts': rendered([{ name: 'A' }]) }, false);
        const lookup: ImportLookup = { kind: 'module', from: 'src/main.ts', specifier: './a', name: 'A', local: 'A' };
        expect(await resolve_import(lookup, sources)).toBeNull();
        expect(sources.loaded).toEqual(['src/a.ts', 'src/a.tsx', 'src/a.d.ts', 'src/a.js']);
    });
});

describe('go imports', () => {
    const from = 'internal/orders/refund.go';
    const importer = rendered(
        [{ name: 'Refund' }],
        { names: { billing: 'example.com/shop/internal/billing', fmt: 'fmt' }, globs: [] },
        [
            { name: 'Money', written_path: 'billing::Money' },
            { name: 'Order', written_path: 'Order' },
            { name: 'Println', written_path: 'fmt::Println' },
            { name: 'Refund', written_path: 'Refund' },
        ],
    );

    it('reads the module path and maps import paths to directories', () => {
        expect(go_module_path('// x\nmodule example.com/shop\n\ngo 1.22\n')).toBe('example.com/shop');
        expect(go_package_dir('example.com/shop/internal/billing', 'example.com/shop', 'services')).toBe(
            'services/internal/billing',
        );
        expect(go_package_dir('github.com/other/lib', 'example.com/shop', '')).toBeNull();
    });

    it('reads files named like the symbol first, skipping tests and other directories', () => {
        const paths = [
            'pkg/a.go',
            'pkg/order_item.go',
            'pkg/order.go',
            'pkg/order_test.go',
            'pkg/sub/order.go',
            'pkg/main.go',
        ];
        expect(go_package_files(paths, 'pkg', 'OrderItem', 'pkg/main.go')).toEqual([
            'pkg/order_item.go',
            'pkg/order.go',
            'pkg/a.go',
        ]);
    });

    it('resolves same-package names and package-qualified names through go.mod', async () => {
        const sources = repo({
            'go.mod': 'module example.com/shop\n',
            'internal/orders/refund.go': importer,
            'internal/orders/order.go': rendered([{ name: 'Order' }]),
            'internal/billing/money.go': rendered([{ name: 'Money' }]),
        });
        const lookups = import_lookups(from, importer);
        expect(lookups.map((lookup) => lookup.kind === 'go' && [lookup.package, lookup.name])).toEqual([
            ['example.com/shop/internal/billing', 'Money'],
            [null, 'Order'],
            ['fmt', 'Println'],
        ]);
        const found = await Promise.all(lookups.map((lookup) => resolve_import(lookup, sources)));
        expect(found.map((result) => result?.path ?? null)).toEqual([
            'internal/billing/money.go',
            'internal/orders/order.go',
            null,
        ]);
    });

    it('resolves nothing without a file listing', async () => {
        const lookup: ImportLookup = { kind: 'go', from, package: null, name: 'Order', local: 'Order' };
        expect(
            await resolve_import(lookup, repo({ 'internal/orders/order.go': rendered([{ name: 'Order' }]) }, false)),
        ).toBeNull();
    });
});
