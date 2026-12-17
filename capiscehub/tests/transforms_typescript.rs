use app::services::transforms::Transform;
use app::services::transforms::rendered::RenderedFile;
use app::services::transforms::sandbox::{TransformSpec, run_transform};
use serde_json::json;

const TYPESCRIPT: &str = r#"import { load, type Config } from './config';

/** A stored user. */
export interface User {
    id: number;
    name?: string;
}

export async function active_names(users: User[], limit = 10): Promise<string[]> {
    const names = users.filter((user) => user.id > 0).map((user) => user.name ?? 'anonymous');
    if (names.length === 0) {
        throw new Error(`no users in ${limit}`);
    }
    const config = (await load()) as Config;
    console.log(config.verbose!);
    return names.slice(0, limit);
}

export class Store {
    private items = new Map<string, User>();

    find(id: string): User | undefined {
        return this.items.get(id);
    }
}

export const double = (x: number): number => x * 2;
"#;

const TSX: &str = r#"import { useState } from 'react';

export function Toggle({ label }: { label: string }) {
    const [open, setOpen] = useState(false);
    const toggle = () => setOpen(!open);
    return (
        <button onClick={toggle}>
            {open && <span>{label}</span>}
        </button>
    );
}
"#;

const JAVASCRIPT: &str = r#"import { readFile } from 'node:fs/promises';

export async function count_lines(path) {
    const text = await readFile(path, 'utf8');
    let total = 0;
    for (const line of text.split('\n')) {
        if (line.trim() !== '') total++;
    }
    return total;
}
"#;

const SVELTE: &str = r#"<script lang="ts">
    import { format } from '$lib/format';

    let { items, title = 'List' }: { items: string[]; title?: string } = $props();
    let open = $state(false);

    function toggle() {
        open = !open;
    }
</script>

