// Shortcut combos are written as `mod+o`, `alt+w`, `shift+j`, `1`, `mod+.`, `safe+1`.
// `mod` is Cmd on macOS and Ctrl elsewhere. `safe` is whichever of `mod` or `alt` reaches the
// page in the current browser for that key (see `browser_safe_modifier`).

export type BrowserEnv = { safari: boolean; standalone: boolean };

export function detect_browser_env(): BrowserEnv {
    if (typeof navigator === 'undefined') return { safari: false, standalone: false };
    const ua = navigator.userAgent;
    const safari = /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg\/|OPR\/|Firefox/.test(ua);
    const standalone =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        (window.matchMedia('(display-mode: standalone)').matches ||
            window.matchMedia('(display-mode: window-controls-overlay)').matches);
    return { safari, standalone };
}

/**
 * The modifier to show for a browser-safe shortcut. Every browser keeps Cmd/Ctrl+W in a normal
 * tab; Safari also keeps Cmd+M and Cmd+1..9. Installed-app windows pass them through, except
 * Safari's, which we don't rely on. Both modifiers are always accepted; this only picks the label.
 */
export function browser_safe_modifier(key: string, env: BrowserEnv): 'mod' | 'alt' {
    if (key.toLowerCase() === 'w') return env.standalone ? 'mod' : 'alt';
    return env.safari ? 'alt' : 'mod';
}

/** Replaces a `safe` part in a combo with `mod` or `alt` for this browser. */
export function resolve_combo(combo: string, env: BrowserEnv): string {
    const parts = combo.split('+');
    if (!parts.includes('safe')) return combo;
    const key = parts[parts.length - 1] ?? '';
    const modifier = browser_safe_modifier(key, env);
    return parts.map((part) => (part === 'safe' ? modifier : part)).join('+');
}

export function detect_mac(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

const MAC_SYMBOLS: Record<string, string> = { mod: '⌘', alt: '⌥', shift: '⇧', ctrl: '⌃' };
const OTHER_NAMES: Record<string, string> = { mod: 'Ctrl', alt: 'Alt', shift: 'Shift', ctrl: 'Ctrl' };
const MAC_KEY_NAMES: Record<string, string> = { enter: '↵', escape: 'Esc' };
const OTHER_KEY_NAMES: Record<string, string> = { enter: 'Enter', escape: 'Esc' };

export function format_shortcut(combo: string, mac: boolean): string {
    const parts = combo.split('+').filter(Boolean);
    const key = parts.pop() ?? '';
    const key_label = (mac ? MAC_KEY_NAMES : OTHER_KEY_NAMES)[key] ?? key.toUpperCase();
    if (mac) return parts.map((part) => MAC_SYMBOLS[part] ?? part).join('') + key_label;
    return [...parts.map((part) => OTHER_NAMES[part] ?? part), key_label].join('+');
}

/** The key whose hold reveals shortcut hints: Meta or Alt on macOS, Control, Meta, or Alt elsewhere. */
export function is_hint_modifier_key(key: string, mac: boolean): boolean {
    return key === 'Meta' || key === 'Alt' || (!mac && key === 'Control');
}

type ShortcutKeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/**
 * Matches a browser- or OS-reserved letter shortcut (such as W or M) via either Mod+<letter>
 * (where the browser passes it through, e.g. installed-app windows) or Alt+<physical letter>
 * when not typing (matched by `code`, since Option+letter produces a character on macOS).
 */
export function matches_browser_safe_letter(event: ShortcutKeyEvent, letter: string, typing: boolean): boolean {
    if (event.shiftKey) return false;
    const mod = event.metaKey || event.ctrlKey;
    const lower = letter.toLowerCase();
    if (mod && !event.altKey) return event.key.toLowerCase() === lower;
    if (event.altKey && !mod && !typing) return event.code === `Key${lower.toUpperCase()}`;
    return false;
}

/**
 * Matches Mod+1..9 or Alt+1..9 (by physical Digit1..Digit9 key, since Option+1..9 produces
 * symbols on macOS). Returns the 1-based digit (1..9), or null if the event does not match.
 */
export function match_browser_safe_digit(event: ShortcutKeyEvent, typing: boolean): number | null {
    if (event.shiftKey) return null;
    const mod = event.metaKey || event.ctrlKey;
    if (!(mod && !event.altKey) && !(event.altKey && !mod && !typing)) return null;
    if (/^Digit[1-9]$/.test(event.code)) return Number(event.code.slice(5));
    if (mod && !event.altKey && event.key >= '1' && event.key <= '9' && event.key.length === 1) {
        return Number(event.key);
    }
    return null;
}

// Inputs that don't take typed text; focus left on these (e.g. after clicking a Viewed checkbox) must not swallow shortcuts.
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

export function is_text_entry(tag: string, input_type: string | null, editable: boolean): boolean {
    if (editable) return true;
    if (tag === 'INPUT') return !NON_TEXT_INPUTS.has((input_type || 'text').toLowerCase());
    return tag === 'TEXTAREA' || tag === 'SELECT';
}

export function is_typing_target(target: EventTarget | null): boolean {
    if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
    return is_text_entry(target.tagName, target.getAttribute('type'), target.isContentEditable);
}
