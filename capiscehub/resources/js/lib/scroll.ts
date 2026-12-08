const PIN_MS = 4000;
const USER_SCROLL_EVENTS = ['wheel', 'touchmove', 'keydown', 'mousedown'] as const;

let release_pin: (() => void) | undefined;
let pinned_container: HTMLElement | undefined;

export function cancel_scroll_pin(): void {
    release_pin?.();
}

/** Whether a jump is still holding `container` in place, so its scroll events aren't the user's. */
export function is_scroll_pinned(container: HTMLElement): boolean {
    return release_pin !== undefined && pinned_container === container;
}

export function pin_container_scroll(
    container: HTMLElement,
    jump: () => void,
    observe_target?: HTMLElement | null,
): void {
    release_pin?.();
    pinned_container = container;
    jump();

    const resizes = new ResizeObserver(jump);
    resizes.observe(observe_target ?? container);
    const timer = window.setTimeout(unpin, PIN_MS);
    const pinned_at = performance.now();

    function unpin_on_user_scroll(event: Event) {
        if (event.timeStamp > pinned_at) unpin();
    }

    function unpin() {
        resizes.disconnect();
        window.clearTimeout(timer);
        for (const event of USER_SCROLL_EVENTS) {
            window.removeEventListener(event, unpin_on_user_scroll);
        }
        if (release_pin === unpin) {
            release_pin = undefined;
            pinned_container = undefined;
        }
    }

    for (const event of USER_SCROLL_EVENTS) {
        window.addEventListener(event, unpin_on_user_scroll, { passive: true });
    }
    release_pin = unpin;
}

export function pin_file_offset(
    container: HTMLElement,
    path: string,
    offset: number,
    inner_content?: HTMLElement | null,
): boolean {
    const target = document.getElementById(`diff-${path}`);
    if (!target) return false;
    pin_container_scroll(
        container,
        () => {
            const el = document.getElementById(`diff-${path}`);
            if (!el) return;
            const container_rect = container.getBoundingClientRect();
            const el_rect = el.getBoundingClientRect();
            const next_top = container.scrollTop + (el_rect.top - container_rect.top) + offset;
            container.scrollTop = Math.max(0, next_top);
        },
        inner_content,
    );
    return true;
}

export function relative_time(iso: string): string {
    const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (Number.isNaN(seconds)) return iso;
    if (seconds < 60) return 'just now';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24);
    if (days < 30) return `${days}d ago`;
    const months = Math.round(days / 30);
    if (months < 12) return `${months}mo ago`;
    return `${Math.round(months / 12)}y ago`;
}
