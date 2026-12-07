use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use app::models::{BranchRead, PrFileReview, Repository, User};
use app::services::github_cache::{self, CacheScope};
use laravel::auth::social::Token;
use laravel::cache;
use laravel::http::client::{self, Request};
use laravel::model::{create, update};
use laravel::testing::prelude::*;
use serde_json::json;

const SHA: &str = "1111111111111111111111111111111111111111";

async fn signed_in_user() -> laravel::Result<User> {
    let mut user = User::factory().create().await?;
    update!(user {
        github_token: Some(Token {
            access: "test-user-token".to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await?;
    Ok(user)
}

fn repository_json() -> serde_json::Value {
    json!({"default_branch":"main", "private":true, "allow_merge_commit":true, "allow_squash_merge":false, "allow_rebase_merge":false, "description":null, "html_url":"https://github.com/acme/demo"})
}

fn pull_json() -> serde_json::Value {
    json!({
        "number":42, "title":"Review me", "body":null, "state":"open", "draft":false,
        "html_url":"https://github.com/acme/demo/pull/42", "updated_at":"2026-12-07T12:00:00Z",
        "user":{"login":"alice"}, "head":{"ref":"feature", "sha":SHA}, "base":{"ref":"main", "sha":SHA}
    })
}

#[laravel::test]
async fn pr_content_loads_before_review_state_without_reloading_files(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    let other = signed_in_user().await?;
    let repository = create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    for (uid, path, sha) in [
        (user.id, "local.rs", SHA),
        (other.id, "other-user.rs", SHA),
        (user.id, "old-head.rs", "old-sha"),
    ] {
        create!(PrFileReview {
            repository_id: repository.id,
            user_id: uid,
            pull_number: 42,
            path,
            viewed_sha: sha
        })
        .await?;
    }
    let graphql_calls = Arc::new(AtomicUsize::new(0));
    let calls = graphql_calls.clone();
    let file_calls = Arc::new(AtomicUsize::new(0));
    let files = file_calls.clone();
    let http = client::fake()
        .with("api.github.com/repos/acme/demo/pulls/42/files*", move |_: &Request| {
            files.fetch_add(1, Ordering::SeqCst);
            client::response().json(json!([{"filename":"local.rs", "status":"modified", "additions":1, "deletions":0, "changes":1, "patch":"@@ -1 +1 @@\n-old\n+new"}]))
        })
        .with("api.github.com/repos/acme/demo/pulls/42", pull_json())
        .with("api.github.com/repos/acme/demo/pulls?*", {
            let mut child = pull_json();
            child["number"] = json!(43);
            child["head"]["ref"] = json!("child");
            child["base"]["ref"] = json!("feature");
            json!([child])
        })
        .with("api.github.com/repos/acme/demo", repository_json())
        .with("api.github.com/graphql", move |_: &Request| {
            calls.fetch_add(1, Ordering::SeqCst);
            client::response().json(json!({"data":{"repository":{"pullRequest":{"id":"PR_demo", "files":{"nodes":[{"path":"remote.rs","viewerViewedState":"VIEWED"}]}}}}}))
        });
    let page = app
        .get("/acme/demo/pull/42")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia();
    page.component("Repositories/PullShow")
        .equals("content.pull.number", 42)
        .has_count("content.files", 1)
        .equals("content.merge_methods", json!(["merge"]))
        .equals("content.stack.position", 1)
        .has_count("content.stack.pulls", 2)
        .missing("review_state")
        .deferred("review-state", &["review_state"]);
    assert_eq!(graphql_calls.load(Ordering::SeqCst), 0);
    assert_eq!(file_calls.load(Ordering::SeqCst), 1);
    // An expired file-list cache must not cause hydration to load the file list again.
    cache::forget(&github_cache::key_for_pull_files(
        CacheScope::User(user.id),
        "acme",
        "demo",
        42,
        SHA,
    ))
    .await?;
    page.load_deferred_props()
        .await
        .missing("content")
        .equals("review_state.pull_node_id", "PR_demo")
        .equals("review_state.github_unavailable", false)
        .has_count("review_state.viewed_paths", 2)
        .contains("review_state.viewed_paths", "local.rs")
        .contains("review_state.viewed_paths", "remote.rs")
        .equals(
            "review_state.changed_since_viewed_shas",
            json!({"old-head.rs":"old-sha"}),
        );
    assert_eq!(graphql_calls.load(Ordering::SeqCst), 1);
    assert_eq!(file_calls.load(Ordering::SeqCst), 1);
    http.assert_sent_count(5);
    Ok(())
}

#[laravel::test]
async fn repository_read_state_is_deferred_without_reloading_the_tree(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    let other = signed_in_user().await?;
    let repository = create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    for (uid, branch, path) in [
        (user.id, "main", "read.rs"),
        (other.id, "main", "other.rs"),
        (user.id, "feature", "branch.rs"),
    ] {
        create!(BranchRead {
            repository_id: repository.id,
            user_id: uid,
            branch,
            path,
            content_hash: SHA,
            read_at: laravel::now()
        })
        .await?;
    }
    let tree_calls = Arc::new(AtomicUsize::new(0));
    let calls = tree_calls.clone();
    let http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/git/ref/heads/main",
            json!({"object":{"sha":SHA}}),
        )
        .with("api.github.com/repos/acme/demo/git/trees/*", move |_: &Request| {
            calls.fetch_add(1, Ordering::SeqCst);
            client::response().json(json!({"tree":[{"path":"read.rs","sha":SHA,"type":"blob"}]}))
        })
        .with("api.github.com/repos/acme/demo/pulls?*", json!([]))
        .with("api.github.com/repos/acme/demo", repository_json());
    let page = app
        .get("/acme/demo")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia();
    page.component("Repositories/Show")
        .equals("content.head_sha", SHA)
        .equals("content.file_tree.files.0.path", "read.rs")
        .missing("read_marks")
        .deferred("read-state", &["read_marks"]);
    cache::forget(&github_cache::key_for_tree(
        CacheScope::User(user.id),
        "acme",
        "demo",
        SHA,
    ))
    .await?;
    page.load_deferred_props()
        .await
        .missing("content")
        .has_count("read_marks", 1)
        .equals("read_marks.0.path", "read.rs");
    assert_eq!(tree_calls.load(Ordering::SeqCst), 1);
    http.assert_sent_count(3);
    Ok(())
}

#[laravel::test]
async fn github_review_failure_preserves_local_review_state(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    let repository = create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    create!(PrFileReview {
        repository_id: repository.id,
        user_id: user.id,
        pull_number: 42,
        path: "local.rs",
        viewed_sha: SHA
    })
    .await?;
    let http = client::fake()
        .with("api.github.com/repos/acme/demo/pulls/42/files*", json!([]))
        .with("api.github.com/repos/acme/demo/pulls/42", pull_json())
        .with("api.github.com/repos/acme/demo/pulls?*", json!([]))
        .with("api.github.com/repos/acme/demo", repository_json())
        .with("api.github.com/graphql", 503);
    let page = app
        .get("/acme/demo/pull/42")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia();
    page.load_deferred_props()
        .await
        .equals("review_state.github_unavailable", true)
        .contains("review_state.viewed_paths", "local.rs");
    http.assert_sent_count(5);
    Ok(())
}

#[laravel::test]
async fn guests_receive_content_without_an_extra_review_request(app: Application) {
    let http = client::fake()
        .with("api.github.com/repos/acme/demo/pulls/42/files*", json!([]))
        .with("api.github.com/repos/acme/demo/pulls/42", pull_json())
        .with(
            "api.github.com/repos/acme/demo",
            json!({"default_branch":"main", "private":false, "html_url":"https://github.com/acme/demo"}),
        );
    app.get("/acme/demo/pull/42")
        .await
        .assert_ok()
        .assert_inertia()
        .has("content.pull")
        .has_count("review_state.viewed_paths", 0);
    http.assert_sent_count(4);
}

#[laravel::test]
async fn tracked_repositories_load_before_the_github_picker(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    let http = client::fake().with(
        "api.github.com/user/repos*",
        json!([{
            "name":"demo", "full_name":"acme/demo", "default_branch":"main",
            "description":null, "private":true, "updated_at":"2026-12-07T12:00:00Z",
            "owner":{"login":"acme"}
        }]),
    );
    let page = app
        .get("/repositories")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia();
    page.component("Repositories/Index")
        .equals("repositories.0.name", "demo")
        .missing("github_listing")
        .deferred("github-repositories", &["github_listing"]);
    http.assert_sent_count(0);
    page.load_deferred_props()
        .await
        .missing("repositories")
        .equals("github_listing.repositories.0.full_name", "acme/demo")
        .equals("github_listing.connected", true)
        .equals("github_listing.error", serde_json::Value::Null);
    http.assert_sent_count(1);
    cache::forget(&github_cache::key_for_user_repositories(user.id)).await?;
    page.reload_only(&["repositories"])
        .await
        .has_count("repositories", 1)
        .missing("github_listing");
    http.assert_sent_count(1);
    Ok(())
}

#[laravel::test]
async fn github_picker_failure_does_not_block_tracked_repositories(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    let http = client::fake().with("api.github.com/user/repos*", 503);
    let page = app
        .get("/repositories")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia();
    page.has_count("repositories", 1).missing("github_listing");
    http.assert_sent_count(0);
    page.load_deferred_props()
        .await
        .has("github_listing.error")
        .has_count("github_listing.repositories", 0);
    http.assert_sent_count(1);
    Ok(())
}
