import type { Action } from 'svelte/action';

/**
 * A commentable cell is any element carrying `data-comment-cell`, plus:
 * - `data-comment-key`: unique id of the cell within the view
 * - `data-comment-line`: line number a comment on this cell targets
 * - `data-comment-side` (optional): `LEFT` | `RIGHT` for diff views
 * - `data-comment-column` (optional): groups cells that sit in the same visual column
 */
export const COMMENT_CELL_SELECTOR = '[data-comment-cell]';

export type CommentChipTarget = {
    key: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
    /** Offset (px) from the target cell's top edge to the chip's bottom edge. */
    top: number;
    /** Offset (px) from the target cell's left edge to the chip's left edge. */
    left: number;
    /** Draw the chip below the line instead (no room above, e.g. the first line). */
    below: boolean;
};

export type SelectedCell = { column: string; text: string };

/**
 * Given the commentable cells a selection passes through (in document order) and the
 * text selected inside each, returns the cells that should anchor the chip: `last` is the
 * final cell with selected text (the comment target) and `first` the earliest one (where
 * the chip is drawn above). Both stay in one visual column: `column` (where the drag
 * started) when it has selected text, else the column of the first selected cell. In a
 * split diff the DOM range interleaves left and right cells row by row, so a drag down the
 * right column also "selects" every left cell in between; picking the last selected cell
 * regardless of column put the comment on the wrong side. Whitespace-only fragments, such
 * as a selection that ends at the very start of the next line, are ignored.
 */
export function pick_comment_span(cells: SelectedCell[], column?: string): { first: number; last: number } | null {
    const has_text = (cell: SelectedCell) => cell.text.trim() !== '';
    const target_column =
        column !== undefined && cells.some((cell) => cell.column === column && has_text(cell))
            ? column
            : cells.find(has_text)?.column;
    if (target_column === undefined) return null;
    const in_column = (cell: SelectedCell) => cell.column === target_column && has_text(cell);
    const first = cells.findIndex(in_column);
    const last = cells.findLastIndex(in_column);
    return { first, last };
}

/** Keeps the chip inside its cell horizontally. */
export function clamp_chip_left(pointer_offset: number, cell_width: number, chip_width = 96): number {
    return Math.max(0, Math.min(pointer_offset - 12, cell_width - chip_width));
}

function cell_for_point(node: Node, offset: number): HTMLElement | null {
    if (node instanceof Element) {
        const child = node.childNodes[offset] ?? node.childNodes[offset - 1] ?? node;
        const el = child instanceof Element ? child : child.parentElement;
        return el?.closest<HTMLElement>(COMMENT_CELL_SELECTOR) ?? null;
    }
    return node.parentElement?.closest<HTMLElement>(COMMENT_CELL_SELECTOR) ?? null;
}

function selected_text_in(cell: HTMLElement, range: Range): string {
    const cell_range = document.createRange();
    cell_range.selectNodeContents(cell);
    if (range.compareBoundaryPoints(Range.START_TO_START, cell_range) > 0) {
        cell_range.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, cell_range) < 0) {
        cell_range.setEnd(range.endContainer, range.endOffset);
    }
    return cell_range.toString();
}

const CHIP_HEIGHT = 28;

function target_for(root: HTMLElement, cell: HTMLElement, top: number, pointer_x: number): CommentChipTarget | null {
    const line = Number(cell.dataset.commentLine);
    const key = cell.dataset.commentKey;
    if (!key || !Number.isFinite(line)) return null;
    const rect = cell.getBoundingClientRect();
    const below = rect.top + top - CHIP_HEIGHT < root.getBoundingClientRect().top;
    return {
        key,
        line,
        side: cell.dataset.commentSide === 'LEFT' ? 'LEFT' : 'RIGHT',
        top: below ? rect.height : top,
        left: clamp_chip_left(pointer_x - rect.left, rect.width),
        below,
    };
}

