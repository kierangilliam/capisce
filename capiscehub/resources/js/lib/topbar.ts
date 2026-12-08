/**
 * Keeps `--topbar-height` equal to the top bar's rendered height. On narrow screens the bar wraps onto
 * extra rows, and the panes below size and position themselves from this variable.
 */
export function track_topbar_height(node: HTMLElement) {
    const root = document.documentElement;
    const update = () => root.style.setProperty('--topbar-height', `${node.offsetHeight}px`);
    const observer = new ResizeObserver(update);
    observer.observe(node);
    update();
    return {
        destroy() {
            observer.disconnect();
            root.style.removeProperty('--topbar-height');
        },
    };
}
