use app::services::transforms::Transform;
use app::services::transforms::sandbox::{TransformError, TransformSpec, run_js_transform, run_transform};
use serde_json::{Map, Value, json};

const SOURCE: &str = r#"use crate::models::User;

/// Finds a user.
pub fn find(users: &[User], id: u64) -> Option<&User> {
    users.iter().find(|user| user.id == id)
}

impl User {
    pub fn greet(&self) {
        println!("hello {}", self.name);
    }
}
"#;

fn preset(options: Value) -> TransformSpec<'static> {
    TransformSpec {
        preset: Some("rust"),
        options: options.as_object().cloned().unwrap_or_default(),
        ..TransformSpec::default()
    }
}

fn text_of(spec: &TransformSpec, source: &str) -> String {
    run_transform(source, "src/lib.rs", spec)
        .expect("transform should succeed")
        .rendered
        .expect("preset should produce structured output")
        .text()
}

#[test]
fn rust_preset_renders_lines_mapped_to_source_with_items_and_symbols() {
    let rendered = run_transform(SOURCE, "src/lib.rs", &preset(json!({})))
        .unwrap()
        .rendered
        .unwrap();
    let text = rendered.text();

    assert!(
        text.contains("def find(users: list[User], id: int) -> User | None:"),
        "{text}"
    );
    assert!(text.contains("print(f\"hello {self.name}\")"), "{text}");

    let find_line = rendered
        .lines
        .iter()
        .find(|line| line.text.contains("def find"))
        .unwrap();
    assert_eq!(find_line.source_line, 4);
    assert!(
        find_line
            .refs
            .iter()
            .any(|reference| reference.name == "User" && reference.kind == "type")
    );

    let names: Vec<&str> = rendered.items.iter().map(|item| item.name.as_str()).collect();
    assert_eq!(names, ["find", "User", "greet"]);
    let greet = rendered.items.iter().find(|item| item.name == "greet").unwrap();
    assert_eq!(greet.parent, Some(rendered.items[1].id));
    assert_eq!(
        rendered.uses.names.get("User").map(String::as_str),
        Some("crate::models::User")
    );
}

#[test]
fn rust_preset_options_change_the_rendering() {
    let plain = text_of(&preset(json!({})), SOURCE);
    let untyped = text_of(&preset(json!({ "parameter_types": false })), SOURCE);
    assert!(plain.contains("def find(users: list[User], id: int)"));
    assert!(untyped.contains("def find(users, id) -> User | None:"), "{untyped}");

    let call = "fn run() {\n    let names = users.to_vec();\n}\n";
    assert!(text_of(&preset(json!({})), call).contains("users.to_vec()"));
    let dropped = text_of(&preset(json!({ "drop_methods": ["to_vec"] })), call);
    assert!(
        dropped.contains("names = users\n") || dropped.ends_with("names = users"),
        "{dropped}"
    );

    let long = "fn run() {\n    call(first_argument_value, second_argument_value, third_argument_value);\n}\n";
    assert_eq!(text_of(&preset(json!({})), long).lines().count(), 2);
    assert!(text_of(&preset(json!({ "width": 40 })), long).lines().count() > 2);
}

#[test]
fn scripts_can_extend_the_rust_preset_and_override_node_handlers() {
    let script = r#"
        capisce.definePlugin({
            extends: 'rust',
            options: { parameter_types: false },
            handlers: {
                expressions: {
                    macro_invocation(node, api, fallback) {
                        if (node.childForFieldName('macro').text !== 'println') return undefined;
                        return capisce.doc.concat('log(', fallback(), ')');
                    },
                },
                statements: {
                    impl_item(node, api, fallback) {
                        return capisce.doc.concat('# impl block\n', fallback());
                    },
                },
            },
        });
    "#;
    let spec = TransformSpec {
        script: Some(script),
        ..TransformSpec::default()
    };
    let text = text_of(&spec, SOURCE);

    assert!(text.contains("def find(users, id) -> User | None:"), "{text}");
    assert!(text.contains("log(print(f\"hello {self.name}\"))"), "{text}");
    assert!(text.contains("# impl block\nimpl User:"), "{text}");
}

#[test]
fn config_options_override_plugin_options() {
    let script = "capisce.definePlugin({ extends: 'rust', options: { parameter_types: false } });";
    let spec = TransformSpec {
        script: Some(script),
        options: json!({ "parameter_types": true }).as_object().cloned().unwrap(),
        ..TransformSpec::default()
    };
    assert!(text_of(&spec, SOURCE).contains("def find(users: list[User], id: int)"));
}

