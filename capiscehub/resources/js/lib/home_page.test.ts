import { describe, expect, it } from 'vite-plus/test';
import { home_choices, home_label } from './home_page';

describe('home_label', () => {
    it('names the page `/` opens', () => {
        expect(home_label(null)).toBe('Default');
        expect(home_label('/repositories')).toBe('Your repositories');
        expect(home_label('/acme/api/pulls')).toBe('acme/api pull requests');
        expect(home_label('/acme/api')).toBe('acme/api code');
    });
});

describe('home_choices', () => {
    it('offers the default and Your repositories anywhere', () => {
        expect(home_choices(null, null).map((choice) => choice.path)).toEqual([null, '/repositories']);
    });

    it('offers the pull requests of the repository being looked at', () => {
        expect(home_choices(null, { owner: 'acme', name: 'api' }).map((choice) => choice.path)).toEqual([
            null,
            '/repositories',
            '/acme/api/pulls',
        ]);
    });

    it('keeps the saved page listed and does not repeat it', () => {
        expect(home_choices('/acme/web/pulls', { owner: 'acme', name: 'api' }).map((choice) => choice.path)).toEqual([
            null,
            '/repositories',
            '/acme/web/pulls',
            '/acme/api/pulls',
        ]);
        expect(home_choices('/acme/api/pulls', { owner: 'acme', name: 'api' }).map((choice) => choice.path)).toEqual([
            null,
            '/repositories',
            '/acme/api/pulls',
        ]);
    });
});
