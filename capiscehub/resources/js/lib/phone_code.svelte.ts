import type { MenuEntry } from './menu';
import { viewport } from './viewport.svelte';

const NUMBERS_KEY = 'capisce:phone:line-numbers';
const WRAP_KEY = 'capisce:phone:wrap-lines';

function read(key: string): boolean {
    try {
        return localStorage.getItem(key) === 'true';
    } catch {
        return false;
    }
}

function write(key: string, value: boolean): void {
    try {
        localStorage.setItem(key, String(value));
    } catch {
        // Storage can be blocked; the choice then lasts until the page closes.
    }
}

/**
 * How code is laid out on a phone, where width is scarce: no line numbers, and long lines run off the
 * side (swipe to read on) instead of wrapping. Both are the reader's choice, kept on this device.
 * Wider screens always show numbers and wrap.
 */
class PhoneCode {
    #numbers = $state(read(NUMBERS_KEY));
    #wrap = $state(read(WRAP_KEY));

    numbers = $derived(!viewport.compact || this.#numbers);
    wrap = $derived(!viewport.compact || this.#wrap);

    toggle_numbers(): void {
        this.#numbers = !this.#numbers;
        write(NUMBERS_KEY, this.#numbers);
    }

    toggle_wrap(): void {
        this.#wrap = !this.#wrap;
        write(WRAP_KEY, this.#wrap);
    }
}

export const phone_code = new PhoneCode();

export function phone_code_entries(): MenuEntry[] {
    if (!viewport.compact) return [];
    return [
        {
            label: 'Line numbers',
            icon: 'list',
            value: phone_code.numbers ? 'On' : 'Off',
            run: () => phone_code.toggle_numbers(),
        },
        {
            label: 'Wrap long lines',
            icon: 'type',
            value: phone_code.wrap ? 'On' : 'Off',
            run: () => phone_code.toggle_wrap(),
        },
    ];
}
