import { describe, expect, it } from 'vite-plus/test';
import { row_status, type PullReviewProgress } from './pull_progress';

const progress = (overrides: Partial<PullReviewProgress> = {}): PullReviewProgress => ({
    head_sha: 'abc',
    changed_files: 4,
    viewed_paths: ['Cargo.lock'],
    mergeable: true,
    mergeable_state: 'clean',
    ...overrides,
});

describe('row_status', () => {
    it('counts the files the server reports viewed', () => {
        expect(row_status(progress())).toEqual({ viewed: 1, total: 4, conflicts: false });
    });

    it('adds the files a signed-out reader marked in this browser', () => {
        expect(row_status(progress(), { 'src/a.rs': true, 'Cargo.lock': true, 'src/b.rs': false }).viewed).toBe(2);
    });

    it('never counts more viewed files than the pull request changes', () => {
        expect(row_status(progress({ changed_files: 1 }), { 'src/a.rs': true }).viewed).toBe(1);
    });

    it('flags conflicts with the base', () => {
        expect(row_status(progress({ mergeable: false, mergeable_state: 'dirty' })).conflicts).toBe(true);
        expect(row_status(progress({ mergeable: null, mergeable_state: 'unknown' })).conflicts).toBe(false);
    });
});
