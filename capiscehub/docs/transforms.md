# Transforms: pseudocode on the server

Capisce Hub shows source files as readable pseudocode: Rust, Go, TypeScript, JavaScript,
TSX/JSX and Svelte become short code without lifetimes, borrows, clones, unwraps, error plumbing
and type noise. The rendering runs on the server, and repositories can tune it, partly override
it, or replace it.

## Flavors

The same pseudocode can be written in three syntaxes, and each reader picks one during
onboarding (it is stored on the user, `users.pseudocode_flavor`, and can be changed later):

| Flavor | Reads like |
| --- | --- |
| `python` | `if order.shipped and not user.is_staff:` / `raise Error.Forbidden` |
| `typescript` | `if (order.shipped && !user.is_staff) {` / `throw Error.Forbidden` |
| `php` | `if ($order->shipped && !$user->is_staff) {` / `throw Error::Forbidden;` |

A flavor applies to every language. Presets describe what the code does (a call, a loop, an
early return) and call the flavor module (`resources/transforms/flavor.ts`) to write it: `F.block`,
`F.if_chain`, `F.declare`, `F.variable` (PHP adds `$`), `F.member` (`.` or `->`), `F.types.*` and
so on. The flavor reaches a preset as the `flavor` option. The reader's flavor wins over one set in
`.capisce/config.toml`, so a repository can't force one. Blob requests take `&flavor=`; without it
the signed-in user's flavor applies, then `python`. Renders are cached per flavor.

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

Files that match no rule use the built-in preset for their language, so `.rs`, `.go`, `.ts`,
`.tsx`, `.js`, `.jsx` and `.svelte` files get pseudocode with no configuration.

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
| `flavor` | the reader's | `python`, `typescript` or `php`. Set by Capisce Hub from the reader's choice. |

### `go` preset

`.go` files get the `go` preset. It takes `width`, `parameter_types` and `flavor` like the
`rust` preset, and reads Go the way the `rust` preset reads Rust:

- Error plumbing goes away. `x, err := f()` followed by `if err != nil { return ..., err }`
  (a wrapped `fmt.Errorf("...: %w", err)`, `panic(err)` and `t.Fatal(err)` count too) reads as
  `x = f()`. The same goes for `if err := f(); err != nil { return err }`. An error branch that
  does anything else (logs, answers with a status, retries) stays as an `if`.
- `return nil, ErrX` raises `ErrX`, `return value, nil` returns `value`, and a trailing `error`
  leaves the signature (`(User, error)` shows as `User`).
- Methods are grouped under their receiver type (`impl Service:`), with the receiver read as
  `self`. Structs become classes (embedded fields as bases), interfaces become traits or
  interfaces, and an `iota` block becomes an enum.
- Imports are dropped from the output and listed in `uses` by package name, so `orders.Refund`
  links. Package-qualified names use the flavor's module separator (`orders\Refund` in PHP).
- Range loops guess from the key's name: `for i, v := range xs` iterates with an index
  (`enumerate`), `for k, v := range m` iterates a map (`.items()`); PHP writes `$k => $v` either way.

### `typescript` and `svelte` presets

`.ts`, `.mts`, `.cts`, `.tsx`, `.jsx`, `.js`, `.mjs` and `.cjs` files get the `typescript` preset; each
parses with its own grammar (JSX with the TSX grammar). Imports, casts (`as`, `satisfies`, `!`) and
call-site type arguments are dropped; imports still fill `uses` (`'./config::load'`), as do re-exports
(`export { X } from` by name, `export *` as a glob) and the default export (`default` maps to the local
name, or to `'./thing::default'` when it is itself imported). `.map`/`.filter`
chains read as comprehensions, `.some`/`.every` as `any`/`all`, `console.log` as `print`, and JSX
stays as markup with its `{...}` expressions written in the flavor.

`.svelte` files get the `svelte` preset: each `<script>` renders like a `.ts` file between its own
tags, the markup and `<style>` stay as written (with their own line numbers) except that `class`
attributes and `class:` directives are left out, and template tags (`{#if}`, `{#each}`, `{@const}`,
`{expr}`) have their expressions written in the flavor.

