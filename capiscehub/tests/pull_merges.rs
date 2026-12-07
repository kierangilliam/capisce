use std::time::Duration;

use app::models::User;
use app::services::github_cache::{CacheScope, key_for_pull};
use app::services::github_client::GitHubPullDetail;
use laravel::auth::social::Token;
use laravel::cache;
use laravel::http::Method;
use laravel::http::client::{self, Request};
use laravel::model::update;
use laravel::testing::prelude::*;

const HEAD_SHA: &str = "3333333333333333333333333333333333333333";

async fn user_with_github_token() -> User {
    let mut user = User::factory().create().await.unwrap();
    update!(user {
        github_token: Some(Token {
            access: "ghu_valid".to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await
    .unwrap();
    user
}

fn cached_pull() -> GitHubPullDetail {
    GitHubPullDetail {
        number: 7,
        title: "Ship it".to_string(),
        body: None,
        state: "open".to_string(),
        draft: false,
        merged: false,
        mergeable: Some(true),
        mergeable_state: Some("clean".to_string()),
        html_url: "https://github.com/acme/merging/pull/7".to_string(),
        user_login: "alice".to_string(),
        head_ref: "feat/ship".to_string(),
        head_sha: HEAD_SHA.to_string(),
        base_ref: "main".to_string(),
        base_sha: HEAD_SHA.to_string(),
        additions: 1,
        deletions: 0,
        changed_files: 1,
        updated_at: "2026-12-07T12:00:00Z".to_string(),
    }
}

#[laravel::test]
async fn merges_pull_request_with_expected_head_sha_and_forgets_cached_pull(app: Application) {
    let user = user_with_github_token().await;
    let key = key_for_pull(CacheScope::Public, "acme", "merging", 7);
    cache::put(&key, &cached_pull(), Duration::from_secs(60)).await.unwrap();

    let http = client::fake().with(
        "api.github.com/repos/acme/merging/pulls/7/merge",
        json!({ "sha": "4444444444444444444444444444444444444444", "merged": true, "message": "Pull Request successfully merged" }),
    );

    let body = app
        .post("/api/github/acme/merging/pull/7/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "squash", "sha": HEAD_SHA }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["merged"], json!(true));
    assert_eq!(body["sha"], json!("4444444444444444444444444444444444444444"));
    http.assert_sent(|request: &Request| {
        request.method() == Method::PUT
            && request.url().ends_with("/repos/acme/merging/pulls/7/merge")
            && request.has_header("authorization", "Bearer ghu_valid")
            && request.data()["merge_method"] == "squash"
            && request.data()["sha"] == HEAD_SHA
    });
    assert!(cache::get::<GitHubPullDetail>(&key).await.unwrap().is_none());
}

#[laravel::test]
async fn reports_head_changed_when_github_rejects_stale_sha(app: Application) {
    let user = user_with_github_token().await;
    let _http = client::fake().with(
        "api.github.com/repos/acme/merging/pulls/7/merge",
        client::response()
            .status(409)
            .json(json!({ "message": "Head branch was modified. Review and try the merge again." })),
    );

    let body = app
        .post("/api/github/acme/merging/pull/7/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": HEAD_SHA }))
        .await
        .assert_status(409)
        .json();

    assert!(body["message"].as_str().unwrap().contains("head branch changed"));
}

#[laravel::test]
async fn reports_github_reason_when_pull_is_not_mergeable(app: Application) {
    let user = user_with_github_token().await;
    let _http = client::fake().with(
        "api.github.com/repos/acme/merging/pulls/7/merge",
        client::response()
            .status(405)
            .json(json!({ "message": "Pull Request is not mergeable" })),
    );

    let body = app
        .post("/api/github/acme/merging/pull/7/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": HEAD_SHA }))
        .await
        .assert_status(422)
        .json();

    assert_eq!(
        body["message"].as_str(),
        Some("This pull request can't be merged: Pull Request is not mergeable")
    );
}

#[laravel::test]
async fn reports_missing_permission_when_github_forbids_merge(app: Application) {
    let user = user_with_github_token().await;
    let _http = client::fake().with(
        "api.github.com/repos/acme/merging/pulls/7/merge",
        client::response()
            .status(403)
            .json(json!({ "message": "Resource not accessible by integration" })),
    );

    app.post("/api/github/acme/merging/pull/7/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "rebase", "sha": HEAD_SHA }))
        .await
        .assert_status(403);
}

#[laravel::test]
async fn rejects_unknown_merge_method(app: Application) {
    let user = user_with_github_token().await;
    let http = client::fake();

    app.post("/api/github/acme/merging/pull/7/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "octopus", "sha": HEAD_SHA }))
        .await
        .assert_status(422);

    http.assert_nothing_sent();
}

#[laravel::test]
async fn requires_connected_github_account_to_merge(app: Application) {
    let user = User::factory().create().await.unwrap();
    let http = client::fake();

    app.post("/api/github/acme/merging/pull/7/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": HEAD_SHA }))
        .await
        .assert_status(403);

    http.assert_nothing_sent();
}
