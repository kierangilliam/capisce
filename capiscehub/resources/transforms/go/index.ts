import { flavor_named } from '../flavor';
import type { Preset } from '../runtime';
import { DEFAULT_GO_OPTIONS, type GoHandlers, type GoOptions, render_go } from './render_go';

export const go_preset: Preset = {
    name: 'go',
    language: 'go',
    defaults: DEFAULT_GO_OPTIONS,
    transform(tree, _source, ctx) {
        const options = ctx.options as GoOptions;
        return render_go(tree.rootNode, {
            options: {
                width: Number(options.width) > 0 ? Number(options.width) : DEFAULT_GO_OPTIONS.width,
                parameter_types: options.parameter_types !== false,
                flavor: flavor_named(options.flavor).name,
            },
            handlers: ctx.handlers as GoHandlers,
        });
    },
    // Go files need a package clause; statements need a function around them.
    snippet_wrappers: [
        ['package p\n', ''],
        ['package p\nfunc __snippet() {\n', '\n}'],
    ],
};
