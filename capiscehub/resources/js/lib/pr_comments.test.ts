import { describe, expect, it } from 'vite-plus/test';
import type { RichDiffLine } from './diff';
import {
    comment_anchor,
    composer_label,
    first_row_by_anchor,
    initial_destination,
    line_snippet,
    private_threads_by_anchor,
} from './pr_comments';
import type { Comment } from './types';

function line(partial: Partial<RichDiffLine> & Pick<RichDiffLine, 'kind'>): RichDiffLine {
    return { old_number: null, new_number: null, text: '', source_line: null, refs: [], item: null, ...partial };
}

function comment(partial: Partial<Comment> & Pick<Comment, 'id' | 'line'>): Comment {
    return {
        repository_id: 1,
        user_id: 1,
        pull_number: 7,
        branch: 'feature',
        path: 'src/lib.rs',
        item_key: null,
        side: 'RIGHT',
        commit_sha: 'head',
        code_snippet: null,
        parent_id: null,
        author_kind: 'user',
        body: 'note',
        carried_to_main: false,
        resolved_at: null,
        created_at: '2026-12-07T00:00:00Z',
        ...partial,
    };
}

describe('comment_anchor', () => {
    it('anchors added lines on the head side by new line number', () => {
        expect(comment_anchor(line({ kind: 'add', new_number: 3, source_line: 3 }))).toEqual({
            side: 'RIGHT',
            line: 3,
        });
    });

    it('anchors deleted lines on the base side by old line number', () => {
        expect(comment_anchor(line({ kind: 'delete', old_number: 9, source_line: 9 }))).toEqual({
            side: 'LEFT',
            line: 9,
        });
    });

    it('anchors context lines on the head side even though both numbers exist', () => {
        // The left column of a split diff shows old line 9 for this row; posting LEFT with
        // the new-side line number put comments on the wrong side and line.
        expect(comment_anchor(line({ kind: 'context', old_number: 9, new_number: 4, source_line: 4 }))).toEqual({
            side: 'RIGHT',
            line: 4,
        });
    });

    it('maps pseudocode rows to the real source line', () => {
        expect(comment_anchor(line({ kind: 'add', new_number: 3, source_line: 17 }))).toEqual({
            side: 'RIGHT',
            line: 17,
        });
        expect(comment_anchor(line({ kind: 'delete', old_number: 2, source_line: 30 }))).toEqual({
            side: 'LEFT',
            line: 30,
        });
    });

    it('returns null for empty cells', () => {
        expect(comment_anchor(null)).toBeNull();
        expect(comment_anchor(line({ kind: 'add' }))).toBeNull();
    });
});

describe('composer_label', () => {
    it('names the side and, in pseudocode, the source language and line', () => {
        expect(composer_label({ side: 'RIGHT', line: 4 }, null)).toBe('Comment on line 4');
        expect(composer_label({ side: 'LEFT', line: 9 }, null)).toBe('Comment on deleted line 9');
        expect(composer_label({ side: 'RIGHT', line: 17 }, 'Rust')).toBe('Comment on Rust line 17');
        expect(composer_label({ side: 'LEFT', line: 3 }, 'Go')).toBe('Comment on Go deleted line 3');
    });
});

describe('first_row_by_anchor', () => {
    it('keeps the first row for anchors shared by several pseudocode rows', () => {
        const owners = first_row_by_anchor([
            { key: 'a', anchors: [{ side: 'RIGHT', line: 5 }] },
            {
                key: 'b',
                anchors: [
                    { side: 'RIGHT', line: 5 },
                    { side: 'LEFT', line: 5 },
                ],
            },
        ]);
        expect(owners.get('RIGHT:5')).toBe('a');
        expect(owners.get('LEFT:5')).toBe('b');
    });
});

describe('private_threads_by_anchor', () => {
    it('groups replies under unresolved roots by side and line', () => {
        const threads = private_threads_by_anchor([
            comment({ id: 1, line: 4 }),
            comment({ id: 2, line: 9, side: 'LEFT' }),
            comment({ id: 3, line: 4, parent_id: 1, author_kind: 'agent' }),
            comment({ id: 4, line: 6, resolved_at: '2026-12-07T01:00:00Z' }),
            comment({ id: 5, line: 6, parent_id: 4 }),
        ]);
        expect(threads.get('RIGHT:4')?.map((t) => [t.root.id, t.replies.map((r) => r.id)])).toEqual([[1, [3]]]);
        expect(threads.get('LEFT:9')?.[0]?.root.id).toBe(2);
        expect(threads.has('RIGHT:6')).toBe(false);
    });
});

describe('line_snippet', () => {
    it('returns the 1-based line text', () => {
        expect(line_snippet('a\n  b  \nc', 2)).toBe('  b');
        expect(line_snippet('a', 3)).toBeNull();
        expect(line_snippet(undefined, 1)).toBeNull();
    });
});

describe('initial_destination', () => {
    it('uses the remembered destination when available, else the other one', () => {
        expect(initial_destination('agent', { agent: true, github: true })).toBe('agent');
        expect(initial_destination('github', { agent: true, github: true })).toBe('github');
        expect(initial_destination('github', { agent: true, github: false })).toBe('agent');
        expect(initial_destination('agent', { agent: false, github: true })).toBe('github');
        expect(initial_destination('agent', { agent: false, github: false })).toBeNull();
    });
});
