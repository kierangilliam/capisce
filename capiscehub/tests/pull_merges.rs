mod support;

use std::time::Duration;

use app::models::User;
use app::services::github_cache::{CacheScope, key_for_pull};
use app::services::github_client::GitHubPullDetail;
use laravel::cache;
use laravel::http::Method;
use laravel::http::client::{self, Request};
use laravel::testing::prelude::*;
use support::fake_github::{FakeGitHub, FakePull, branch, sent, sha, user_with_github_token};

const MERGE_URL: &str = "/api/github/acme/merging/pull/7/merge";

fn single_pull() -> FakeGitHub {
    FakeGitHub::new(vec![FakePull::new(7, "feat/ship", "main", sha('3'))])
}

fn cached_pull() -> GitHubPullDetail {
    GitHubPullDetail {
        number: 7,
        title: "Ship it".to_string(),
        body: None,
        body_html: None,
        state: "open".to_string(),
        draft: false,
        merged: false,
        mergeable: Some(true),
        mergeable_state: Some("clean".to_string()),
        html_url: "https://github.com/acme/merging/pull/7".to_string(),
        user_login: "alice".to_string(),
        head_ref: "feat/ship".to_string(),
        head_sha: sha('3'),
        base_ref: "main".to_string(),
        base_sha: sha('3'),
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
    let github = single_pull();
    let http = github.install();

    let body = app
        .post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "squash", "sha": sha('3'), "base_ref": "main" }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["merged"], json!(true));
    assert_eq!(body["status"], json!("merged"));
    assert_eq!(body["sha"], json!(sha('m')));
    http.assert_sent(|request: &Request| {
        request.method() == Method::PUT
            && request.url().ends_with("/repos/acme/merging/pulls/7/merge")
            && request.has_header("authorization", "Bearer ghu_valid")
            && request.data()["merge_method"] == "squash"
            && request.data()["sha"] == sha('3')
    });
    assert!(github.pull(7).merged);
    assert!(cache::get::<GitHubPullDetail>(&key).await.unwrap().is_none());
}

/// After GitHub's "Merge stack" lands the PRs below, it rebases the next one, so the head the page
/// showed (and may still have cached) is gone. We must notice before asking GitHub to merge.
#[laravel::test]
async fn refuses_to_merge_a_head_github_rebased_since_the_page_loaded(app: Application) {
    let user = user_with_github_token().await;
    let key = key_for_pull(CacheScope::Public, "acme", "merging", 7);
    cache::put(&key, &cached_pull(), Duration::from_secs(60)).await.unwrap();
    let github = single_pull();
    github.edit(7, |pull| pull.head_sha = sha('9'));
    let http = github.install();

    let body = app
        .post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('3') }))
        .await
        .assert_status(409)
        .json();

    assert!(body["message"].as_str().unwrap().contains("rebased"));
    assert!(!sent(&http, Method::PUT, "/pulls/7/merge"));
    assert!(cache::get::<GitHubPullDetail>(&key).await.unwrap().is_none());
}

#[laravel::test]
async fn refuses_to_merge_into_a_base_github_retargeted_since_the_page_loaded(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    let http = github.install();

    let body = app
        .post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('3'), "base_ref": "feat/five" }))
        .await
        .assert_status(409)
        .json();

    assert!(body["message"].as_str().unwrap().contains("now targets main"));
    assert!(!sent(&http, Method::PUT, "/pulls/7/merge"));
}

