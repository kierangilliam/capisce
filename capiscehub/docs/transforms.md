# Transforms: pseudocode on the server

Capisce Hub shows source files as readable pseudocode (Rust becomes Python-like code without
lifetimes, borrows, clones and unwraps). The rendering runs on the server, and repositories
can tune it, partly override it, or replace it.

## How it runs

1. The blob endpoint (`GET /api/github/{owner}/{name}/blob?git_ref=&path=`) reads the file and
   finds its transform in the nearest `.capisce/hub/config.toml` or `.capisce/config.toml`
   (searched from the file's directory up to the repository root).
2. The file is parsed natively with tree-sitter (`src/services/transforms/syntax.rs`). The tree
   is flattened once into an `Int32Array` (11 ints per node, pre-order).
3. A fresh QuickJS sandbox (64 MB, 2 s, 1 MB source limit) evaluates the bundled runtime and
   presets (`src/services/transforms/runtime.bundle.js`), then the repository script if there
   is one, and calls the plugin. JavaScript sees a tree that works like web-tree-sitter's `Node`
   (`type`, `text`, `children`, `namedChildren`, `childForFieldName`, `parent`,
   `startPosition`, `startIndex`, `descendantsOfType`, `hasError`, ...), backed by that array.
4. The result is cached by content hash plus transform fingerprint (runtime bundle hash, preset or
   script source, options, path). The same file content is rendered once, whichever branch,
   commit or pull request asks for it.
5. The response carries `rendered` (`{ lines, items, uses }`). The browser uses it for display,
   line links, Cmd+I positioning, item folding and symbol popovers. Text-only scripts fill
   `transformed` instead. Failures fill `transform_error` and the raw file is still served.

A ~1,000-line Rust file renders in about 50 ms, including runtime startup.

## Configuring a repository

Files that match no rule use the built-in preset for their language, so `.rs` files get
pseudocode with no configuration.

```toml
# .capisce/config.toml
[transforms."*.rs"]
preset = "rust"
options = { parameter_types = false, drop_methods = ["to_vec"], width = 100 }

[transforms."generated/**"]
preset = "none"            # show these files as-is

[transforms."src/**/*.rs"]
script = "transforms/rust.js"   # resolved relative to the .capisce folder
options = { width = 100 }       # overrides the script's own options
```

### `rust` preset options

| Option | Default | Effect |
| --- | --- | --- |
| `width` | `80` | Line width before calls, lists and signatures wrap. |
| `parameter_types` | `true` | `false` shows `fn add(left, right)` instead of `fn add(left: int, right: int)`. |
| `drop_methods` | `[]` | Extra zero-argument methods to hide as noise, on top of `clone`, `unwrap`, `into`, `as_ref`, ... |

## Writing a script

A script is plain JavaScript. It declares a plugin with `capisce.definePlugin({...})` (or by
setting `globalThis.plugin`).

### Override parts of a preset

Extend a preset and replace how specific tree-sitter node types render. Handlers are keyed by
node type in two tables. `statements` covers items and statements (`function_item`, `impl_item`,
`let_declaration`, ...). `expressions` covers expressions (`call_expression`,
`macro_invocation`, ...). A handler gets `(node, api, fallback)`:

- Return a Doc (a string, or something built with `capisce.doc`) to replace the built-in output.
- Return `undefined` to keep the built-in output.
- Call `fallback()` to get the built-in Doc, so you can wrap or post-process it.

```js
capisce.definePlugin({
    extends: 'rust',
    options: { parameter_types: false },
    handlers: {
        expressions: {
            macro_invocation(node, api, fallback) {
                if (node.childForFieldName('macro').text !== 'tracing::info') return undefined;
                return capisce.doc.concat('log(', fallback(), ')');
            },
        },
        statements: {
            impl_item(node, api, fallback) {
                return capisce.doc.concat('# ', node.childForFieldName('type').text, '\n', fallback());
            },
        },
    },
});
```

`api` has `expression(node)`, `statements(node)`, `type(node)`, `pattern(node)` and `options`.
`capisce.doc` has the pretty-printer building blocks (`concat`, `group`, `indent`, `join`,
`hardline`, `line`, `softline`, `bracketed`, `type_ref`, `flat_text`, `print_doc`).

### Render everything yourself

```js
capisce.definePlugin({
    language: 'rust', // grammar to parse with; defaults to the file extension's language
    transform(tree, source, ctx) {
        return {
            lines: tree.rootNode.descendantsOfType('function_item').map((fn) => ({
                text: `fn ${fn.childForFieldName('name').text}`,
                source_line: fn.startPosition.row + 1,
            })),
        };
    },
});
```

`ctx` has `path`, `language`, `options`, `handlers`, `snippet`, `parse(language, source)`,
`presets` (call `ctx.presets.rust.transform(tree, source, ctx)` to post-process the built-in
output) and `doc`.

### Plugin contract

`transform(tree, source, ctx)` returns one of:

- `{ lines, items?, uses? }`, the structured form the UI needs for line links and symbols:
  - `lines`: `{ text, source_line, refs?, item? }[]`. `source_line` is 1-based and 0 means unknown.
    `refs` holds clickable symbols: `{ start, end, name, written_path, kind: 'type' | 'function' | 'attribute' }`.
  - `items`: `{ id, kind, name, start_line, end_line, parent }[]`, the declarations used for
    folding and "mark item reviewed".
  - `uses`: `{ names: { local: 'path::to::Thing' }, globs: [] }`, used to resolve symbol links.
- `{ text }` or a string: plain text with no line mapping.

The types are in `resources/transforms/types.ts`.

### Older text-only scripts

Scripts that define a global `transform(source, path)` returning a string keep working. Their
output is shown as plain text, like before.

## The MCP tools

The MCP endpoint (`POST /api/mcp`, agent token auth) exposes the same pipeline to coding agents:

- `transform_snippet`: `{ code, language? | path?, repository?, ref? }` renders a fragment (one
  function, a few statements, an impl block, or a whole file). Fragments that do not parse at the
  top level are retried inside `fn __snippet() { ... }` and `impl __Snippet { ... }`. The parse
  with the fewest errors is kept, and the wrapper is stripped back out. With `repository`, that
  repository's rules, options and scripts apply. The result has `pseudocode` and a `line_map`
  (the source line of each pseudocode line).
- `transform_file`: `{ repository, ref?, path }` returns the cached rendering of a repository
  file, with `line_map` and `items`.

Both tools check repository access the same way the blob endpoint does.

## Changing the built-in presets

The presets are TypeScript under `resources/transforms/`:

- `tree.ts`: the `Node`/`Tree` view over the serialized tree (layout shared with `syntax.rs`).
- `runtime.ts`: plugin resolution, option merging, snippet wrapping and result normalization.
- `pretty_printer.ts`: the Doc printer.
- `rust/`: the Rust preset.

After editing them, regenerate the bundle the server embeds and commit it:

```sh
npm run build:transforms
```

`npx vp test run` fails when the checked-in bundle is out of date (`resources/transforms/bundle.test.ts`).
The bundle's hash is part of every cache key, so deploying a new bundle invalidates old renderings.

## Adding a language

1. Add the grammar crate to `Cargo.toml` (e.g. `tree-sitter-go`).
2. Add a variant to `SyntaxLanguage` in `src/services/transforms/syntax.rs` with its name,
   extension and grammar, and a `grammar_names` entry in `sandbox.rs`. Return `None` from
   `default_preset` for now.
3. Write a preset under `resources/transforms/<language>/` and export a `Preset`
   (`name`, `language`, `defaults`, `transform`, optional `snippet_wrappers`).
4. Register it in `resources/transforms/entry.ts`, return its name from `default_preset`, run
   `npm run build:transforms`, and add tests to `tests/transforms.rs`.

After step 2 alone, the language is parsed, so repository scripts can use it with
`language: '<name>'`, while files without a rule still show raw.
