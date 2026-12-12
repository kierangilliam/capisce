#[allow(dead_code)]
mod support;

use laravel::testing::prelude::*;
use support::fake_github::{FakeGitHub, FakePull, sha};

#[laravel::test]
async fn previews_a_pull_request_from_the_list(app: Application) {
    let github = FakeGitHub::new(vec![FakePull::new(7, "feat/ship", "main", sha('3'))]);
    let _http = github.install();

    let body = app
        .get("/api/github/acme/merging/pull/7/preview")
        .await
        .assert_ok()
        .json();

    assert_eq!(body["number"], json!(7));
    assert_eq!(body["title"], json!("Pull 7"));
    assert_eq!(body["user_login"], json!("alice"));
    assert_eq!(body["changed_files"], json!(1));
}

#[laravel::test]
async fn previewing_a_missing_pull_request_is_not_found(app: Application) {
    let github = FakeGitHub::new(vec![FakePull::new(7, "feat/ship", "main", sha('3'))]);
    let _http = github.install();

    app.get("/api/github/acme/merging/pull/99/preview").await.assert_not_found();
}
