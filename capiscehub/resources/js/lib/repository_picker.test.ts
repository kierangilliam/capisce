import { describe, expect, it } from 'vite-plus/test';
import { filter_repositories, parse_repository_slug, step_selection } from './repository_picker';
import type { GitHubUserRepository } from './types';

const repo = (full_name: string, description: string | null = null): GitHubUserRepository => {
    const [owner, name] = full_name.split('/') as [string, string];
    return { owner, name, full_name, default_branch: 'main', description, private: false, updated_at: '' };
};

const REPOS = [
    repo('acme/website', 'Marketing site for capisce'),
    repo('acme/capisce'),
    repo('kieran/capisce-hub'),
    repo('capisce/tools'),
];

describe('filter_repositories', () => {
    it('keeps every repository for an empty query', () => {
        expect(filter_repositories(REPOS, '  ')).toEqual(REPOS);
    });

    it('ranks name prefixes, then full-name prefixes, then other matches', () => {
        expect(filter_repositories(REPOS, 'capisce').map((r) => r.full_name)).toEqual([
            'acme/capisce',
            'kieran/capisce-hub',
            'capisce/tools',
            'acme/website',
        ]);
    });

    it('matches every word, in the name or the description', () => {
        expect(filter_repositories(REPOS, 'acme marketing').map((r) => r.full_name)).toEqual(['acme/website']);
        expect(filter_repositories(REPOS, 'nothing-here')).toEqual([]);
    });
});

describe('parse_repository_slug', () => {
    it('reads owner/name and GitHub URLs', () => {
        expect(parse_repository_slug('acme/api')).toEqual({ owner: 'acme', name: 'api' });
        expect(parse_repository_slug('https://github.com/acme/api.git')).toEqual({ owner: 'acme', name: 'api' });
    });

    it('ignores anything else', () => {
        expect(parse_repository_slug('acme')).toBeNull();
        expect(parse_repository_slug('acme/api/pulls')).toBeNull();
        expect(parse_repository_slug('acme marketing/site')).toBeNull();
    });
});

describe('step_selection', () => {
    it('wraps at both ends', () => {
        expect(step_selection(0, 1, 3)).toBe(1);
        expect(step_selection(2, 1, 3)).toBe(0);
        expect(step_selection(0, -1, 3)).toBe(2);
        expect(step_selection(4, 1, 0)).toBe(0);
    });
});
