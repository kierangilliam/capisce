mod support;

use laravel::http::Method;
use laravel::http::client::Request;
use laravel::testing::prelude::*;
use support::fake_github::{FakeGitHub, FakePull, sent, sha, user_with_github_token};

const STATE_URL: &str = "/api/github/acme/merging/pull/7/state";

fn single_pull() -> FakeGitHub {
    FakeGitHub::new(vec![FakePull::new(7, "feat/ship", "main", sha('3'))])
}

#[laravel::test]
async fn closes_an_open_pull_request(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    let http = github.install();

    let body = app
        .patch(STATE_URL)
        .acting_as(&user)
        .json(json!({ "state": "closed" }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["state"], json!("closed"));
    http.assert_sent(|request: &Request| {
        request.method() == Method::PATCH
            && request.url().ends_with("/repos/acme/merging/pulls/7")
            && request.data()["state"] == "closed"
    });
    assert_eq!(github.pull(7).state, "closed");
}

#[laravel::test]
async fn reopens_a_closed_pull_request(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    github.edit(7, |pull| pull.state = "closed".to_string());
    let http = github.install();

    app.patch(STATE_URL)
        .acting_as(&user)
        .json(json!({ "state": "open" }))
        .await
        .assert_ok();

    http.assert_sent(|request: &Request| request.method() == Method::PATCH && request.data()["state"] == "open");

    assert_eq!(github.pull(7).state, "open");
}

#[laravel::test]
async fn refuses_to_reopen_a_merged_pull_request(app: Application) {
    let user = user_with_github_token().await;
    let github = single_pull();
    github.edit(7, |pull| {
        pull.state = "closed".to_string();
        pull.merged = true;
    });
    let http = github.install();

    app.patch(STATE_URL)
        .acting_as(&user)
        .json(json!({ "state": "open" }))
        .await
        .assert_status(422);

    assert!(!sent(&http, Method::PATCH, "/pulls/7"));
}

#[laravel::test]
async fn rejects_unknown_states(app: Application) {
    let user = user_with_github_token().await;
    let _http = single_pull().install();

    app.patch(STATE_URL)
        .acting_as(&user)
        .json(json!({ "state": "draft" }))
        .await
        .assert_status(422);
}

#[laravel::test]
async fn requires_sign_in(app: Application) {
    let _http = single_pull().install();

    app.patch(STATE_URL)
        .json(json!({ "state": "closed" }))
        .await
        .assert_status(401);
}
