import { flavor_named } from '../flavor';
import type { Preset, TransformContext } from '../runtime';
import type { Tree } from '../tree';
import {
    DEFAULT_TYPESCRIPT_OPTIONS,
    render_typescript,
    type TypeScriptHandlers,
    type TypeScriptOptions,
    type TypeScriptSettings,
} from './render_typescript';
import { render_svelte } from './svelte';

const JS_GRAMMARS = new Set(['typescript', 'tsx', 'javascript']);

/** The grammar a path's extension asks for; JSX parses with the TSX grammar. */
function grammar_for(path: string): string {
    const extension = path.toLowerCase().split('.').at(-1) ?? '';
    if (extension === 'tsx' || extension === 'jsx') return 'tsx';
    if (extension === 'js' || extension === 'mjs' || extension === 'cjs') return 'javascript';
    return 'typescript';
}

export function typescript_settings(ctx: TransformContext): TypeScriptSettings {
    const options = ctx.options as Partial<TypeScriptOptions>;
    return {
        options: {
            width: Number(options.width) > 0 ? Number(options.width) : DEFAULT_TYPESCRIPT_OPTIONS.width,
            parameter_types: options.parameter_types !== false,
            flavor: flavor_named(options.flavor).name,
        },
        handlers: ctx.handlers as TypeScriptHandlers,
    };
}

export const typescript_preset: Preset = {
    name: 'typescript',
    language: 'typescript',
    defaults: DEFAULT_TYPESCRIPT_OPTIONS,
    transform(tree, source, ctx) {
        // The preset names one grammar, but .tsx/.jsx and .js files need their own; a script that
        // asks for another JavaScript-family grammar explicitly keeps the tree it got.
        const wanted = grammar_for(ctx.path);
        const parsed: Tree =
            tree && (ctx.language !== 'typescript' || wanted === 'typescript') && JS_GRAMMARS.has(ctx.language ?? '')
                ? tree
                : ctx.parse(wanted, source);
        return render_typescript(parsed.rootNode, typescript_settings(ctx));
    },
    snippet_wrappers: [
        ['function __snippet() {\n', '\n}'],
        ['class __Snippet {\n', '\n}'],
    ],
};

export const svelte_preset: Preset = {
    name: 'svelte',
    // No grammar: the runtime hands over no tree, and each <script> is parsed on its own.
    language: '',
    defaults: DEFAULT_TYPESCRIPT_OPTIONS,
    transform(_tree, source, ctx) {
        return render_svelte(source, typescript_settings(ctx), (code) => ctx.parse('typescript', code).rootNode);
    },
};