#[test]
fn full_custom_plugins_receive_the_parsed_tree() {
    let script = r#"
        capisce.definePlugin({
            language: 'rust',
            transform(tree, source, ctx) {
                const functions = tree.rootNode.descendantsOfType('function_item');
                return {
                    lines: functions.map((fn) => ({
                        text: `${ctx.path}: ${fn.childForFieldName('name').text}`,
                        source_line: fn.startPosition.row + 1,
                    })),
                };
            },
        });
    "#;
    let spec = TransformSpec {
        script: Some(script),
        ..TransformSpec::default()
    };
    let rendered = run_transform(SOURCE, "src/lib.rs", &spec).unwrap().rendered.unwrap();
    let lines: Vec<(&str, u32)> = rendered
        .lines
        .iter()
        .map(|line| (line.text.as_str(), line.source_line))
        .collect();
    assert_eq!(lines, [("src/lib.rs: find", 4), ("src/lib.rs: greet", 9)]);
}

#[test]
fn legacy_text_only_scripts_still_work() {
    let script = r#"
        function transform(source, path) {
            return "// " + path + "\n" + source.toUpperCase();
        }
    "#;
    let output = run_js_transform(script, "hello", "src/lib.rs").expect("transform should succeed");
    assert_eq!(output.text.as_deref(), Some("// src/lib.rs\nHELLO"));
    assert_eq!(output.rendered, None);
}

#[test]
fn sandbox_reports_script_errors_and_enforces_limits() {
    let runaway = run_js_transform("function transform() { while (true) {} }", "x", "src/lib.rs");
    assert!(matches!(runaway, Err(TransformError::Execution(_))), "{runaway:?}");

    let hungry = run_js_transform(
        "function transform() { const all = []; while (true) all.push(new Array(1e6).fill(1)); }",
        "x",
        "src/lib.rs",
    );
    assert!(matches!(hungry, Err(TransformError::Execution(_))), "{hungry:?}");

    let thrown = run_js_transform("function transform() { throw new Error('nope'); }", "x", "a.rs");
    assert!(thrown.unwrap_err().to_string().contains("nope"));

    let missing = run_js_transform("const x = 1;", "x", "a.rs");
    assert!(missing.unwrap_err().to_string().contains("globalThis.plugin"));

    let invalid = run_js_transform(
        r#"function transform() { return { lines: [{ text: 'a', refs: 'nope' }] }; }"#,
        "x",
        "a.rs",
    );
    assert!(invalid.is_err());

    let huge = "x".repeat(2 * 1024 * 1024);
    assert!(matches!(
        run_transform(&huge, "a.rs", &preset(json!({}))),
        Err(TransformError::TooLarge(_))
    ));

    let unknown = run_transform(
        "fn a() {}",
        "a.rs",
        &TransformSpec {
            preset: Some("cobol"),
            ..TransformSpec::default()
        },
    );
    assert!(unknown.unwrap_err().to_string().contains("unknown preset"));
}

#[test]
fn snippets_render_fragments_that_do_not_parse_at_the_top_level() {
    let spec = TransformSpec {
        preset: Some("rust"),
        options: Map::new(),
        script: None,
        snippet: true,
    };
    let statements = "let total = items.iter().map(|item| item.price).sum::<u64>();\nif total > 10 {\n    return Err(Error::TooMuch);\n}";
    let rendered = run_transform(statements, "snippet.rs", &spec)
        .unwrap()
        .rendered
        .unwrap();
    let text = rendered.text();
    assert!(text.starts_with("total = "), "{text}");
    assert!(text.contains("if total > 10:\n    raise Error.TooMuch"), "{text}");
    assert!(!text.contains("__snippet"), "{text}");
    assert_eq!(rendered.lines[0].source_line, 1);
    assert_eq!(rendered.lines.last().unwrap().source_line, 3);

    let method = "pub fn total(&self) -> u64 {\n    self.items.len() as u64\n}";
    let text = run_transform(method, "snippet.rs", &spec)
        .unwrap()
        .rendered
        .unwrap()
        .text();
    assert!(text.starts_with("pub def total(self) -> int:"), "{text}");
}

#[test]
fn non_ascii_sources_keep_offsets_aligned() {
    let source = "fn greet() {\n    let name = \"héllo 🌍\";\n    println!(\"{name} → done\");\n}\n";
    let text = text_of(&preset(json!({})), source);
    assert!(text.contains("name = \"héllo 🌍\""), "{text}");
    assert!(text.contains("print(f\"{name} → done\")"), "{text}");
}

#[test]
fn the_old_rust_preset_name_still_selects_the_rust_preset() {
    assert_eq!(
        Transform::preset("rust-pseudocode", Map::new()),
        Transform::Preset {
            name: "rust".to_string(),
            options: Map::new(),
        }
    );
    assert_eq!(Transform::preset("none", Map::new()), Transform::None);
}

