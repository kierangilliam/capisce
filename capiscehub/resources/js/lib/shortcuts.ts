// Shortcut combos are written as `mod+o`, `alt+w`, `shift+j`, `1`, `mod+.`.
// `mod` is Cmd on macOS and Ctrl elsewhere.

export function detect_mac(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

const MAC_SYMBOLS: Record<string, string> = { mod: '⌘', alt: '⌥', shift: '⇧', ctrl: '⌃' };
const OTHER_NAMES: Record<string, string> = { mod: 'Ctrl', alt: 'Alt', shift: 'Shift', ctrl: 'Ctrl' };
const KEY_NAMES: Record<string, string> = { enter: '↵', escape: 'Esc', '.': '.' };

export function format_shortcut(combo: string, mac: boolean): string {
    const parts = combo.split('+').filter(Boolean);
    const key = parts.pop() ?? '';
    const key_label = KEY_NAMES[key] ?? key.toUpperCase();
    if (mac) return parts.map((part) => MAC_SYMBOLS[part] ?? part).join('') + key_label;
    return [...parts.map((part) => OTHER_NAMES[part] ?? part), key_label].join('+');
}

/** The key whose hold reveals shortcut hints: Meta on macOS, Control elsewhere (Meta is accepted too). */
export function is_hint_modifier_key(key: string, mac: boolean): boolean {
    return key === 'Meta' || (!mac && key === 'Control');
}

export function is_typing_target(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}