function target_from_selection(
    root: HTMLElement,
    selection: Selection,
    pointer_x: number,
    column: string | undefined,
): CommentChipTarget | null {
    const range = selection.getRangeAt(0);
    const start_cell = cell_for_point(range.startContainer, range.startOffset);
    const end_cell = cell_for_point(range.endContainer, range.endOffset);
    if (!start_cell && !end_cell) return null;

    const all = Array.from(root.querySelectorAll<HTMLElement>(COMMENT_CELL_SELECTOR));
    const from = start_cell ? all.indexOf(start_cell) : 0;
    const to = end_cell ? all.indexOf(end_cell) : all.length - 1;
    if (from === -1 || to === -1) return null;

    const candidates = all.slice(from, to + 1);
    const span = pick_comment_span(
        candidates.map((cell) => ({
            column: cell.dataset.commentColumn ?? '',
            text: selected_text_in(cell, range),
        })),
        column,
    );
    if (!span) return null;
    const first = candidates[span.first]!;
    const last = candidates[span.last]!;
    const top = first.getBoundingClientRect().top - last.getBoundingClientRect().top;
    return target_for(root, last, top, pointer_x);
}

const INTERACTIVE = 'a, button, input, textarea, select, label, [role="button"]';

/**
 * Shows a "Comment" chip when the user clicks a commentable line or selects text across
 * one or more of them. Calls `on_change(null)` when the chip should go away: Escape, a
 * press anywhere outside the chip, or the selection collapsing.
 */
export const comment_chip: Action<
    HTMLElement,
    { enabled: boolean; on_change: (target: CommentChipTarget | null) => void }
> = (node, initial) => {
    let params = initial;
    let source: 'click' | 'selection' | null = null;
    let down: { x: number; y: number; column: string | undefined } | null = null;

    function set(target: CommentChipTarget | null, from: typeof source) {
        source = target ? from : null;
        params.on_change(target);
    }

    function on_mousedown(event: MouseEvent) {
        if ((event.target as Element | null)?.closest?.('.comment-chip')) return;
        const column = (event.target as Element | null)?.closest?.<HTMLElement>(COMMENT_CELL_SELECTOR)?.dataset
            .commentColumn;
        down = { x: event.clientX, y: event.clientY, column };
        // Lets the diff stylesheet keep the native selection highlight inside the column the drag started in.
        if (node.contains(event.target as Node)) {
            if (column) node.dataset.selectColumn = column;
            else delete node.dataset.selectColumn;
        }
        if (source) set(null, null);
    }

    function on_mouseup(event: MouseEvent) {
        const started = down;
        down = null;
        if (!params.enabled || event.button !== 0 || !started) return;
        const selection = document.getSelection();

        if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
            if (!node.contains(selection.anchorNode) || !node.contains(selection.focusNode)) return;
            set(target_from_selection(node, selection, event.clientX, started.column), 'selection');
            return;
        }

        const moved = Math.abs(event.clientX - started.x) + Math.abs(event.clientY - started.y);
        const target = event.target as Element | null;
        if (moved > 4 || !target || !node.contains(target) || target.closest(INTERACTIVE)) return;
        const cell = target.closest<HTMLElement>(COMMENT_CELL_SELECTOR);
        if (!cell) return;
        set(target_for(node, cell, 0, event.clientX), 'click');
    }

    function on_keydown(event: KeyboardEvent) {
        if (event.key === 'Escape' && source) set(null, null);
    }

    function on_selectionchange() {
        if (source === 'selection' && document.getSelection()?.isCollapsed !== false) set(null, null);
    }

    document.addEventListener('mousedown', on_mousedown, true);
    document.addEventListener('mouseup', on_mouseup);
    document.addEventListener('keydown', on_keydown);
    document.addEventListener('selectionchange', on_selectionchange);

    return {
        update(next) {
            params = next;
            if (!next.enabled && source) set(null, null);
        },
        destroy() {
            document.removeEventListener('mousedown', on_mousedown, true);
            document.removeEventListener('mouseup', on_mouseup);
            document.removeEventListener('keydown', on_keydown);
            document.removeEventListener('selectionchange', on_selectionchange);
        },
    };
};

/** Focuses the element as soon as it is mounted — used for comment composers. */
export const autofocus: Action<HTMLElement> = (node) => {
    node.focus();
};
