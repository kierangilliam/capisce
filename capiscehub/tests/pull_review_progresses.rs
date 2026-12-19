#[allow(dead_code)]
mod support;

use laravel::testing::prelude::*;
use support::fake_github::{FakeGitHub, FakePull, sha};

fn changes(files: &[&str]) -> Vec<(String, String)> {
    files
        .iter()
        .map(|path| ((*path).to_string(), "modified".to_string()))
        .collect()
}

#[laravel::test]
async fn counts_files_and_the_ones_that_start_viewed(app: Application) {
    let mut pull = FakePull::new(7, "feat/ship", "main", sha('3'));
    pull.files = changes(&["src/lib.rs", "src/main.rs", "Cargo.lock"]);
    let github = FakeGitHub::new(vec![pull]);
    let _http = github.install();

    let body = app
        .get("/api/github/acme/merging/pull/7/review-progress")
        .await
        .assert_ok()
        .json();

    assert_eq!(body["head_sha"], json!(sha('3')));
    assert_eq!(body["changed_files"], json!(3));
    assert_eq!(body["viewed_paths"], json!(["Cargo.lock"]));
    assert_eq!(body["mergeable"], json!(true));
}

#[laravel::test]
async fn reports_conflicts_with_the_base(app: Application) {
    let mut pull = FakePull::new(7, "feat/ship", "main", sha('3'));
    pull.mergeable = Some(false);
    pull.mergeable_state = "dirty".to_string();
    let github = FakeGitHub::new(vec![pull]);
    let _http = github.install();

    let body = app
        .get("/api/github/acme/merging/pull/7/review-progress")
        .await
        .assert_ok()
        .json();

    assert_eq!(body["mergeable"], json!(false));
    assert_eq!(body["mergeable_state"], json!("dirty"));
}

#[laravel::test]
async fn a_missing_pull_request_is_not_found(app: Application) {
    let github = FakeGitHub::new(vec![FakePull::new(7, "feat/ship", "main", sha('3'))]);
    let _http = github.install();

    app.get("/api/github/acme/merging/pull/99/review-progress")
        .await
        .assert_not_found();
}
