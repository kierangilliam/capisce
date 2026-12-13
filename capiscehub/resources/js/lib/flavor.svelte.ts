import { xsrf_headers } from './http';
import type { MenuEntry } from './menu';
import { FLAVOR_BLURBS, FLAVOR_LABELS, FLAVORS, parse_flavor } from './pseudocode';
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

/** The flavor setting as a menu row; it lives with the account, since it applies to every file everywhere. */
export function flavor_menu_entry(
    signed_in: boolean,
    choose: (next: PseudocodeFlavor) => void = (next) => void flavor.choose(next),
): MenuEntry {
    return {
        label: 'Pseudocode flavor',
        icon: 'type',
        value: flavor.saving ? `${FLAVOR_LABELS[flavor.current]}…` : FLAVOR_LABELS[flavor.current],
        choices_caption: signed_in
            ? 'Used for every file, saved to your account'
            : 'Used for every file, saved in this browser',
        choices: FLAVORS.map((choice) => ({
            label: FLAVOR_LABELS[choice],
            sub: FLAVOR_BLURBS[choice],
            selected: flavor.current === choice,
            run: () => choose(choice),
        })),
    };
}

/** Command palette entries for the flavor setting. */
export function flavor_commands() {
    return FLAVORS.map((choice) => ({
        id: `flavor-${choice}`,
        label: `Pseudocode flavor: ${FLAVOR_LABELS[choice]}`,
        hint: flavor.current === choice ? '✓' : undefined,
        group: 'Settings',
        run: () => void flavor.choose(choice),
    }));
}
