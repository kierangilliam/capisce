use std::time::Duration;

use app::services::github_cache::{
    self, CacheScope, CachedBlob, is_commit_sha, key_for_file, key_for_rendered_blob, key_for_repo,
};
use app::services::github_client::GitHubRepository;
use laravel::cache;
use laravel::testing::prelude::*;

#[test]
fn cache_keys_isolate_private_repos_and_stay_compact() {
    assert_eq!(CacheScope::for_repository(false, Some(7)), CacheScope::Public);
    assert_eq!(CacheScope::for_repository(false, None), CacheScope::Public);
    assert_eq!(CacheScope::for_repository(true, Some(7)), CacheScope::User(7));

    assert!(is_commit_sha("0123456789abcdef0123456789abcdef01234567"));
    assert!(!is_commit_sha("main"));
    assert!(!is_commit_sha("shortsha"));

    let deep_path = "a/".repeat(200) + "file.rs";
    let sha = "0123456789abcdef0123456789abcdef01234567";
    let pub_key = key_for_file(CacheScope::Public, "acme", "demo", sha, &deep_path);
    let user_key = key_for_file(CacheScope::User(42), "acme", "demo", sha, &deep_path);

    assert_ne!(pub_key, user_key);
    assert!(pub_key.len() < 160);
    assert!(user_key.len() < 160);
}

#[laravel::test]
async fn public_blob_endpoint_serves_cached_transformed_blob_without_session_error(
    app: Application,
) {
    let sha = "0123456789abcdef0123456789abcdef01234567";
    let path = "src/lib.rs";

    // Missing path returns 400 rather than 500 (confirms web session middleware is active).
    app.get("/api/github/acme/demo/blob")
        .await
        .assert_status(400);

    let repo = GitHubRepository {
        default_branch: "main".to_string(),
        description: Some("Demo repo".to_string()),
        private: false,
        html_url: "https://github.com/acme/demo".to_string(),
    };
    cache::put(
        &key_for_repo(CacheScope::Public, "acme", "demo"),
        &repo,
        Duration::from_secs(60),
    )
    .await
    .unwrap();

    let expected = CachedBlob {
        path: path.to_string(),
        git_ref: sha.to_string(),
        raw: "pub fn answer() -> u32 { 42 }".to_string(),
        transformed: Some("fn answer(): return 42".to_string()),
        transform_error: None,
    };
    cache::put(
        &key_for_rendered_blob(CacheScope::Public, "acme", "demo", sha, path),
        &expected,
        Duration::from_secs(60),
    )
    .await
    .unwrap();

    let body = app
        .get(&format!("/api/github/acme/demo/blob?git_ref={sha}&path={path}"))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["path"].as_str(), Some(path));
    assert_eq!(body["raw"].as_str(), Some("pub fn answer() -> u32 { 42 }"));
    assert_eq!(body["transformed"].as_str(), Some("fn answer(): return 42"));

    let cached_direct = github_cache::read_rendered_blob(
        CacheScope::Public,
        None,
        "acme",
        "demo",
        sha,
        path,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(cached_direct, expected);
}
