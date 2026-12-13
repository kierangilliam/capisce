use std::time::Duration;

use app::models::{AgentToken, User};
use app::services::github_cache::{CacheScope, key_for_file, key_for_repo};
use app::services::github_client::{GitHubRepository, sha256_hex};
use app::services::transforms::{self, Transform, TransformResult};
use laravel::cache;
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::{Map, Value};

const SHA: &str = "0123456789abcdef0123456789abcdef01234567";
const SOURCE: &str = "pub fn add(left: u64, right: u64) -> u64 {\n    println!(\"adding\");\n    left + right\n}\n";

async fn seed_repository() {
    let repo = GitHubRepository {
        default_branch: "main".to_string(),
        description: None,
        private: false,
        html_url: "https://github.com/acme/demo".to_string(),
        allow_merge_commit: None,
        allow_squash_merge: None,
        allow_rebase_merge: None,
        delete_branch_on_merge: None,
    };
    cache::put(
        &key_for_repo(CacheScope::Public, "acme", "demo"),
        &repo,
        Duration::from_secs(60),
    )
    .await
    .unwrap();
}

/// Seeds the GitHub file cache so no request leaves the test; `None` records a missing file.
async fn seed_file(path: &str, contents: Option<&str>) {
    let contents = contents.map(str::to_string);
    cache::put(
        &key_for_file(CacheScope::Public, "acme", "demo", SHA, path),
        &contents,
        Duration::from_secs(60),
    )
    .await
    .unwrap();
}

async fn seed_source_with_config(config: Option<&str>) {
    seed_repository().await;
    seed_file("lib.rs", Some(SOURCE)).await;
    seed_file(".capisce/hub/config.toml", None).await;
    seed_file(".capisce/config.toml", config).await;
}

async fn fetch_blob(app: &Application) -> Value {
    app.get(format!("/api/github/acme/demo/blob?git_ref={SHA}&path=lib.rs"))
        .await
        .assert_ok()
        .json()
}

