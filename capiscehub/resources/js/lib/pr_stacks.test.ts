import { describe, expect, it } from 'vite-plus/test';
import { group_pull_stacks } from './pr_stacks';
import type { GitHubPullRequest } from './types';

function pr(
    number: number,
    head_ref: string,
    base_ref: string,
    extra: Partial<GitHubPullRequest> = {},
): GitHubPullRequest {
    return {
        number,
        title: `PR ${number}`,
        state: 'open',
        draft: false,
        merged: false,
        html_url: '',
        user_login: 'alice',
        head_ref,
        base_ref,
        updated_at: '2026-12-01T00:00:00Z',
        ...extra,
    };
}

function shape(pulls: GitHubPullRequest[]) {
    return group_pull_stacks(pulls).map((row) =>
        row.kind === 'pull' ? row.pull.number : row.pulls.map((p) => p.number),
    );
}

describe('group_pull_stacks', () => {
    it("collapses a chain into one row, parent first, at its first member's place", () => {
        const pulls = [
            pr(10, 'solo', 'main'),
            pr(3, 'c', 'b'),
            pr(9, 'x', 'main'),
            pr(1, 'a', 'main'),
            pr(2, 'b', 'a'),
        ];
        expect(shape(pulls)).toEqual([10, [1, 2, 3], 9]);
    });

    it('keeps branching children in the same stack', () => {
        expect(shape([pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(3, 'c', 'a')])).toEqual([[1, 2, 3]]);
    });

    it('records the branch the stack lands on', () => {
        const [row] = group_pull_stacks([pr(2, 'b', 'a'), pr(1, 'a', 'develop')]);
        expect(row).toMatchObject({ kind: 'stack', base_ref: 'develop' });
    });

    it('never groups merged or closed pull requests', () => {
        const pulls = [pr(1, 'a', 'main', { state: 'closed', merged: true }), pr(2, 'b', 'a')];
        expect(shape(pulls)).toEqual([1, 2]);
    });

    it('survives a cycle of branches', () => {
        expect(shape([pr(1, 'a', 'b'), pr(2, 'b', 'a')])).toEqual([[2, 1]]);
    });
});
