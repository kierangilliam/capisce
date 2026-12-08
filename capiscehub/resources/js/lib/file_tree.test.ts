import { describe, expect, it } from 'vite-plus/test';
import { tree_file_order } from './file_tree';

describe('tree_file_order', () => {
    it('lists folders before files at every level, like the sidebar', () => {
        expect(
            tree_file_order([
                'capiscehub/Cargo.lock',
                'capiscehub/Cargo.toml',
                'capiscehub/src/routes/web.rs',
                'capiscehub/resources/js/app.ts',
                'README.md',
                'capiscehub/src/lib.rs',
            ]),
        ).toEqual([
            'capiscehub/resources/js/app.ts',
            'capiscehub/src/routes/web.rs',
            'capiscehub/src/lib.rs',
            'capiscehub/Cargo.lock',
            'capiscehub/Cargo.toml',
            'README.md',
        ]);
    });
});
