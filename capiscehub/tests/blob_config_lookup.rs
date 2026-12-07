use app::services::github_cache::{self, CacheScope};
use laravel::http::client;
use laravel::testing::prelude::*;
use serde_json::json;

const SHA: &str = "1111111111111111111111111111111111111111";

async fn check_config_lookup(git_ref: &str, truncated: Option<bool>, expected_requests: usize) {
    let http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/git/trees/*",
            json!({
                "truncated": truncated,
                "tree": [
                    {"path":"src/styles/app.css", "sha":SHA, "type":"blob"},
                    {"path":"src/.capisce/config.toml", "sha":SHA, "type":"blob"},
                    {"path":".capisce/config.toml", "sha":SHA, "type":"blob"}
                ]
            }),
        )
        .with(
            "api.github.com/repos/acme/demo/contents/src/styles/app.css*",
            "body { color: red; }",
        )
        .with(
            "api.github.com/repos/acme/demo/contents/src/.capisce/config.toml*",
            "[transforms]\n\"*.css\" = { script = \"render.js\" }",
        )
        .with(
            "api.github.com/repos/acme/demo/contents/src/.capisce/render.js*",
            "function transform(source, path) { return 'transformed: ' + source; }",
        )
        .with("api.github.com/repos/acme/demo/contents/*", 404);
    github_cache::list_tree(CacheScope::Public, None, "acme", "demo", git_ref)
        .await
        .unwrap();
    let blob =
        github_cache::read_rendered_blob(CacheScope::Public, None, "acme", "demo", git_ref, "src/styles/app.css")
            .await
            .unwrap()
            .unwrap();
    assert_eq!(blob.transformed.as_deref(), Some("transformed: body { color: red; }"));
    http.assert_sent_count(expected_requests);
}

#[laravel::test]
async fn complete_commit_tree_skips_missing_configs_and_preserves_nearest_transform(_app: Application) {
    check_config_lookup(SHA, Some(false), 4).await;
}

#[laravel::test]
async fn truncated_tree_does_not_hide_configs_missing_from_its_snapshot(_app: Application) {
    check_config_lookup(SHA, Some(true), 7).await;
}

#[laravel::test]
async fn mutable_branch_tree_does_not_skip_config_lookups(_app: Application) {
    check_config_lookup("main", Some(false), 7).await;
}

#[laravel::test]
async fn a_public_config_index_is_not_used_for_a_private_scope(_app: Application) {
    let http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/git/trees/*",
            json!({"truncated":false,"tree":[]}),
        )
        .with("api.github.com/repos/acme/demo/contents/app.css*", "body {}")
        .with(
            "api.github.com/repos/acme/demo/contents/.capisce/hub/config.toml*",
            "[transforms]\n\"*.css\" = { script = \"render.js\" }",
        )
        .with(
            "api.github.com/repos/acme/demo/contents/.capisce/hub/render.js*",
            "function transform() { return 'private transform'; }",
        );
    github_cache::list_tree(CacheScope::Public, None, "acme", "demo", SHA)
        .await
        .unwrap();
    let blob =
        github_cache::read_rendered_blob(CacheScope::User(42), Some("test-token"), "acme", "demo", SHA, "app.css")
            .await
            .unwrap()
            .unwrap();
    assert_eq!(blob.transformed.as_deref(), Some("private transform"));
    http.assert_sent_count(4);
}

#[laravel::test]
async fn unknown_tree_completeness_does_not_skip_config_lookups(_app: Application) {
    check_config_lookup(SHA, None, 7).await;
}
