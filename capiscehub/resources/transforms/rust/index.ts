import { flavor_named } from '../flavor';
import type { Preset } from '../runtime';
import { DEFAULT_RUST_OPTIONS, render_rust, type RustHandlers, type RustOptions } from './render_rust';

export const rust_preset: Preset = {
    name: 'rust',
    language: 'rust',
    defaults: DEFAULT_RUST_OPTIONS,
    transform(tree, _source, ctx) {
        const options = ctx.options as RustOptions;
        return render_rust(tree.rootNode, {
            options: {
                width: Number(options.width) > 0 ? Number(options.width) : DEFAULT_RUST_OPTIONS.width,
                drop_methods: Array.isArray(options.drop_methods) ? options.drop_methods.map(String) : [],
                parameter_types: options.parameter_types !== false,
                flavor: flavor_named(options.flavor).name,
            },
            handlers: ctx.handlers as RustHandlers,
            parse: (source) => ctx.parse('rust', source).rootNode,
        });
    },
    snippet_wrappers: [
        ['fn __snippet() {\n', '\n}'],
        ['impl __Snippet {\n', '\n}'],
    ],
};
