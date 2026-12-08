import type { MergeMethod, PullStackEntry } from './types';

const METHOD_NAMES: Record<MergeMethod, string> = {
    merge: 'merge commits',
    squash: 'squash',
    rebase: 'rebase',
};

/** "Merge 3 PRs: #1 → #2 → #3 into main via squash": what merging the stack up to the last entry does. */
export function stack_merge_summary(
    chain: Pick<PullStackEntry, 'number'>[],
    base_branch: string,
    method: MergeMethod,
): string {
    const count = chain.length === 1 ? '1 PR' : `${chain.length} PRs`;
    const path = chain.map((entry) => `#${entry.number}`).join(' → ');
    return `Merge ${count}: ${path} into ${base_branch} via ${METHOD_NAMES[method]}`;
}
