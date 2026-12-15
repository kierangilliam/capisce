import { detect_browser_env, detect_mac, format_shortcut, is_hint_modifier_key, resolve_combo } from './shortcuts';

// Hints appear after the modifier is held briefly on its own, so quick chords like
// Cmd+P don't flash badges across the page.
const SHOW_DELAY_MS = 250;

const hint_state = $state({ visible: false });
const mac = detect_mac();
const browser_env = detect_browser_env();
let subscribers = 0;
let show_timer: ReturnType<typeof setTimeout> | undefined;

function hide() {
    if (show_timer) clearTimeout(show_timer);
    show_timer = undefined;
    hint_state.visible = false;
}

function on_keydown(event: KeyboardEvent) {
    if (is_hint_modifier_key(event.key, mac)) {
        if (event.repeat || show_timer || hint_state.visible) return;
        show_timer = setTimeout(() => {
            show_timer = undefined;
            hint_state.visible = true;
        }, SHOW_DELAY_MS);
        return;
    }
    hide();
}

function on_keyup(event: KeyboardEvent) {
    if (is_hint_modifier_key(event.key, mac) || !(event.metaKey || event.ctrlKey || event.altKey)) hide();
}

function on_visibility() {
    if (document.visibilityState !== 'visible') hide();
}

function install(): () => void {
    subscribers++;
    if (subscribers === 1) {
        window.addEventListener('keydown', on_keydown, true);
        window.addEventListener('keyup', on_keyup, true);
        window.addEventListener('blur', hide);
        document.addEventListener('visibilitychange', on_visibility);
    }
    return () => {
        subscribers--;
        if (subscribers > 0) return;
        hide();
        window.removeEventListener('keydown', on_keydown, true);
        window.removeEventListener('keyup', on_keyup, true);
        window.removeEventListener('blur', hide);
        document.removeEventListener('visibilitychange', on_visibility);
    };
}

/** Call from a component's script: starts tracking the hint modifier for the component's lifetime. */
export function use_shortcut_hints(): { readonly visible: boolean } {
    $effect(install);
    return {
        get visible() {
            return hint_state.visible;
        },
    };
}

/** Formats a combo for this platform; a `safe` modifier becomes Cmd/Ctrl or Alt for this browser. */
export function shortcut_label(combo: string): string {
    return format_shortcut(resolve_combo(combo, browser_env), mac);
}
