// Pure helpers behind the PR review keyboard flow (j/k file navigation, Shift+J/K change-block
// navigation, viewed-state undo, and mapping the diff position onto the IDE view).

const BLOCK_TOLERANCE = 8;

/**
 * Picks the next/previous change block to land on.
 *
 * `tops` are block tops relative to the scroll container's top edge, `landing` is the
 * offset a jump scrolls a block to. When a block is already focused and still on
 * screen we step by index, which stays correct while a smooth scroll is in flight.
 */
export function next_block_index(input: {
    tops: number[];
    landing: number;
    direction: 1 | -1;
    viewport_height: number;
    focused_index?: number;
}): number | null {
    const { tops, landing, direction, viewport_height, focused_index } = input;
    if (tops.length === 0) return null;

    if (focused_index !== undefined && focused_index >= 0 && focused_index < tops.length) {
        const focused_top = tops[focused_index]!;
        if (focused_top >= 0 && focused_top <= viewport_height) {
            const next = focused_index + direction;
            return next >= 0 && next < tops.length ? next : null;
        }
    }

    if (direction === 1) {
        const index = tops.findIndex((top) => top > landing + BLOCK_TOLERANCE);
        return index >= 0 ? index : null;
    }
    for (let index = tops.length - 1; index >= 0; index--) {
        if (tops[index]! < landing - BLOCK_TOLERANCE) return index;
    }
    return null;
}

/** Nearest real line number to `index`, preferring rows below (deleted rows carry no new-file line). */
export function nearest_line(lines: (number | null)[], index: number): number | null {
    for (let i = index; i < lines.length; i++) {
        const line = lines[i];
        if (line !== null && line !== undefined) return line;
    }
    for (let i = Math.min(index, lines.length) - 1; i >= 0; i--) {
        const line = lines[i];
        if (line !== null && line !== undefined) return line;
    }
    return null;
}

/** Index of the first rect fully inside [view_top, view_bottom], else the first one that overlaps it. */
export function first_visible_index(
    rects: { top: number; bottom: number }[],
    view_top: number,
    view_bottom: number,
): number | null {
    let partial: number | null = null;
    for (let i = 0; i < rects.length; i++) {
        const rect = rects[i]!;
        if (rect.top >= view_top && rect.bottom <= view_bottom) return i;
        if (partial === null && rect.bottom > view_top && rect.top < view_bottom) partial = i;
    }
    return partial;
}

export type ViewedUndoEntry = { previous: Record<string, boolean> };

/** Applies a viewed change and returns the entry that reverts it (null when nothing changed). */
export function apply_viewed_change(
    viewed: Record<string, boolean>,
    paths: string[],
    value: boolean,
): { next: Record<string, boolean>; undo: ViewedUndoEntry | null } {
    const next = { ...viewed };
    const previous: Record<string, boolean> = {};
    for (const path of paths) {
        const before = Boolean(viewed[path]);
        if (before === value) continue;
        previous[path] = before;
        next[path] = value;
    }
    return { next, undo: Object.keys(previous).length > 0 ? { previous } : null };
}

/** Reverts an undo entry, grouping the touched paths by the value they return to (for the server sync). */
export function revert_viewed_change(
    viewed: Record<string, boolean>,
    entry: ViewedUndoEntry,
): { next: Record<string, boolean>; now_viewed: string[]; now_unviewed: string[] } {
    const next = { ...viewed };
    const now_viewed: string[] = [];
    const now_unviewed: string[] = [];
    for (const [path, value] of Object.entries(entry.previous)) {
        next[path] = value;
        (value ? now_viewed : now_unviewed).push(path);
    }
    return { next, now_viewed, now_unviewed };
}

/**
 * The path `direction` steps away from `current` in `order`, or null past either end.
 * When `current` is not in `order` (the Overview tab, or a file hidden by the filter) we
 * start from the first file going forward and the last file going back.
 */
export function adjacent_path(order: string[], current: string | null | undefined, direction: 1 | -1): string | null {
    if (order.length === 0) return null;
    const index = current ? order.indexOf(current) : -1;
    if (index < 0) return (direction === 1 ? order[0] : order.at(-1)) ?? null;
    return order[index + direction] ?? null;
}

export type ReviewKeyAction =
    | 'next_file'
    | 'prev_file'
    | 'next_block'
    | 'prev_block'
    | 'mark_viewed'
    | 'stack_parent'
    | 'stack_child';

type KeyLike = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>;

/**
 * The review shortcut a plain keypress maps to. Shift+J/K step through change blocks, and
 * `v` marks viewed with or without Shift: right after Shift+J the Shift key is usually still
 * held, which turns `v` into `V`.
 */
export function review_key_action(event: KeyLike): ReviewKeyAction | null {
    if (event.metaKey || event.ctrlKey || event.altKey) return null;
    switch (event.key.toLowerCase()) {
        case 'j':
            return event.shiftKey ? 'next_block' : 'next_file';
        case 'k':
            return event.shiftKey ? 'prev_block' : 'prev_file';
        case 'v':
            return 'mark_viewed';
        case '[':
            return 'stack_parent';
        case ']':
            return 'stack_child';
        default:
            return null;
    }
}

/** The pull request one step toward the base (`-1`) or away from it (`1`) in a bottom-first stack. */
export function adjacent_stack_pull(numbers: number[], current: number, direction: 1 | -1): number | null {
    const index = numbers.indexOf(current);
    if (index < 0) return null;
    return numbers[index + direction] ?? null;
}

/** Indexes of rows that start a run of changed rows (the targets of Shift+J/K in the IDE view). */
export function change_block_starts(changed: boolean[]): number[] {
    const starts: number[] = [];
    changed.forEach((is_changed, index) => {
        if (is_changed && !changed[index - 1]) starts.push(index);
    });
    return starts;
}

/** Index of the rect covering the most of [view_top, view_bottom] (ties go to the earlier one), or null when none overlaps. */
export function most_visible_index(
    rects: { top: number; bottom: number }[],
    view_top: number,
    view_bottom: number,
): number | null {
    let best: number | null = null;
    let best_visible = 0;
    rects.forEach((rect, index) => {
        const visible = Math.min(rect.bottom, view_bottom) - Math.max(rect.top, view_top);
        if (visible > best_visible) {
            best = index;
            best_visible = visible;
        }
    });
    return best;
}

/**
 * Where focus goes after `v` marks the file at `index` viewed: onward in the direction the reviewer
 * was moving. With no direction yet, the first file steps down, the last steps up, and anything else
 * steps down. Null when there is nowhere to go.
 */
export function index_after_viewed(index: number, length: number, direction: 1 | -1 | null): number | null {
    if (length < 2 || index < 0 || index >= length) return null;
    const step = direction ?? (index === length - 1 ? -1 : 1);
    const next = index + step;
    return next >= 0 && next < length ? next : null;
}