<h2 class="title">{title}</h2>
{#if open && items.length > 0}
    {#each items as item, index (item)}
        <p class:open class:wide={items.length > 3} class={`item ${item}`}>{format(item)}</p>
    {/each}
{/if}

<style>
    h2 { color: red; }
</style>
"#;

fn render(source: &str, path: &str, preset: &str, flavor: &str) -> RenderedFile {
    let spec = TransformSpec {
        preset: Some(preset),
        options: json!({ "flavor": flavor }).as_object().cloned().unwrap(),
        ..TransformSpec::default()
    };
    run_transform(source, path, &spec)
        .expect("transform should succeed")
        .rendered
        .expect("preset should produce structured output")
}

fn text_with(source: &str, path: &str, preset: &str, flavor: &str) -> String {
    render(source, path, preset, flavor).text()
}

fn line_of(rendered: &RenderedFile, needle: &str) -> u32 {
    rendered
        .lines
        .iter()
        .find(|line| line.text.contains(needle))
        .unwrap_or_else(|| panic!("no line containing {needle:?} in\n{}", rendered.text()))
        .source_line
}

#[test]
fn js_family_files_and_svelte_components_get_built_in_presets() {
    for path in ["src/a.ts", "src/a.tsx", "src/a.jsx", "src/a.js", "src/a.mjs"] {
        assert!(
            matches!(Transform::default_for_path(path), Transform::Preset { ref name, .. } if name == "typescript"),
            "{path}"
        );
    }
    assert!(matches!(
        Transform::default_for_path("src/App.svelte"),
        Transform::Preset { ref name, .. } if name == "svelte"
    ));
}

#[test]
fn typescript_reads_as_python() {
    let text = text_with(TYPESCRIPT, "src/users.ts", "typescript", "python");

    assert!(!text.contains("import"), "{text}");
    assert!(
        text.contains("# A stored user.\ninterface User:\n    id: float\n    name: str | None"),
        "{text}"
    );
    assert!(
        text.contains("async function active_names(users: list[User], limit=10) -> list[str]:"),
        "{text}"
    );
    assert!(
        text.contains("names = [user.name or 'anonymous' for user in users if user.id > 0]"),
        "{text}"
    );
    assert!(text.contains("if len(names) == 0:"), "{text}");
    assert!(text.contains("raise Error(f\"no users in {limit}\")"), "{text}");
    assert!(text.contains("config = load()\n"), "{text}");
    assert!(text.contains("print(config.verbose)"), "{text}");
    assert!(text.contains("return names[:limit]"), "{text}");
    assert!(text.contains("class Store:\n    items = Map()"), "{text}");
    assert!(text.contains("function find(self, id: str) -> User | None:"), "{text}");
    assert!(
        text.contains("function double(x: float) -> float:\n    return x * 2"),
        "{text}"
    );
}

#[test]
fn typescript_reads_as_php() {
    let text = text_with(TYPESCRIPT, "src/users.ts", "typescript", "php");

    assert!(
        text.contains("async function active_names(array<User> $users, $limit = 10): array<string> {"),
        "{text}"
    );
    assert!(text.contains("if (count($names) === 0) {"), "{text}");
    assert!(text.contains("throw new Error(\"no users in {$limit}\");"), "{text}");
    assert!(text.contains("$config = await load();"), "{text}");
    assert!(text.contains("echo $config->verbose;"), "{text}");
    assert!(text.contains("public function find(string $id): ?User {"), "{text}");
    assert!(text.contains("return $this->items->get($id);"), "{text}");
}

#[test]
fn typescript_reads_as_typescript_without_type_noise() {
    let text = text_with(TYPESCRIPT, "src/users.ts", "typescript", "typescript");

    assert!(
        text.contains("export interface User {\n    id: number\n    name: string | null\n}"),
        "{text}"
    );
    assert!(
        text.contains(
            "const names = users\n        .filter((user) => user.id > 0)\n        .map((user) => user.name ?? 'anonymous')"
        ),
        "{text}"
    );
    assert!(text.contains("const config = await load()\n"), "{text}");
    assert!(!text.contains(" as Config"), "{text}");
    assert!(text.contains("console.log(config.verbose)"), "{text}");
    assert!(text.contains("find(id: string): User | null {"), "{text}");
}

#[test]
fn typescript_lines_items_and_imports_point_at_the_source() {
    let rendered = render(TYPESCRIPT, "src/users.ts", "typescript", "python");

    assert_eq!(line_of(&rendered, "async function active_names"), 9);
    assert_eq!(line_of(&rendered, "raise Error"), 12);
    assert_eq!(line_of(&rendered, "function find"), 22);
    assert_eq!(line_of(&rendered, "function double"), 27);

    let items: Vec<(&str, &str, u32, u32)> = rendered
        .items
        .iter()
        .map(|item| (item.kind.as_str(), item.name.as_str(), item.start_line, item.end_line))
        .collect();
    assert_eq!(
        items,
        [
            ("interface", "User", 3, 7),
            ("function", "active_names", 9, 17),
            ("class", "Store", 19, 25),
            ("method", "find", 22, 24),
            ("function", "double", 27, 27),
        ]
    );
    let store = rendered.items.iter().find(|item| item.name == "Store").unwrap();
    let find = rendered.items.iter().find(|item| item.name == "find").unwrap();
    assert_eq!(find.parent, Some(store.id));

    let user_line = rendered
        .lines
        .iter()
        .find(|line| line.text.contains("function find"))
        .unwrap();
    assert!(
        user_line
            .refs
            .iter()
            .any(|reference| reference.name == "User" && reference.kind == "type")
    );
    assert_eq!(
        rendered.uses.names.get("load").map(String::as_str),
        Some("./config::load")
    );
    assert_eq!(
        rendered.uses.names.get("Config").map(String::as_str),
        Some("./config::Config")
    );
}

#[test]
fn typescript_uses_list_reexports_and_the_default_export() {
    let source = "import Thing from './thing';\nexport { default as Other, two } from './d';\nexport * from './all';\nexport default Thing;\n";
    let rendered = render(source, "src/index.ts", "typescript", "typescript");
    let name = |key: &str| rendered.uses.names.get(key).map(String::as_str);

    assert_eq!(name("Other"), Some("./d::default"));
    assert_eq!(name("two"), Some("./d::two"));
    assert_eq!(name("default"), Some("./thing::default"));
    assert_eq!(rendered.uses.globs, ["./all"]);

    let local = render(
        "export default function main() {}\n",
        "src/main.ts",
        "typescript",
        "typescript",
    );
    assert_eq!(local.uses.names.get("default").map(String::as_str), Some("main"));
}

#[test]
fn parameter_types_can_be_hidden() {
    let spec = TransformSpec {
        preset: Some("typescript"),
        options: json!({ "parameter_types": false }).as_object().cloned().unwrap(),
        ..TransformSpec::default()
    };
    let text = run_transform(TYPESCRIPT, "src/users.ts", &spec)
        .unwrap()
        .rendered
        .unwrap()
        .text();
    assert!(
        text.contains("async function active_names(users, limit=10) -> list[str]:"),
        "{text}"
    );
}

#[test]
fn tsx_components_keep_their_markup_and_render_hooks_as_code() {
    let python = render(TSX, "src/Toggle.tsx", "typescript", "python");
    let text = python.text();
    assert!(text.contains("function Toggle({label: str}):"), "{text}");
    assert!(text.contains("[open, setOpen] = useState(False)"), "{text}");
    assert!(
        text.contains("function toggle():\n        return setOpen(not open)"),
        "{text}"
    );
    assert!(
        text.contains("return <button onClick={toggle}>{open and <span>{label}</span>}</button>"),
        "{text}"
    );
    assert_eq!(line_of(&python, "return <button"), 6);
    assert_eq!(
        python.items.iter().map(|item| item.name.as_str()).collect::<Vec<_>>(),
        ["Toggle"]
    );

    let php = text_of_flavor(TSX, "src/Toggle.tsx", "php");
    assert!(php.contains("[$open, $setOpen] = useState(false);"), "{php}");
    assert!(php.contains("{$open && <span>{$label}</span>}"), "{php}");

    // JSX in a .jsx file parses with the TSX grammar too.
    let jsx = text_of_flavor(&TSX.replace(": { label: string }", ""), "src/Toggle.jsx", "python");
    assert!(jsx.contains("{open and <span>{label}</span>}"), "{jsx}");
}

fn text_of_flavor(source: &str, path: &str, flavor: &str) -> String {
    text_with(source, path, "typescript", flavor)
}

#[test]
fn javascript_files_parse_with_the_javascript_grammar() {
    let python = text_of_flavor(JAVASCRIPT, "scripts/count.js", "python");
    assert!(python.contains("async function count_lines(path):"), "{python}");
    assert!(python.contains("for line in text.split('\\n'):"), "{python}");
    assert!(
        python.contains("if line.trim() != '':\n            total += 1"),
        "{python}"
    );

    let php = text_of_flavor(JAVASCRIPT, "scripts/count.js", "php");
    assert!(php.contains("foreach ($text->split('\\n') as $line) {"), "{php}");
    assert!(php.contains("$total++;"), "{php}");
}

#[test]
fn svelte_scripts_render_as_code_and_markup_keeps_its_lines() {
    let python = render(SVELTE, "src/List.svelte", "svelte", "python");
    let text = python.text();
    assert!(text.starts_with("<script lang=\"ts\">\n"), "{text}");
    assert!(text.contains("    open = not open\n</script>"), "{text}");
    assert!(
        text.contains("{items: list[str], title: str | None = 'List'} = $props()"),
        "{text}"
    );
    assert!(text.contains("function toggle():\n    open = not open"), "{text}");
    assert!(text.contains("{#if open and len(items) > 0}"), "{text}");
    assert!(text.contains("{#each items as item, index (item)}"), "{text}");
    assert!(text.contains("<h2>{title}</h2>"), "{text}");
    assert!(text.contains("<p>{format(item)}</p>"), "{text}");
    assert!(!text.contains("class"), "{text}");
    assert!(text.contains("<style>\n    h2 { color: red; }\n</style>"), "{text}");

    assert_eq!(line_of(&python, "function toggle"), 7);
    assert_eq!(line_of(&python, "open = not open"), 8);
    assert_eq!(line_of(&python, "<script"), 1);
    assert_eq!(line_of(&python, "</script>"), 10);
    assert_eq!(line_of(&python, "<h2>"), 12);
    assert_eq!(line_of(&python, "{#each"), 14);
    assert_eq!(line_of(&python, "h2 { color"), 20);
    let toggle = python.items.iter().find(|item| item.name == "toggle").unwrap();
    assert_eq!((toggle.start_line, toggle.end_line), (7, 9));
    assert_eq!(
        python.uses.names.get("format").map(String::as_str),
        Some("$lib/format::format")
    );

    let php = text_with(SVELTE, "src/List.svelte", "svelte", "php");
    assert!(
        php.contains("['items' => $items, 'title' => $title = 'List'] = $props();"),
        "{php}"
    );
    assert!(php.contains("$open = !$open;"), "{php}");
    assert!(php.contains("<h2>{$title}</h2>"), "{php}");
    assert!(php.contains("{#each $items as $item, $index ($item)}"), "{php}");
    assert!(php.contains("<p>{format($item)}</p>"), "{php}");
}

#[test]
fn unknown_syntax_falls_back_to_the_source_text() {
    let source = "label: for (const x of xs) { if (x) break label; }\nenum E { A = 1 << 2 }\n";
    let text = text_of_flavor(source, "src/odd.ts", "python");
    assert!(text.contains("break label"), "{text}");
    assert!(text.contains("A = 1 << 2"), "{text}");
}
