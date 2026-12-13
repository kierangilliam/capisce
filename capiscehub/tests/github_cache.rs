use std::time::Duration;

use app::services::github_cache::{
    self, CacheScope, CachedBlob, is_commit_sha, key_for_file, key_for_pull, key_for_pull_files,
    key_for_rendered_blob, key_for_repo,
};
use app::services::github_client::{GitHubPullDetail, GitHubPullFile, GitHubRepository};
use app::services::transforms::Flavor;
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

    let expected = CachedBlob {
        path: path.to_string(),
        git_ref: sha.to_string(),
        raw: "pub fn answer() -> u32 { 42 }".to_string(),
        transformed: Some("fn answer(): return 42".to_string()),
        rendered: None,
        transform_error: None,
    };
    cache::put(
        &key_for_rendered_blob(CacheScope::Public, "acme", "demo", sha, path, Flavor::Python),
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
        Flavor::Python,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(cached_direct, expected);

    let pull = GitHubPullDetail {
        number: 42,
        title: "Add scheduler test".to_string(),
        body: Some("Details here".to_string()),
        body_html: None,
        state: "open".to_string(),
        draft: false,
        merged: false,
        mergeable: Some(true),
        mergeable_state: Some("clean".to_string()),
        html_url: "https://github.com/acme/demo/pull/42".to_string(),
        user_login: "alice".to_string(),
        head_ref: "feat/scheduler".to_string(),
        head_sha: sha.to_string(),
        base_ref: "main".to_string(),
        base_sha: sha.to_string(),
        additions: 3,
        deletions: 1,
        changed_files: 1,
        updated_at: "2026-12-06T17:00:00Z".to_string(),
    };
    cache::put(
        &key_for_pull(CacheScope::Public, "acme", "demo", 42),
        &pull,
        Duration::from_secs(60),
    )
    .await
    .unwrap();

    let files = vec![GitHubPullFile {
        filename: "src/lib.rs".to_string(),
        status: "modified".to_string(),
        additions: 3,
        deletions: 1,
        changes: 4,
        patch: Some("@@ -1,1 +1,2 @@\n-old\n+new".to_string()),
        previous_filename: None,
    }];
    cache::put(
        &key_for_pull_files(CacheScope::Public, "acme", "demo", 42, sha),
        &files,
        Duration::from_secs(60),
    )
    .await
    .unwrap();

    app.get("/acme/demo/pull/42").await.assert_ok();
}
