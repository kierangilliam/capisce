const TAB_WIDTH = 4;
/** Deeper indents stop pushing continuation lines right, so a phone keeps room for the code itself. */
const MAX_HANG = 20;

/**
 * How far (in characters) the continuation lines of a wrapped code line are indented: a little past
 * the line's own indentation, so a wrapped line never reads as a new, less-indented statement.
 */
export function hanging_indent(text: string): number {
    const leading = /^[ \t]*/.exec(text)![0];
    const tabs = leading.split('\t').length - 1;
    const width = tabs * TAB_WIDTH + (leading.length - tabs);
    // Tab stops count from the hung edge, so a tab-indented line has to hang by whole tabs.
    return Math.min(width + (tabs > 0 ? TAB_WIDTH : 2), MAX_HANG);
}
