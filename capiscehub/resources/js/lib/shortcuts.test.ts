import { describe, expect, it } from 'vite-plus/test';
import { format_shortcut, is_hint_modifier_key, is_text_entry } from './shortcuts';

describe('format_shortcut', () => {
    it('uses symbols on macOS', () => {
        expect(format_shortcut('mod+o', true)).toBe('⌘O');
        expect(format_shortcut('alt+w', true)).toBe('⌥W');
        expect(format_shortcut('mod+.', true)).toBe('⌘.');
        expect(format_shortcut('enter', true)).toBe('↵');
    });

    it('uses names elsewhere', () => {
        expect(format_shortcut('mod+o', false)).toBe('Ctrl+O');
        expect(format_shortcut('alt+w', false)).toBe('Alt+W');
        expect(format_shortcut('2', false)).toBe('2');
        expect(format_shortcut('mod+enter', false)).toBe('Ctrl+Enter');
        expect(format_shortcut('mod+shift+p', false)).toBe('Ctrl+Shift+P');
    });
});

describe('is_hint_modifier_key', () => {
    it('is Meta on macOS and Control or Meta elsewhere', () => {
        expect(is_hint_modifier_key('Meta', true)).toBe(true);
        expect(is_hint_modifier_key('Control', true)).toBe(false);
        expect(is_hint_modifier_key('Control', false)).toBe(true);
        expect(is_hint_modifier_key('Shift', false)).toBe(false);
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
