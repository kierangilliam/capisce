// Shortcut combos are written as `mod+o`, `alt+w`, `shift+j`, `1`, `mod+.`.
// `mod` is Cmd on macOS and Ctrl elsewhere.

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

/** The key whose hold reveals shortcut hints: Meta on macOS, Control elsewhere (Meta is accepted too). */
export function is_hint_modifier_key(key: string, mac: boolean): boolean {
    return key === 'Meta' || (!mac && key === 'Control');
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