fn rendered_text(body: &Value) -> String {
    body["rendered"]["lines"]
        .as_array()
        .expect("blob should include structured pseudocode")
        .iter()
        .map(|line| line["text"].as_str().unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n")
}

#[laravel::test]
async fn blob_endpoint_returns_structured_pseudocode_for_rust_files(app: Application) {
    seed_source_with_config(None).await;

    let body = fetch_blob(&app).await;

    assert_eq!(body["raw"].as_str(), Some(SOURCE));
    assert_eq!(body["transformed"], Value::Null);
    assert_eq!(body["transform_error"], Value::Null);
    let text = rendered_text(&body);
    assert!(text.starts_with("pub def add(left: int, right: int) -> int:"), "{text}");
    assert!(text.contains("return left + right"), "{text}");
    assert_eq!(body["rendered"]["lines"][0]["source_line"].as_u64(), Some(1));
    assert_eq!(body["rendered"]["items"][0]["name"].as_str(), Some("add"));
}

#[laravel::test]
async fn blob_endpoint_renders_the_requested_flavor(app: Application) {
    seed_source_with_config(None).await;

    let php = app
        .get(format!(
            "/api/github/acme/demo/blob?git_ref={SHA}&path=lib.rs&flavor=php"
        ))
        .await
        .assert_ok()
        .json();
    let text = rendered_text(&php);
    assert!(text.starts_with("function add(int $left, int $right): int {"), "{text}");
    assert!(text.contains("return $left + $right;"), "{text}");

    let typescript = app
        .get(format!(
            "/api/github/acme/demo/blob?git_ref={SHA}&path=lib.rs&flavor=typescript"
        ))
        .await
        .assert_ok()
        .json();
    let text = rendered_text(&typescript);
    assert!(
        text.starts_with("export function add(left: number, right: number): number {"),
        "{text}"
    );
    assert!(text.contains("console.log(\"adding\")"), "{text}");

    // The same file in another flavor is cached separately.
    let python = rendered_text(&fetch_blob(&app).await);
    assert!(python.starts_with("pub def add("), "{python}");
}

#[laravel::test]
async fn blob_endpoint_uses_the_signed_in_users_flavor(app: Application) -> laravel::Result<()> {
    seed_source_with_config(None).await;
    let user = User::factory().create().await?;
    let mut user = user;
    laravel::model::update!(user {
        pseudocode_flavor: Some("php".to_string())
    })
    .await?;

    let body = app
        .get(format!("/api/github/acme/demo/blob?git_ref={SHA}&path=lib.rs"))
        .acting_as(&user)
        .await
        .assert_ok()
        .json();
    assert!(rendered_text(&body).contains("$left + $right"));
    Ok(())
}

#[laravel::test]
async fn blob_endpoint_applies_preset_options_from_config(app: Application) {
    seed_source_with_config(Some(
        r#"
[transforms."*.rs"]
preset = "rust"
options = { parameter_types = false }
"#,
    ))
    .await;

    let text = rendered_text(&fetch_blob(&app).await);
    assert!(text.starts_with("pub def add(left, right) -> int:"), "{text}");
}

#[laravel::test]
async fn blob_endpoint_can_turn_pseudocode_off(app: Application) {
    seed_source_with_config(Some("[transforms]\n\"*.rs\" = { preset = \"none\" }\n")).await;

    let body = fetch_blob(&app).await;
    assert_eq!(body["rendered"], Value::Null);
    assert_eq!(body["transform_error"], Value::Null);
}

#[laravel::test]
async fn blob_endpoint_runs_scripts_that_override_preset_handlers(app: Application) {
    seed_source_with_config(Some("[transforms]\n\"*.rs\" = { script = \"pseudo.js\" }\n")).await;
    seed_file(
        ".capisce/pseudo.js",
        Some(
            r#"
            capisce.definePlugin({
                extends: 'rust',
                handlers: {
                    expressions: {
                        macro_invocation(node) {
                            return 'log(' + JSON.stringify(node.childForFieldName('macro').text) + ')';
                        },
                    },
                },
            });
            "#,
        ),
    )
    .await;

    let text = rendered_text(&fetch_blob(&app).await);
    assert!(text.contains("log(\"println\")"), "{text}");
    assert!(text.contains("return left + right"), "{text}");
}

#[laravel::test]
async fn blob_endpoint_keeps_legacy_text_only_scripts_working(app: Application) {
    seed_source_with_config(Some("[transforms]\n\"*.rs\" = { script = \"upper.js\" }\n")).await;
    seed_file(
        ".capisce/upper.js",
        Some("function transform(source, path) { return path + ':' + source.toUpperCase(); }"),
    )
    .await;

    let body = fetch_blob(&app).await;
    assert_eq!(body["rendered"], Value::Null);
    assert_eq!(
        body["transformed"].as_str(),
        Some(format!("lib.rs:{}", SOURCE.to_uppercase()).as_str())
    );
}

#[laravel::test]
async fn blob_endpoint_reports_script_failures_and_still_serves_the_source(app: Application) {
    seed_source_with_config(Some("[transforms]\n\"*.rs\" = { script = \"broken.js\" }\n")).await;
    seed_file(".capisce/broken.js", Some("function transform() { while (true) {} }")).await;

    let body = fetch_blob(&app).await;
    assert_eq!(body["raw"].as_str(), Some(SOURCE));
    assert_eq!(body["rendered"], Value::Null);
    assert!(
        body["transform_error"].as_str().unwrap().contains("interrupted"),
        "{body}"
    );
}

#[laravel::test]
async fn transform_results_are_cached_by_content_and_transform(app: Application) {
    let _ = &app;
    let transform = Transform::default_for_path("lib.rs");
    let sentinel = TransformResult {
        text: Some("from cache".to_string()),
        ..TransformResult::default()
    };
    cache::put(
        &transforms::key_for_result(SOURCE, "lib.rs", &transform, false),
        &sentinel,
        Duration::from_secs(60),
    )
    .await
    .unwrap();

    assert_eq!(transforms::render_cached(SOURCE, "lib.rs", &transform).await, sentinel);

    let with_options = Transform::preset(
        "rust",
        Map::from_iter([("parameter_types".to_string(), Value::Bool(false))]),
    );
    assert_ne!(
        transforms::key_for_result(SOURCE, "lib.rs", &transform, false),
        transforms::key_for_result(SOURCE, "lib.rs", &with_options, false)
    );
    let rendered = transforms::render_cached(SOURCE, "lib.rs", &with_options).await;
    assert!(rendered.rendered.unwrap().text().starts_with("pub def add(left, right)"));
}

async fn mcp_call(app: &Application, tool: &str, arguments: Value) -> Value {
    let user = User::factory().create().await.unwrap();
    let raw_token = format!("transform-token-{}", user.id);
    create!(AgentToken {
        user_id: user.id,
        name: "Local agent",
        token_hash: sha256_hex(&raw_token),
    })
    .await
    .unwrap();

    let response = app
        .post("/api/mcp")
        .header("authorization", format!("Bearer {raw_token}"))
        .json(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": tool, "arguments": arguments }
        }))
        .await
        .assert_ok()
        .json();
    match response["result"]["content"][0]["text"].as_str() {
        Some(text) => serde_json::from_str(text).unwrap(),
        None => response["error"].clone(),
    }
}

