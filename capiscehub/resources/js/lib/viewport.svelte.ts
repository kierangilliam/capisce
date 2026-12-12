import { COMPACT_QUERY } from './focus_ui';

/** Phone-width layout: one row of chrome on top, a floating dock at the bottom. Shared so every component agrees. */
class Viewport {
    compact = $state(false);

    constructor() {
        if (typeof window === 'undefined') return;
        const query = window.matchMedia(COMPACT_QUERY);
        this.compact = query.matches;
        query.addEventListener('change', (event) => (this.compact = event.matches));
    }
}

export const viewport = new Viewport();
