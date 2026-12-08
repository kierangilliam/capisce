import { describe, expect, it } from 'vite-plus/test';
import {
    adjacent_path,
    adjacent_stack_pull,
    apply_viewed_change,
    change_block_starts,
    first_visible_index,
    index_after_viewed,
    most_visible_index,
    nearest_line,
    next_block_index,
    review_key_action,
    revert_viewed_change,
} from './review_nav';

describe('next_block_index', () => {
    const landing = 96;
    const viewport_height = 800;

    it('moves forward past the block sitting at the landing offset', () => {
        expect(next_block_index({ tops: [-300, landing, 500], landing, direction: 1, viewport_height })).toBe(2);
    });

    it('moves back past the block sitting at the landing offset (k used to re-select it)', () => {
        expect(next_block_index({ tops: [-300, landing, 500], landing, direction: -1, viewport_height })).toBe(0);
    });

    it('returns null at either end', () => {
        expect(next_block_index({ tops: [landing, 400], landing, direction: -1, viewport_height })).toBeNull();
        expect(next_block_index({ tops: [-400, landing], landing, direction: 1, viewport_height })).toBeNull();
        expect(next_block_index({ tops: [], landing, direction: 1, viewport_height })).toBeNull();
    });

    it('steps by index from a focused block still on screen (mid smooth-scroll)', () => {
        // Positions are mid-animation: block 1 has not reached the landing offset yet.
        const tops = [-50, 300, 340, 900];
        expect(next_block_index({ tops, landing, direction: 1, viewport_height, focused_index: 1 })).toBe(2);
        expect(next_block_index({ tops, landing, direction: -1, viewport_height, focused_index: 1 })).toBe(0);
    });

    it('falls back to positions once the focused block has scrolled off screen', () => {
        const tops = [-2000, -1000, 200, 900];
        expect(next_block_index({ tops, landing, direction: 1, viewport_height, focused_index: 0 })).toBe(2);
    });
});

describe('nearest_line', () => {
    it('returns the row line when present', () => {
        expect(nearest_line([1, 2, 3], 1)).toBe(2);
    });

    it('maps deleted rows to the next line below, else above', () => {
        expect(nearest_line([10, null, null, 11], 1)).toBe(11);
        expect(nearest_line([10, null, null], 2)).toBe(10);
        expect(nearest_line([null, null], 0)).toBeNull();
    });
});

describe('first_visible_index', () => {
    it('prefers the first fully visible row', () => {
        const rects = [
            { top: 20, bottom: 60 },
            { top: 60, bottom: 80 },
            { top: 80, bottom: 100 },
        ];
        expect(first_visible_index(rects, 50, 500)).toBe(1);
    });

    it('falls back to a partially visible row', () => {
        expect(first_visible_index([{ top: 0, bottom: 1000 }], 50, 500)).toBe(0);
        expect(first_visible_index([{ top: 600, bottom: 700 }], 50, 500)).toBeNull();
    });
});

describe('viewed undo', () => {
    it('records only paths whose value changes', () => {
        const { next, undo } = apply_viewed_change({ a: true }, ['a', 'b'], true);
        expect(next).toEqual({ a: true, b: true });
        expect(undo).toEqual({ previous: { b: false } });
        expect(apply_viewed_change({ a: true }, ['a'], true).undo).toBeNull();
    });

    it('reverts a change and groups paths for the server sync', () => {
        const start = { a: true, b: false, c: true };
        const { next, undo } = apply_viewed_change(start, ['a', 'b', 'c'], false);
        expect(next).toEqual({ a: false, b: false, c: false });
        const reverted = revert_viewed_change(next, undo!);
        expect(reverted.next).toEqual(start);
        expect(reverted.now_viewed.sort()).toEqual(['a', 'c']);
        expect(reverted.now_unviewed).toEqual([]);
    });
});

