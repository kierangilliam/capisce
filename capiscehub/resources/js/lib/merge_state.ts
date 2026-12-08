import type { GitHubPullDetail, PullMergeState, PullStack, Repository } from './types';

export function pull_api_base(repository: Repository, number: number): string {
    return `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${number}`;
}

/** Asks GitHub (through the server, bypassing its cache) for the pull request's current head, base and stack. */
export async function fetch_merge_state(repository: Repository, number: number): Promise<PullMergeState | null> {
    try {
        const response = await fetch(`${pull_api_base(repository, number)}/merge`, {
            headers: { accept: 'application/json' },
        });
        if (!response.ok) return null;
        return (await response.json()) as PullMergeState;
    } catch {
        return null;
    }
}

/**
 * Why the loaded page no longer matches GitHub, or null when it still does. GitHub rebases and
 * retargets a stacked pull request when the pull requests below it merge, so the head and base the
 * page shows can go stale without anyone pushing to the branch.
 */
export function describe_staleness(pull: GitHubPullDetail, fresh: PullMergeState): string | null {
    if (fresh.merged && !pull.merged) return 'This pull request was merged on GitHub.';
    if (fresh.state !== pull.state) return `This pull request is now ${fresh.state} on GitHub.`;
    if (fresh.base_ref !== pull.base_ref) {
        return `GitHub retargeted this pull request onto ${fresh.base_ref} (it was ${pull.base_ref}).`;
    }
    if (fresh.head_sha !== pull.head_sha) {
        return 'GitHub has new commits on this pull request (or rebased it after its base merged).';
    }
    return null;
}

/** Whether two stacks list the same pull requests in the same order at the same heads. */
export function same_stack(a: PullStack | null, b: PullStack | null): boolean {
    if (!a || !b) return a === b;
    return (
        a.base_branch === b.base_branch &&
        a.pulls.length === b.pulls.length &&
        a.pulls.every((entry, index) => {
            const other = b.pulls[index]!;
            return entry.number === other.number && entry.head_sha === other.head_sha;
        })
    );
}

export type Mergeability = Pick<GitHubPullDetail, 'mergeable' | 'mergeable_state'>;

/** Whether GitHub reports conflicts with the base branch (`mergeable` is null while it's still computing). */
export function has_conflicts(state: Mergeability): boolean {
    return state.mergeable === false || state.mergeable_state === 'dirty';
}