/// The 6/7 case: GitHub merged 1–5 as a native stack; 6 is now the bottom of what's left. GitHub's
/// synchronous merge endpoint refuses stacked pull requests, so we must use the async one.
#[laravel::test]
async fn merges_the_bottom_of_a_native_stack_through_the_async_endpoint(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(7).with_native_stack((1..=7).collect());
    for number in 1..=5 {
        github.edit(number, |pull| pull.merged = true);
    }
    github.edit(6, |pull| pull.base_ref = "main".to_string());
    let http = github.install();

    let body = app
        .post("/api/github/acme/merging/pull/6/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "squash", "sha": sha('f'), "base_ref": "main" }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["merged"], json!(true));
    assert!(sent(&http, Method::PUT, "/pulls/6/merge-async"));
    assert!(!sent(&http, Method::PUT, "/pulls/6/merge"));
    assert!(github.pull(6).merged);
    assert!(!github.pull(7).merged);
}

#[laravel::test]
async fn falls_back_to_the_async_endpoint_when_github_refuses_a_stacked_merge(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(2).with_native_stack(vec![1, 2]);
    github.state.lock().unwrap().stacks_api_missing = true;
    let http = github.install();

    app.post("/api/github/acme/merging/pull/1/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('a') }))
        .await
        .assert_ok();

    assert!(sent(&http, Method::PUT, "/pulls/1/merge"));
    assert!(sent(&http, Method::PUT, "/pulls/1/merge-async"));
    assert!(github.pull(1).merged);
}

#[laravel::test]
async fn waits_for_githubs_async_merge_to_finish(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(2).with_native_stack(vec![1, 2]);
    github.state.lock().unwrap().async_pending_polls = 1;
    let http = github.install();

    let body = app
        .post("/api/github/acme/merging/pull/1/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('a') }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["status"], json!("merged"));
    assert!(sent(&http, Method::GET, "/pulls/1/merge-async/merge-uuid"));
}

#[laravel::test]
async fn points_to_merge_stack_when_unmerged_pulls_sit_below_in_a_native_stack(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3).with_native_stack(vec![1, 2, 3]);
    let http = github.install();

    let body = app
        .post("/api/github/acme/merging/pull/3/merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('c'), "base_ref": branch(2) }))
        .await
        .assert_status(422)
        .json();

    let message = body["message"].as_str().unwrap();
    assert!(message.contains("#1, #2"));
    assert!(message.contains("Merge stack up to here"));
    assert!(!sent(&http, Method::PUT, "/pulls/3/merge-async"));
}

#[laravel::test]
async fn explains_that_github_is_still_checking_mergeability(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    github.edit(7, |pull| {
        pull.mergeable = None;
        pull.merge_rejection = Some((405, "Pull Request is not mergeable".to_string()));
    });
    let _http = github.install();

    let body = app
        .post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('3') }))
        .await
        .assert_status(422)
        .json();

    assert!(body["message"].as_str().unwrap().contains("still checking"));
}

#[laravel::test]
async fn reports_github_reason_when_pull_is_not_mergeable(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    github.edit(7, |pull| pull.merge_rejection = Some((405, "Pull Request is not mergeable".to_string())));
    let _http = github.install();

    let body = app
        .post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('3') }))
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
    let github = single_pull();
    github.edit(7, |pull| pull.merge_rejection = Some((403, "Resource not accessible by integration".to_string())));
    let _http = github.install();

    app.post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "rebase", "sha": sha('3') }))
        .await
        .assert_status(403);
}

#[laravel::test]
async fn reports_already_merged_pull_requests_as_merged(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    github.edit(7, |pull| pull.merged = true);
    let http = github.install();

    let body = app
        .post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('3') }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["merged"], json!(true));
    assert!(!sent(&http, Method::PUT, "/pulls/7/merge"));
}

#[laravel::test]
async fn merge_state_reports_fresh_head_base_and_stack(app: Application) {
    let user = user_with_github_token().await;
    let key = key_for_pull(CacheScope::Public, "acme", "merging", 2);
    cache::put(&key, &cached_pull(), Duration::from_secs(60)).await.unwrap();
    let github = FakeGitHub::chain(3);
    github.edit(1, |pull| pull.merged = true);
    github.edit(2, |pull| pull.base_ref = "main".to_string());
    let _http = github.install();

    let body = app
        .get("/api/github/acme/merging/pull/2/merge")
        .acting_as(&user)
        .await
        .assert_ok()
        .json();

    assert_eq!(body["head_sha"], json!(sha('b')));
    assert_eq!(body["base_ref"], json!("main"));
    assert_eq!(body["stack"]["position"], json!(1));
    assert_eq!(body["stack"]["pulls"].as_array().unwrap().len(), 2);
    assert!(cache::get::<GitHubPullDetail>(&key).await.unwrap().is_none());
}

/// A failed listing says nothing about the stack, so the page must keep the one it shows rather than
/// treat the pull request as no longer stacked.
#[laravel::test]
async fn merge_state_leaves_out_the_stack_when_github_cannot_list_pulls(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3);
    github.state.lock().unwrap().list_pulls_fails = true;
    let _http = github.install();

    let body = app
        .get("/api/github/acme/merging/pull/2/merge")
        .acting_as(&user)
        .await
        .assert_ok()
        .json();

    assert_eq!(body["number"], json!(2));
    assert!(body.get("stack").is_none());
}

#[laravel::test]
async fn rejects_unknown_merge_method(app: Application) {
    let user = user_with_github_token().await;
    let http = client::fake();

    app.post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "octopus", "sha": sha('3') }))
        .await
        .assert_status(422);

    http.assert_nothing_sent();
}

#[laravel::test]
async fn requires_connected_github_account_to_merge(app: Application) {
    let user = User::factory().create().await.unwrap();
    let http = client::fake();

    app.post(MERGE_URL)
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "sha": sha('3') }))
        .await
        .assert_status(403);

    http.assert_nothing_sent();
}
