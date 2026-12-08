import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { build_transforms } from '../../scripts/build-transforms.mjs';

describe('server transform bundle', () => {
    it('matches the sources (run `npm run build:transforms` after editing resources/transforms)', async () => {
        const bundle_url = new URL('../../src/services/transforms/runtime.bundle.js', import.meta.url);
        const checked_in = readFileSync(bundle_url, 'utf8');
        expect(checked_in === (await build_transforms())).toBe(true);
    });
});
