import { xsrf_headers } from './http';
import { FLAVOR_LABELS, parse_flavor } from './pseudocode';
import type { PseudocodeFlavor } from './types';

const STORAGE_KEY = 'capisce:flavor';

function read_saved(): PseudocodeFlavor | null {
    try {
        return parse_flavor(localStorage.getItem(STORAGE_KEY));
    } catch {
        return null;
    }
}

function save(flavor: PseudocodeFlavor): void {
    try {
        localStorage.setItem(STORAGE_KEY, flavor);
    } catch {
        // storage unavailable (private window, blocked site data)
    }
}

/** The pseudocode flavor every blob is fetched and shown in. One per page load, shared by every component. */
class Flavor {
    current = $state<PseudocodeFlavor>('python');
    saving = $state(false);
    error = $state<string | null>(null);
    #signed_in = false;
    #shared: PseudocodeFlavor | null | undefined = undefined;

    /** Called by each page with the shared `pseudocode_flavor` prop. */
    init(shared: PseudocodeFlavor | null | undefined, signed_in: boolean): void {
        const first = this.#shared === undefined;
        this.#signed_in = signed_in;
        const fallback = parse_flavor(shared) ?? 'python';
        // Pages after the first keep a choice made here, unless the server's flavor changed (e.g. onboarding).
        if (!first && this.#shared === fallback) return;
        this.#shared = fallback;
        this.current = signed_in ? fallback : (read_saved() ?? fallback);
    }

    async choose(next: PseudocodeFlavor): Promise<void> {
        this.error = null;
        if (next === this.current) return;
        const previous = this.current;
        this.current = next;
        if (!this.#signed_in) {
            save(next);
            return;
        }
        this.saving = true;
        try {
            const response = await fetch('/api/user/pseudocode-flavor', {
                method: 'PUT',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({ flavor: next }),
            });
            if (!response.ok) throw new Error(String(response.status));
            this.#shared = next;
        } catch {
            if (this.current === next) this.current = previous;
            this.error = `Couldn't save ${FLAVOR_LABELS[next]} as your pseudocode flavor. Try again.`;
        } finally {
            this.saving = false;
        }
    }
}

export const flavor = new Flavor();