describe('adjacent_path', () => {
    const order = ['a.rs', 'src/b.rs', 'src/c.rs'];

    it('steps forward and back through the order', () => {
        expect(adjacent_path(order, 'src/b.rs', 1)).toBe('src/c.rs');
        expect(adjacent_path(order, 'src/b.rs', -1)).toBe('a.rs');
    });

    it('returns null past either end', () => {
        expect(adjacent_path(order, 'src/c.rs', 1)).toBeNull();
        expect(adjacent_path(order, 'a.rs', -1)).toBeNull();
        expect(adjacent_path([], 'a.rs', 1)).toBeNull();
    });

    it('starts at the first / last file when the current one is not listed', () => {
        expect(adjacent_path(order, null, 1)).toBe('a.rs');
        expect(adjacent_path(order, '__overview__', -1)).toBe('src/c.rs');
        expect(adjacent_path(order, 'filtered-out.rs', 1)).toBe('a.rs');
    });
});

describe('change_block_starts', () => {
    it('marks the first row of each run of changed rows', () => {
        expect(change_block_starts([false, true, true, false, true, false])).toEqual([1, 4]);
        expect(change_block_starts([true, false, false])).toEqual([0]);
        expect(change_block_starts([false, false])).toEqual([]);
    });
});

describe('review_key_action', () => {
    const press = (key: string, mods: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}) =>
        review_key_action({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods });

    it('steps files with j/k and change blocks with Shift+J/K', () => {
        expect(press('j')).toBe('next_file');
        expect(press('k')).toBe('prev_file');
        expect(press('J', { shiftKey: true })).toBe('next_block');
        expect(press('K', { shiftKey: true })).toBe('prev_block');
    });

    it('marks viewed when Shift is still held from Shift+J/K', () => {
        expect(press('v')).toBe('mark_viewed');
        expect(press('V', { shiftKey: true })).toBe('mark_viewed');
    });

    it('moves through the stack with [ and ]', () => {
        expect(press('[')).toBe('stack_parent');
        expect(press(']')).toBe('stack_child');
    });

    it('leaves modifier chords to other shortcuts', () => {
        expect(press('v', { metaKey: true })).toBeNull();
        expect(press('j', { ctrlKey: true })).toBeNull();
        expect(press('[', { altKey: true })).toBeNull();
        expect(press('x')).toBeNull();
    });
});

describe('adjacent_stack_pull', () => {
    const stack = [11, 12, 13];

    it('steps toward the base and away from it', () => {
        expect(adjacent_stack_pull(stack, 12, -1)).toBe(11);
        expect(adjacent_stack_pull(stack, 12, 1)).toBe(13);
    });

    it('stops at either end and outside the stack', () => {
        expect(adjacent_stack_pull(stack, 11, -1)).toBeNull();
        expect(adjacent_stack_pull(stack, 13, 1)).toBeNull();
        expect(adjacent_stack_pull(stack, 99, 1)).toBeNull();
    });
});

describe('most_visible_index', () => {
    it('picks the rect covering the most of the viewport', () => {
        const rects = [
            { top: -500, bottom: 100 },
            { top: 100, bottom: 700 },
            { top: 700, bottom: 1200 },
        ];
        expect(most_visible_index(rects, 0, 800)).toBe(1);
    });

    it('prefers the earlier rect on a tie and returns null when nothing overlaps', () => {
        expect(
            most_visible_index(
                [
                    { top: 0, bottom: 400 },
                    { top: 400, bottom: 800 },
                ],
                0,
                800,
            ),
        ).toBe(0);
        expect(most_visible_index([{ top: 900, bottom: 1000 }], 0, 800)).toBeNull();
        expect(most_visible_index([], 0, 800)).toBeNull();
    });
});

describe('index_after_viewed', () => {
    it('continues in the direction the reviewer was moving', () => {
        expect(index_after_viewed(2, 5, 1)).toBe(3);
        expect(index_after_viewed(2, 5, -1)).toBe(1);
    });

    it('stops at either end when moving', () => {
        expect(index_after_viewed(4, 5, 1)).toBeNull();
        expect(index_after_viewed(0, 5, -1)).toBeNull();
    });

    it('without a direction, steps inward from the ends and down from the middle', () => {
        expect(index_after_viewed(0, 5, null)).toBe(1);
        expect(index_after_viewed(4, 5, null)).toBe(3);
        expect(index_after_viewed(2, 5, null)).toBe(3);
    });

    it('has nowhere to go with a single file', () => {
        expect(index_after_viewed(0, 1, null)).toBeNull();
    });
});