#[laravel::test]
async fn mcp_lists_the_transform_tools(app: Application) {
    let user = User::factory().create().await.unwrap();
    create!(AgentToken {
        user_id: user.id,
        name: "Local agent",
        token_hash: sha256_hex("list-token"),
    })
    .await
    .unwrap();
    let listed = app
        .post("/api/mcp")
        .header("authorization", "Bearer list-token")
        .json(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
        .await
        .assert_ok()
        .json();
    let names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert!(
        names.contains(&"transform_snippet") && names.contains(&"transform_file"),
        "{names:?}"
    );
}

#[laravel::test]
async fn mcp_transform_snippet_renders_fragments_with_built_in_presets(app: Application) {
    let payload = mcp_call(
        &app,
        "transform_snippet",
        json!({
            "language": "rust",
            "code": "let user = users.get(&id).cloned().unwrap();\nif user.active {\n    notify(&user)?;\n}"
        }),
    )
    .await;

    assert_eq!(
        payload["pseudocode"].as_str(),
        Some("user = users.get(id)\nif user.active:\n    notify(user)")
    );
    assert_eq!(payload["line_map"], json!([1, 2, 3]));

    let unsupported = mcp_call(&app, "transform_snippet", json!({ "language": "cobol", "code": "x" })).await;
    assert!(
        unsupported["message"]
            .as_str()
            .unwrap()
            .contains("unsupported language")
    );
}

#[laravel::test]
async fn mcp_transform_snippet_applies_repository_configuration(app: Application) {
    seed_source_with_config(Some(
        "[transforms]\n\"*.rs\" = { preset = \"rust\", options = { parameter_types = false } }\n",
    ))
    .await;

    let payload = mcp_call(
        &app,
        "transform_snippet",
        json!({
            "repository": "acme/demo",
            "ref": SHA,
            "path": "lib.rs",
            "code": "fn double(value: u64) -> u64 {\n    value * 2\n}"
        }),
    )
    .await;

    assert_eq!(
        payload["pseudocode"].as_str(),
        Some("def double(value) -> int:\n    return value * 2")
    );
}

#[laravel::test]
async fn mcp_transform_file_returns_the_cached_rendering(app: Application) {
    seed_source_with_config(None).await;

    let payload = mcp_call(
        &app,
        "transform_file",
        json!({ "repository": "acme/demo", "ref": SHA, "path": "lib.rs" }),
    )
    .await;

    let pseudocode = payload["pseudocode"].as_str().unwrap();
    assert!(
        pseudocode.starts_with("pub def add(left: int, right: int) -> int:"),
        "{pseudocode}"
    );
    assert_eq!(payload["line_map"][0].as_u64(), Some(1));
    assert_eq!(payload["items"][0]["name"].as_str(), Some("add"));
    assert_eq!(payload["ref"].as_str(), Some(SHA));

    let malformed = mcp_call(
        &app,
        "transform_file",
        json!({ "repository": "acme", "path": "lib.rs" }),
    )
    .await;
    assert!(malformed["message"].as_str().unwrap().contains("owner/name"));
}
