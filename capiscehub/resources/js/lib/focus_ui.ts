/** Moves a node to the end of <body>, so fixed menus escape transformed or blurred ancestors (the dock, the hiding top bar). */
export function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return {
        destroy() {
            node.remove();
        },
    };
}

/** Applies the Focus look (tokens on <html>) while a page that uses it is mounted; the landing page keeps its own. */
let focus_users = 0;
export function focus_ui(_node: HTMLElement) {
    focus_users += 1;
    document.documentElement.classList.add('focus-ui');
    return {
        destroy() {
            focus_users -= 1;
            // The next page mounts before this one unmounts; only drop the look when nothing uses it.
            queueMicrotask(() => {
                if (focus_users === 0) document.documentElement.classList.remove('focus-ui');
            });
        },
    };
}

export const COMPACT_QUERY = '(max-width: 720px)';
