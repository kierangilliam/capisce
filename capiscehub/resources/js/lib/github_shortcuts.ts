export type GithubShortcut = {
    id: string;
    label: string;
    url: string;
    keywords?: string;
};

/**
 * GitHub destinations that Capisce Hub does not natively support, meant to open
 * in a new tab from the command palette.
 */
export function github_shortcuts(owner?: string, name?: string): GithubShortcut[] {
    if (owner && name) {
        const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
        return [
            { id: 'gh-issues', label: 'Go to Issues', url: `${base}/issues`, keywords: 'bugs tickets' },
            { id: 'gh-actions', label: 'Go to Actions', url: `${base}/actions`, keywords: 'ci workflows runs checks' },
            { id: 'gh-discussions', label: 'Go to Discussions', url: `${base}/discussions`, keywords: 'forum qa' },
            { id: 'gh-projects', label: 'Go to Projects', url: `${base}/projects`, keywords: 'boards kanban' },
            { id: 'gh-releases', label: 'Go to Releases', url: `${base}/releases`, keywords: 'versions changelog' },
            { id: 'gh-commits', label: 'Go to Commits', url: `${base}/commits`, keywords: 'history log' },
            { id: 'gh-branches', label: 'Go to Branches', url: `${base}/branches`, keywords: 'refs' },
            { id: 'gh-tags', label: 'Go to Tags', url: `${base}/tags` },
            { id: 'gh-wiki', label: 'Go to Wiki', url: `${base}/wiki`, keywords: 'docs documentation' },
            {
                id: 'gh-security',
                label: 'Go to Security',
                url: `${base}/security`,
                keywords: 'advisories dependabot vulnerabilities',
            },
            {
                id: 'gh-insights',
                label: 'Go to Insights',
                url: `${base}/pulse`,
                keywords: 'pulse graphs traffic contributors analytics',
            },
            {
                id: 'gh-settings',
                label: 'Go to Settings',
                url: `${base}/settings`,
                keywords: 'config configuration webhooks',
            },
            { id: 'gh-new-issue', label: 'New issue', url: `${base}/issues/new/choose`, keywords: 'create report bug' },
            {
                id: 'gh-notifications',
                label: 'Go to Notifications',
                url: 'https://github.com/notifications',
                keywords: 'inbox alerts',
            },
        ];
    }

    return [
        {
            id: 'gh-notifications',
            label: 'Go to Notifications',
            url: 'https://github.com/notifications',
            keywords: 'inbox alerts',
        },
        { id: 'gh-issues', label: 'Go to Issues', url: 'https://github.com/issues', keywords: 'bugs tickets' },
        { id: 'gh-pulls', label: 'Go to Pull requests on GitHub', url: 'https://github.com/pulls', keywords: 'prs' },
        { id: 'gh-dashboard', label: 'Go to GitHub Dashboard', url: 'https://github.com', keywords: 'home feed' },
    ];
}

export function matches_command(
    query: string,
    cmd: { label: string; hint?: string; keywords?: string; group?: string },
): boolean {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    const haystack = `${cmd.label} ${cmd.hint ?? ''} ${cmd.keywords ?? ''} ${cmd.group ?? ''}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
}
