import { describe, expect, it } from 'vite-plus/test';
import { format_shortcut, is_hint_modifier_key } from './shortcuts';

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
