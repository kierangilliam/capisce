import { describe, expect, it } from 'vite-plus/test';
import { describe_staleness, same_stack, has_conflicts } from './merge_state';
import type { GitHubPullDetail, PullMergeState, PullStack } from './types';

const pull = {
    state: 'open',
    merged: false,
    head_sha: 'aaa',
    base_ref: 'feat/five',
} as GitHubPullDetail;

function fresh(overrides: Partial<PullMergeState> = {}): PullMergeState {
    return {
        number: 6,
        state: 'open',
        merged: false,
        draft: false,
        mergeable: true,
        mergeable_state: 'clean',
        head_sha: 'aaa',
        base_ref: 'feat/five',
        stack: null,
        ...overrides,
    };
}

describe('describe_staleness', () => {
    it('is quiet while GitHub matches the page', () => {
        expect(describe_staleness(pull, fresh())).toBeNull();
    });

    it('reports a retarget after the stack below merged', () => {
        expect(describe_staleness(pull, fresh({ base_ref: 'main', head_sha: 'bbb' }))).toContain('retargeted');
    });

    it('reports a rebased head', () => {
        expect(describe_staleness(pull, fresh({ head_sha: 'bbb' }))).toContain('new commits');
    });

    it('reports a merge that happened elsewhere', () => {
        expect(describe_staleness(pull, fresh({ merged: true, state: 'closed' }))).toContain('merged');
    });
});

describe('same_stack', () => {
    const stack: PullStack = {
        position: 2,
        base_branch: 'main',
        pulls: [
            { number: 1, title: 'one', head_ref: 'feat/1', head_sha: 'a', draft: false },
            { number: 2, title: 'two', head_ref: 'feat/2', head_sha: 'b', draft: false },
        ],
    };

    it('matches identical stacks and spots a merged parent', () => {
        expect(same_stack(stack, structuredClone(stack))).toBe(true);
        expect(same_stack(stack, { ...stack, position: 1, pulls: stack.pulls.slice(1) })).toBe(false);
        expect(same_stack(stack, null)).toBe(false);
        expect(same_stack(null, null)).toBe(true);
    });
});

describe('has_conflicts', () => {
    it('is true when GitHub says the branch is unmergeable or dirty', () => {
        expect(has_conflicts({ mergeable: false, mergeable_state: 'dirty' })).toBe(true);
        expect(has_conflicts({ mergeable: false, mergeable_state: null })).toBe(true);
        expect(has_conflicts({ mergeable: null, mergeable_state: 'dirty' })).toBe(true);
    });

    it('is false while GitHub is still computing, or when only checks or reviews block the merge', () => {
        expect(has_conflicts({ mergeable: null, mergeable_state: 'unknown' })).toBe(false);
        expect(has_conflicts({ mergeable: true, mergeable_state: 'blocked' })).toBe(false);
        expect(has_conflicts({ mergeable: true, mergeable_state: 'behind' })).toBe(false);
    });
});
