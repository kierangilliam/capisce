use std::collections::HashMap;

use app::services::capisce_config::{CompiledCapisceConfig, TransformRule};
use app::services::comprehension::{ReadMark, summarize_comprehension};
use app::services::transforms::sandbox::run_js_transform;

#[test]
fn parses_capisce_config_globs_and_transforms() {
    let config = CompiledCapisceConfig::parse(
        r#"
default_branch = "main"

[viewed_by_default]
globs = ["*.lock", "database/migrations/**"]

[transforms]
"*.rs" = { preset = "rust-pseudocode" }
"*.ts" = { script = "transforms/ts.js" }
"#,
    )
    .expect("config should parse");

    assert!(config.is_viewed_by_default("Cargo.lock"));
    assert!(config.is_viewed_by_default("database/migrations/0001_init.rs"));
    assert!(!config.is_viewed_by_default("src/main.rs"));
    assert!(matches!(
        config.transform_for("src/main.rs"),
        Some(TransformRule::Preset { preset, .. }) if preset == "rust-pseudocode"
    ));
    assert!(matches!(
        config.transform_for("web/app.ts"),
        Some(TransformRule::Script { script, .. }) if script == "transforms/ts.js"
    ));
}

#[test]
fn runs_quickjs_transform_in_sandbox_and_enforces_timeout() {
    let script = r#"
        function transform(source, path) {
            return "// " + path + "\n" + source.toUpperCase();
        }
    "#;
    let output = run_js_transform(script, "hello", "src/lib.rs").expect("transform should succeed");
    assert_eq!(output.text.as_deref(), Some("// src/lib.rs\nHELLO"));

    let runaway = "function transform() { while (true) {} }";
    let result = run_js_transform(runaway, "x", "src/lib.rs");
    assert!(result.is_err(), "infinite loop must be interrupted by sandbox");
}

#[test]
fn calculates_comprehension_with_auto_viewed_and_changed_files() {
    let config = CompiledCapisceConfig::parse(
        r#"
[viewed_by_default]
globs = ["Cargo.lock"]
"#,
    )
    .expect("config should parse");

    let paths = vec![
        "Cargo.lock".to_string(),
        "src/a.rs".to_string(),
        "src/b.rs".to_string(),
    ];
    let hashes = HashMap::from([
        ("src/a.rs".to_string(), "hash_a_v1".to_string()),
        ("src/b.rs".to_string(), "hash_b_v2".to_string()),
    ]);
    let reads = vec![
        ReadMark {
            path: "src/a.rs".into(),
            item_key: "".into(),
            content_hash: "hash_a_v1".into(),
        },
        ReadMark {
            path: "src/b.rs".into(),
            item_key: "".into(),
            content_hash: "hash_b_v1".into(),
        },
    ];

    let summary = summarize_comprehension(&paths, &hashes, &reads, &config);
    assert_eq!(summary.auto_viewed_files, 1);
    assert_eq!(summary.total_files, 2);
    assert_eq!(summary.read_files, 1);
    assert_eq!(summary.changed_since_read, 1);
    assert_eq!(summary.percent, 50);
}

#[test]
fn splits_github_blob_refs_and_paths() {
    use app::http::handlers::repositories::{candidate_blob_splits, split_blob_ref_and_path};

    assert_eq!(
        split_blob_ref_and_path("main/src/lib.rs", "main"),
        Some(("main".to_string(), "src/lib.rs".to_string()))
    );
    assert_eq!(
        split_blob_ref_and_path("release/v1/src/lib.rs", "release/v1"),
        Some(("release/v1".to_string(), "src/lib.rs".to_string()))
    );
    assert_eq!(
        split_blob_ref_and_path("0123456789abcdef0123456789abcdef01234567/src/main.rs", "main"),
        Some((
            "0123456789abcdef0123456789abcdef01234567".to_string(),
            "src/main.rs".to_string()
        ))
    );
    assert_eq!(split_blob_ref_and_path("main", "main"), None);
    assert_eq!(split_blob_ref_and_path("main/", "main"), None);

    assert_eq!(
        candidate_blob_splits("feat/line-links/src/lib.rs", 5),
        vec![
            ("feat".to_string(), "line-links/src/lib.rs".to_string()),
            ("feat/line-links".to_string(), "src/lib.rs".to_string()),
            ("feat/line-links/src".to_string(), "lib.rs".to_string()),
        ]
    );
}