Both take `width` and `parameter_types` like the `rust` preset, and `flavor` (`python`, `typescript` or
`php`). Handler overrides work the same way, keyed by tree-sitter-typescript node types
(`statements.function_declaration`, `expressions.call_expression`, ...).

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

### Symbol links into unchanged files

On a pull request page, a name a changed file imports from a file the pull request didn't touch still
gets a hover definition: `resources/js/lib/symbol_imports.ts` reads `uses` and the unresolved `refs`,
then loads the files they point at in the background. It reads the commit's file list once
(`/api/github/{owner}/{name}/tree`), so only files that exist are fetched.

- Rust: `crate::`, `self::` and `super::` paths, through `pub use` re-exports.
- TypeScript, JavaScript and Svelte: relative specifiers and tsconfig/jsconfig `paths` aliases such as
  `@/*`, with the usual extensions, `index.*` and `.js` written for `.ts`, through re-exports and
  default exports. Bare packages and aliases defined only in `vite.config` stay unresolved.
- Go: unqualified names from other files in the same directory, and `pkg.Name` when the import path
  is inside the module named by the nearest `go.mod`. At most a dozen files per package are read.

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

The MCP endpoint (`POST /api/mcp`, OAuth sign-in) exposes the same pipeline to coding agents:

- `transform_snippet`: `{ code, language? | path?, repository?, ref?, flavor? }` renders a fragment (one
  function, a few statements, an impl block, or a whole file). Fragments that do not parse at the
  top level are retried inside `fn __snippet() { ... }` and `impl __Snippet { ... }`. The parse
  with the fewest errors is kept, and the wrapper is stripped back out. With `repository`, that
  repository's rules, options and scripts apply. The result has `pseudocode` and a `line_map`
  (the source line of each pseudocode line).
- `transform_file`: `{ repository, ref?, path, flavor? }` returns the cached rendering of a repository
  file, with `line_map` and `items`.

Both tools check repository access the same way the blob endpoint does.

## Changing the built-in presets

The presets are TypeScript under `resources/transforms/`:

- `tree.ts`: the `Node`/`Tree` view over the serialized tree (layout shared with `syntax.rs`).
- `runtime.ts`: plugin resolution, option merging, snippet wrapping and result normalization.
- `pretty_printer.ts`: the Doc printer.
- `flavor.ts`: the three output syntaxes. A preset never writes flavor-specific text itself.
- `rust/`: the Rust preset.
- `go/`: the Go preset (tests in `tests/transforms_go.rs`).
- `typescript/`: the TypeScript/JavaScript preset and the Svelte preset built on it (tests in
  `tests/transforms_typescript.rs`).

Work on a preset without rebuilding the server: `cargo build --example render` once, then
`npm run build:transforms` and
`CAPISCE_TRANSFORM_BUNDLE=$PWD/src/services/transforms/runtime.bundle.js target/debug/examples/render <file> [flavor] [preset]`
(debug builds read the bundle from that path when it is set).

After editing them, regenerate the bundle the server embeds and commit it:

```sh
npm run build:transforms
```

`npx vp test run` fails when the checked-in bundle is out of date (`resources/transforms/bundle.test.ts`).
The bundle's hash is part of every cache key, so deploying a new bundle invalidates old renderings.

## Adding a language

1. Add the grammar crate to `Cargo.toml` (e.g. `tree-sitter-python`).
2. Add a variant to `SyntaxLanguage` in `src/services/transforms/syntax.rs` with its name,
   extensions and grammar. Return `None` from `default_preset` for now.
3. Write a preset under `resources/transforms/<language>/` and export a `Preset`
   (`name`, `language`, `defaults`, `transform`, optional `snippet_wrappers`). Call
   `use_flavor(options.flavor)` first and write all output through `F`, so every flavor works.
4. Register it in `resources/transforms/entry.ts`, return its name from `default_preset`, run
   `npm run build:transforms`, and add tests to `tests/transforms.rs`.

After step 2 alone, the language is parsed, so repository scripts can use it with
`language: '<name>'`, while files without a rule still show raw.
