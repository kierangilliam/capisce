// Bundle entry for the server-side transform runtime. Regenerate the checked-in bundle with
// `npm run build:transforms` after changing anything under resources/transforms/.

import * as doc from './pretty_printer';
import { go_preset } from './go';
import { rust_preset } from './rust';
import { parse, presets, register_preset, run } from './runtime';
import { svelte_preset, typescript_preset } from './typescript';

register_preset(rust_preset);
register_preset(go_preset);
register_preset(typescript_preset);
register_preset(svelte_preset);

(globalThis as Record<string, unknown>).capisce = {
    presets,
    doc,
    parse,
    run,
    definePlugin(plugin: unknown) {
        (globalThis as Record<string, unknown>).plugin = plugin;
    },
};
