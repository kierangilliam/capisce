import { describe, expect, it } from 'vite-plus/test';
import { stack_merge_summary } from './stack_merge';

describe('stack_merge_summary', () => {
    it('lists the pull requests bottom first with the base and method', () => {
        const chain = [{ number: 41 }, { number: 42 }, { number: 43 }];
        expect(stack_merge_summary(chain, 'main', 'squash')).toBe('Merge 3 PRs: #41 → #42 → #43 into main via squash');
        expect(stack_merge_summary(chain.slice(0, 1), 'trunk', 'merge')).toBe(
            'Merge 1 PR: #41 into trunk via merge commits',
        );
    });
});
