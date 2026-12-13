import { describe, expect, it } from 'vite-plus/test';
import { github_shortcuts, matches_command } from './github_shortcuts';

describe('github_shortcuts', () => {
    it('returns repository-scoped GitHub shortcuts when owner and name are provided', () => {
        const shortcuts = github_shortcuts('kierangilliam', 'capisce');
        const by_id = new Map(shortcuts.map((s) => [s.id, s]));

        expect(by_id.get('gh-issues')?.url).toBe('https://github.com/kierangilliam/capisce/issues');
        expect(by_id.get('gh-actions')?.url).toBe('https://github.com/kierangilliam/capisce/actions');
        expect(by_id.get('gh-discussions')?.url).toBe('https://github.com/kierangilliam/capisce/discussions');
        expect(by_id.get('gh-projects')?.url).toBe('https://github.com/kierangilliam/capisce/projects');
        expect(by_id.get('gh-releases')?.url).toBe('https://github.com/kierangilliam/capisce/releases');
        expect(by_id.get('gh-commits')?.url).toBe('https://github.com/kierangilliam/capisce/commits');
        expect(by_id.get('gh-branches')?.url).toBe('https://github.com/kierangilliam/capisce/branches');
        expect(by_id.get('gh-tags')?.url).toBe('https://github.com/kierangilliam/capisce/tags');
        expect(by_id.get('gh-wiki')?.url).toBe('https://github.com/kierangilliam/capisce/wiki');
        expect(by_id.get('gh-security')?.url).toBe('https://github.com/kierangilliam/capisce/security');
        expect(by_id.get('gh-insights')?.url).toBe('https://github.com/kierangilliam/capisce/pulse');
        expect(by_id.get('gh-settings')?.url).toBe('https://github.com/kierangilliam/capisce/settings');
        expect(by_id.get('gh-new-issue')?.url).toBe('https://github.com/kierangilliam/capisce/issues/new/choose');
        expect(by_id.get('gh-notifications')?.url).toBe('https://github.com/notifications');
    });

    it('URL-encodes owner and repository name segments', () => {
        const shortcuts = github_shortcuts('my org', 'my/repo');
        const issues = shortcuts.find((s) => s.id === 'gh-issues');
        expect(issues?.url).toBe('https://github.com/my%20org/my%2Frepo/issues');
    });

    it('returns global GitHub shortcuts outside a repository', () => {
        const shortcuts = github_shortcuts();
        const urls = shortcuts.map((s) => s.url);
        expect(urls).toContain('https://github.com/notifications');
        expect(urls).toContain('https://github.com/issues');
        expect(urls).toContain('https://github.com/pulls');
        expect(urls).toContain('https://github.com');
    });
});

describe('matches_command', () => {
    const actions_cmd = {
        label: 'Go to Actions',
        hint: 'GitHub ↗',
        group: 'GitHub',
        keywords: 'ci workflows runs checks',
    };

    it('matches empty queries', () => {
        expect(matches_command('', actions_cmd)).toBe(true);
        expect(matches_command('   ', actions_cmd)).toBe(true);
    });

    it('matches across label, hint, group, and keywords with multi-word queries', () => {
        expect(matches_command('actions', actions_cmd)).toBe(true);
        expect(matches_command('go to actions', actions_cmd)).toBe(true);
        expect(matches_command('go actions', actions_cmd)).toBe(true);
        expect(matches_command('github actions', actions_cmd)).toBe(true);
        expect(matches_command('ci', actions_cmd)).toBe(true);
        expect(matches_command('workflows', actions_cmd)).toBe(true);
        expect(matches_command('issues', actions_cmd)).toBe(false);
    });
});