#[test]
fn rust_preset_keeps_cfg_attributes_on_items_and_statements() {
    let source = r#"#[cfg(feature = "cloud")]
mod billing;
#[cfg(feature = "cloud")]
use crate::billing::BillingApi;

pub fn routes(route: &mut Router) {
    // Billing
    #[cfg(feature = "cloud")]
    org_routes(route, |route| {
        route.get("/billing", billing_api::show);
    });

    #[cfg(not(test))]
    let limit = 10;
}
"#;
    let text = text_of(&preset(json!({})), source);

    assert!(
        text.contains("    # Billing\n    @cfg(feature=\"cloud\")\n    org_routes("),
        "{text}"
    );
    assert!(
        text.starts_with("pub def routes"),
        "a hidden item drops its cfg too: {text}"
    );
    assert!(text.contains("    @cfg(not(test))\n    limit = 10"), "{text}");
}

#[test]
fn declarations_keep_rust_keywords_in_every_flavor() {
    let source = "pub struct User {\n    pub id: u64,\n}\n\npub trait Named {\n    fn name(&self) -> String;\n}\n\nmod store {\n    fn load() {}\n}\n";
    for flavor in ["python", "typescript", "php"] {
        let text = text_of(&preset(json!({ "flavor": flavor })), source);
        assert!(text.contains("struct User"), "{flavor}: {text}");
        assert!(text.contains("trait Named"), "{flavor}: {text}");
        assert!(text.contains("mod store"), "{flavor}: {text}");
        assert!(!text.contains("class "), "{flavor}: {text}");
    }
}

#[test]
fn reused_preset_sandbox_stays_isolated_across_calls_and_recovers_after_errors() {
    let py = text_of(&preset(json!({ "flavor": "python", "parameter_types": false })), SOURCE);
    let php = text_of(&preset(json!({ "flavor": "php", "parameter_types": true })), SOURCE);
    let ts = text_of(&preset(json!({ "flavor": "typescript" })), SOURCE);
    let py_again = text_of(&preset(json!({ "flavor": "python", "parameter_types": true })), SOURCE);

    assert!(py.contains("def find(users, id) -> User | None:"), "{py}");
    assert!(php.contains("function find(array<User> $users, int $id)"), "{php}");
    assert!(ts.contains("export function find(users: User[], id: number)"), "{ts}");
    assert!(
        py_again.contains("def find(users: list[User], id: int) -> User | None:"),
        "{py_again}"
    );

    // An error in the reused sandbox must not poison subsequent calls on the same thread.
    let err = run_transform(
        "fn a() {}",
        "a.rs",
        &TransformSpec {
            preset: Some("nonexistent"),
            ..TransformSpec::default()
        },
    );
    assert!(err.is_err());

    let after_err = text_of(&preset(json!({ "flavor": "python" })), SOURCE);
    assert_eq!(after_err, py_again);
}

/// The example a new user's first branch gets from the Capisce Hub skill (`skills/hub`).
const BRAINFUCK_SCRIPT: &str = include_str!("../../skills/hub/references/example/.capisce/hub/transforms/brainfuck.js");
const BRAINFUCK_HELLO: &str = include_str!("../../skills/hub/references/example/.capisce/hub/examples/hello.bf");

fn brainfuck(flavor: &str) -> Vec<(String, u32)> {
    let spec = TransformSpec {
        script: Some(BRAINFUCK_SCRIPT),
        options: json!({ "flavor": flavor }).as_object().cloned().unwrap(),
        ..TransformSpec::default()
    };
    run_transform(BRAINFUCK_HELLO, ".capisce/hub/examples/hello.bf", &spec)
        .expect("the example transform should render a file with no grammar")
        .rendered
        .expect("the example transform returns lines")
        .lines
        .into_iter()
        .map(|line| (line.text, line.source_line))
        .collect()
}

#[test]
fn the_skill_example_renders_brainfuck_as_pseudocode_mapped_to_its_lines() {
    let lines = brainfuck("python");
    let text: Vec<&str> = lines.iter().map(|(text, _)| text.as_str()).collect();
    assert_eq!(text[0], "tape = [0] * 30000");
    assert!(text.contains(&"# Set cell 0 to 8; it counts the outer loop"));
    assert!(text.contains(&"tape[p] += 8"));
    assert!(text.contains(&"while tape[p]:"));
    assert!(text.contains(&"        p += 1"));
    assert!(text.contains(&"print(chr(tape[p]), end=\"\")"));
    let source_line_of = |wanted: &str| lines.iter().find(|(text, _)| text == wanted).map(|(_, line)| *line);
    assert_eq!(source_line_of("tape[p] += 8"), Some(5));
    assert_eq!(source_line_of("# Print H"), Some(19));

    let php = brainfuck("php");
    assert!(php.iter().any(|(text, _)| text == "while ($tape[$p]) {"));
    assert!(php.iter().any(|(text, _)| text == "echo chr($tape[$p]);"));
}
