use app::models::{Repository, User};
use laravel::auth::social::Token;
use laravel::http::client::{self, Request};
use laravel::model::{create, update};
use laravel::testing::prelude::*;
use serde_json::json;

const HEAD: &str = "1111111111111111111111111111111111111111";

async fn signed_in_user() -> laravel::Result<User> {
    let mut user = User::factory().create().await?;
    update!(user {
        github_token: Some(Token {
            access: "ghu_user".to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await?;
    Ok(user)
}

fn repo_json() -> serde_json::Value {
    json!({
        "default_branch": "main",
        "description": "Demo repository",
        "private": false,
        "html_url": "https://github.com/acme/demo"
    })
}

fn pull_json(number: u64, head_ref: &str, base_ref: &str) -> serde_json::Value {
    json!({
        "number": number,
        "title": format!("Pull {number}"),
        "body": null,
        "state": "open",
        "draft": false,
        "html_url": format!("https://github.com/acme/demo/pull/{number}"),
        "updated_at": "2026-12-07T12:00:00Z",
        "user": { "login": "alice" },
        "head": { "ref": head_ref, "sha": HEAD },
        "base": { "ref": base_ref, "sha": HEAD }
    })
}

fn viewed_json(paths: &[&str]) -> serde_json::Value {
    let nodes: Vec<_> = paths
        .iter()
        .map(|path| json!({ "path": path, "viewerViewedState": "VIEWED" }))
        .collect();
    json!({ "data": { "repository": { "pullRequest": { "id": "PR_42", "files": { "nodes": nodes } } } } })
}

fn is_graphql_read(request: &Request) -> bool {
    request.url().ends_with("/graphql") && !request.data()["query"].as_str().unwrap_or("").contains("mutation")
}

#[laravel::test]
async fn blob_reads_only_the_config_files_its_commit_contains(app: Application) {
    let http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/git/trees/*",
            json!({
                "truncated": false,
                "tree": [
                    { "path": "pkg/.capisce/config.toml", "sha": "c1", "type": "blob" },
                    { "path": "pkg/src/deep/lib.rs", "sha": "f1", "type": "blob" },
                    { "path": "pkg/src/deep/other.rs", "sha": "f2", "type": "blob" },
                    { "path": "pkg/src", "sha": "d1", "type": "tree" }
                ]
            }),
        )
        .with(
            "api.github.com/repos/acme/demo/contents/pkg/.capisce/config.toml*",
            "[transforms]\n",
        )
        .with("api.github.com/repos/acme/demo/contents/*", "fn main() {}")
        .with("api.github.com/repos/acme/demo", repo_json());

    for path in ["pkg/src/deep/lib.rs", "pkg/src/deep/other.rs"] {
        app.get(format!("/api/github/acme/demo/blob?git_ref={HEAD}&path={path}"))
            .await
            .assert_ok()
            .assert_json_path("raw", "fn main() {}");
    }

    let contents: Vec<String> = http
        .sent()
        .iter()
        .map(|request| request.url().to_string())
        .filter(|url| url.contains("/contents/"))
        .collect();
    assert_eq!(
        contents.len(),
        3,
        "two files and one config read, no probing: {contents:?}"
    );
    assert!(
        contents
            .iter()
            .all(|url| !url.contains("/src/.capisce") && !url.contains("demo/contents/.capisce"))
    );
    assert_eq!(
        http.sent()
            .iter()
            .filter(|request| request.url().contains("/git/trees/"))
            .count(),
        1
    );
}

#[laravel::test]
async fn blob_with_a_failed_config_read_is_retried_soon(app: Application) {
    let config_reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let reads = config_reads.clone();
    let _http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/git/trees/*",
            json!({ "truncated": false, "tree": [{ "path": ".capisce/config.toml", "sha": "c1", "type": "blob" }] }),
        )
        .with(
            "api.github.com/repos/acme/demo/contents/.capisce/config.toml*",
            move |_: &Request| {
                reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                client::response().status(502)
            },
        )
        .with("api.github.com/repos/acme/demo/contents/*", "fn main() {}")
        .with("api.github.com/repos/acme/demo", repo_json());
    let url = format!("/api/github/acme/demo/blob?git_ref={HEAD}&path=src/lib.rs");

    app.get(&url).await.assert_ok().assert_json_path("raw", "fn main() {}");
    app.get(&url).await.assert_ok();
    assert_eq!(config_reads.load(std::sync::atomic::Ordering::SeqCst), 1);

    app.travel(2.minutes());
    app.get(&url).await.assert_ok();
    assert_eq!(config_reads.load(std::sync::atomic::Ordering::SeqCst), 2);
}

#[laravel::test]
async fn pull_page_reuses_viewed_state_until_the_user_marks_files(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    let http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/pulls/42/files*",
            json!([{ "filename": "src/lib.rs", "status": "modified", "additions": 1, "deletions": 0, "changes": 1, "patch": "@@ -1 +1 @@\n-a\n+b" }]),
        )
        .with("api.github.com/repos/acme/demo/pulls/42", pull_json(42, "feature", "main"))
        .with(
            "api.github.com/repos/acme/demo/pulls?*",
            json!([pull_json(42, "feature", "main"), pull_json(43, "child", "feature")]),
        )
        .with("api.github.com/repos/acme/demo", repo_json())
        .with("api.github.com/graphql", viewed_json(&["src/lib.rs"]));

    for _ in 0..2 {
        app.get("/acme/demo/pull/42")
            .acting_as(&user)
            .await
            .assert_ok()
            .assert_inertia()
            .equals("viewed_paths", json!(["src/lib.rs"]))
            .equals("pull_node_id", "PR_42")
            .equals("stack.pulls.1.number", 43);
    }
    assert_eq!(http.sent().iter().filter(|request| is_graphql_read(request)).count(), 1);

    app.post("/api/github/acme/demo/pull/42/viewed")
        .acting_as(&user)
        .json(json!({ "paths": ["src/lib.rs"], "viewed": false, "head_sha": HEAD, "pull_node_id": "PR_42" }))
        .await
        .assert_ok();
    app.get("/acme/demo/pull/42").acting_as(&user).await.assert_ok();
    assert_eq!(http.sent().iter().filter(|request| is_graphql_read(request)).count(), 2);

    Ok(())
}

#[laravel::test]
async fn merge_reload_still_refreshes_pull_and_stack(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    let _http = client::fake()
        .with("api.github.com/repos/acme/demo/pulls/42/files*", json!([]))
        .with(
            "api.github.com/repos/acme/demo/pulls/42",
            pull_json(42, "feature", "main"),
        )
        .with(
            "api.github.com/repos/acme/demo/pulls?*",
            json!([pull_json(41, "main", "trunk")]),
        )
        .with("api.github.com/repos/acme/demo", repo_json())
        .with("api.github.com/graphql", viewed_json(&[]));

    let page = app.get("/acme/demo/pull/42").acting_as(&user).await.assert_inertia();
    page.reload_only(&["pull", "stack"])
        .await
        .equals("pull.number", 42)
        .equals("stack.pulls.0.number", 41)
        .missing("files");

    Ok(())
}

#[laravel::test]
async fn repositories_page_renders_before_the_github_repository_list(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    create!(Repository {
        owner: "acme",
        name: "demo",
        default_branch: "main"
    })
    .await?;
    let _http = client::fake().with(
        "api.github.com/user/repos*",
        json!([{
            "name": "other",
            "full_name": "acme/other",
            "default_branch": "main",
            "description": null,
            "private": true,
            "updated_at": "2026-12-07T12:00:00Z",
            "owner": { "login": "acme" }
        }]),
    );

    let page = app.get("/repositories").acting_as(&user).await.assert_inertia();
    page.equals("repositories.0.name", "demo")
        .missing("github_listing")
        .deferred("default", &["github_listing"]);
    page.load_deferred_props()
        .await
        .equals("github_listing.repositories.0.full_name", "acme/other")
        .equals("github_listing.error", serde_json::Value::Null)
        .equals("github_listing.connected", true);

    Ok(())
}

#[laravel::test]
async fn pulls_page_counts_open_pulls_on_every_state_tab(app: Application) -> laravel::Result<()> {
    let user = signed_in_user().await?;
    let mut closed = pull_json(40, "old", "main");
    closed["state"] = json!("closed");
    let _http = client::fake()
        .with(
            "api.github.com/repos/acme/demo/pulls?state=open*",
            json!([pull_json(42, "feature", "main"), pull_json(43, "child", "feature")]),
        )
        .with("api.github.com/repos/acme/demo/pulls?state=closed*", json!([closed.clone()]))
        .with(
            "api.github.com/repos/acme/demo/pulls?state=all*",
            json!([pull_json(42, "feature", "main"), closed]),
        )
        .with("api.github.com/repos/acme/demo", repo_json());

    for (state, listed, open) in [("open", 2, 2), ("closed", 1, 2), ("all", 2, 1)] {
        app.get(format!("/acme/demo/pulls?state={state}"))
            .acting_as(&user)
            .await
            .assert_ok()
            .assert_inertia()
            .equals("open_count", open)
            .has_count("pulls", listed);
    }

    Ok(())
}
