import { describe, expect, it } from 'vite-plus/test';
import {
    format_shortcut,
    is_hint_modifier_key,
    is_text_entry,
    match_browser_safe_digit,
    matches_browser_safe_letter,
} from './shortcuts';

describe('format_shortcut', () => {
    it('uses symbols on macOS', () => {
        expect(format_shortcut('mod+o', true)).toBe('⌘O');
        expect(format_shortcut('alt+w', true)).toBe('⌥W');
        expect(format_shortcut('alt+m', true)).toBe('⌥M');
        expect(format_shortcut('alt+1', true)).toBe('⌥1');
        expect(format_shortcut('mod+.', true)).toBe('⌘.');
        expect(format_shortcut('enter', true)).toBe('↵');
    });

    it('uses names elsewhere', () => {
        expect(format_shortcut('mod+o', false)).toBe('Ctrl+O');
        expect(format_shortcut('alt+w', false)).toBe('Alt+W');
        expect(format_shortcut('alt+m', false)).toBe('Alt+M');
        expect(format_shortcut('alt+1', false)).toBe('Alt+1');
        expect(format_shortcut('2', false)).toBe('2');
        expect(format_shortcut('mod+enter', false)).toBe('Ctrl+Enter');
        expect(format_shortcut('mod+shift+p', false)).toBe('Ctrl+Shift+P');
    });
});

describe('is_hint_modifier_key', () => {
    it('is Meta or Alt on macOS and Control, Meta, or Alt elsewhere', () => {
        expect(is_hint_modifier_key('Meta', true)).toBe(true);
        expect(is_hint_modifier_key('Alt', true)).toBe(true);
        expect(is_hint_modifier_key('Control', true)).toBe(false);
        expect(is_hint_modifier_key('Control', false)).toBe(true);
        expect(is_hint_modifier_key('Alt', false)).toBe(true);
        expect(is_hint_modifier_key('Shift', false)).toBe(false);
    });
});

const key_event = (overrides: Partial<{ key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
});

describe('matches_browser_safe_letter', () => {
    it('matches Mod+<letter> and Alt+<physical key>', () => {
        expect(matches_browser_safe_letter(key_event({ key: 'm', code: 'KeyM', metaKey: true }), 'm', false)).toBe(true);
        expect(matches_browser_safe_letter(key_event({ key: 'm', code: 'KeyM', ctrlKey: true }), 'm', false)).toBe(true);
        // Option+M on macOS produces `µ` as `key` while keeping `KeyM` as `code`.
        expect(matches_browser_safe_letter(key_event({ key: 'µ', code: 'KeyM', altKey: true }), 'm', false)).toBe(true);
        expect(matches_browser_safe_letter(key_event({ key: '∑', code: 'KeyW', altKey: true }), 'w', false)).toBe(true);
    });

    it('does not hijack Alt+<letter> while typing or with extra modifiers', () => {
        expect(matches_browser_safe_letter(key_event({ key: 'µ', code: 'KeyM', altKey: true }), 'm', true)).toBe(false);
        expect(matches_browser_safe_letter(key_event({ key: 'm', code: 'KeyM', metaKey: true, altKey: true }), 'm', false)).toBe(false);
        expect(matches_browser_safe_letter(key_event({ key: 'M', code: 'KeyM', altKey: true, shiftKey: true }), 'm', false)).toBe(false);
        expect(matches_browser_safe_letter(key_event({ key: 'm', code: 'KeyM' }), 'm', false)).toBe(false);
    });
});

describe('match_browser_safe_digit', () => {
    it('matches Mod+1..9 and Alt+1..9 by physical digit key', () => {
        expect(match_browser_safe_digit(key_event({ key: '1', code: 'Digit1', metaKey: true }), false)).toBe(1);
        expect(match_browser_safe_digit(key_event({ key: '9', code: 'Digit9', ctrlKey: true }), false)).toBe(9);
        // Option+1..9 on macOS produces symbols like `¡` / `™` as `key` while keeping `Digit1`..`Digit9`.
        expect(match_browser_safe_digit(key_event({ key: '¡', code: 'Digit1', altKey: true }), false)).toBe(1);
        expect(match_browser_safe_digit(key_event({ key: '™', code: 'Digit2', altKey: true }), false)).toBe(2);
    });

    it('ignores bare digits, typing with Alt, and invalid digits or modifiers', () => {
        expect(match_browser_safe_digit(key_event({ key: '1', code: 'Digit1' }), false)).toBeNull();
        expect(match_browser_safe_digit(key_event({ key: '¡', code: 'Digit1', altKey: true }), true)).toBeNull();
        expect(match_browser_safe_digit(key_event({ key: '0', code: 'Digit0', altKey: true }), false)).toBeNull();
        expect(match_browser_safe_digit(key_event({ key: '1', code: 'Digit1', metaKey: true, altKey: true }), false)).toBeNull();
        expect(match_browser_safe_digit(key_event({ key: '!', code: 'Digit1', altKey: true, shiftKey: true }), false)).toBeNull();
    });
});

describe('is_text_entry', () => {
    it('treats text fields as typing targets', () => {
        expect(is_text_entry('INPUT', null, false)).toBe(true);
        expect(is_text_entry('INPUT', 'search', false)).toBe(true);
        expect(is_text_entry('TEXTAREA', null, false)).toBe(true);
        expect(is_text_entry('SELECT', null, false)).toBe(true);
        expect(is_text_entry('DIV', null, true)).toBe(true);
    });

    it('lets shortcuts through when a checkbox or button keeps focus', () => {
        expect(is_text_entry('INPUT', 'checkbox', false)).toBe(false);
        expect(is_text_entry('INPUT', 'Radio', false)).toBe(false);
        expect(is_text_entry('BUTTON', null, false)).toBe(false);
        expect(is_text_entry('DIV', null, false)).toBe(false);
    });
});
