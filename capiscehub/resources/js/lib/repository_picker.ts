import type { GitHubUserRepository } from './types';

/**
 * Repositories whose name or description contains every word of the query, best first:
 * a repository name that starts with the query, then a full name that does, then the rest
 * (in GitHub's order, most recently updated first).
 */
export function filter_repositories(repositories: GitHubUserRepository[], query: string): GitHubUserRepository[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return repositories;
    const words = needle.split(/\s+/);
    const rank = (repo: GitHubUserRepository) => {
        if (repo.name.toLowerCase().startsWith(needle)) return 0;
        if (repo.full_name.toLowerCase().startsWith(needle)) return 1;
        return 2;
    };
    return repositories
        .filter((repo) => {
            const haystack = `${repo.full_name} ${repo.description ?? ''}`.toLowerCase();
            return words.every((word) => haystack.includes(word));
        })
        .map((repo, index) => ({ repo, index, rank: rank(repo) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ repo }) => repo);
}

/** `owner/name` typed or pasted as a GitHub URL, for pinning a repository that isn't in the list. */
export function parse_repository_slug(query: string): { owner: string; name: string } | null {
    const cleaned = query
        .trim()
        .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '');
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9._-]+$/.test(part))) return null;
    return { owner: parts[0]!, name: parts[1]! };
}

/** Moves a list cursor by `delta`, wrapping at both ends. */
export function step_selection(index: number, delta: number, count: number): number {
    if (count <= 0) return 0;
    return (((index + delta) % count) + count) % count;
}
