//! A private repository is served only to a user whose own GitHub token can read it, never through
//! a signed-out or unlinked session, even when a local GITHUB_PUBLIC_TOKEN could read it.

use app::models::{Repository, User};
use laravel::auth::social::Token;
use laravel::http::client::{self, HttpFake, Request};
use laravel::model::{create, update};
use laravel::testing::prelude::*;
use serde_json::json;

const HEAD: &str = "1111111111111111111111111111111111111111";
const SECRET: &str = "fn secret() {}";

fn repo_json(private: bool) -> serde_json::Value {
    json!({
        "default_branch": "main",
        "description": "Secret repository",
        "private": private,
        "html_url": "https://github.com/acme/secret"
    })
}

async fn user_with_token(access: &str) -> laravel::Result<User> {
    let mut user = User::factory().create().await?;
    update!(user {
        github_token: Some(Token {
            access: access.to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await?;
    Ok(user)
}

/// GitHub as the public token sees it: it can read the private repository.
fn github_with_private_repo() -> HttpFake {
    client::fake()
        .with(
            "api.github.com/repos/acme/secret/git/trees/*",
            json!({ "truncated": false, "tree": [{ "path": "src/lib.rs", "sha": "f1", "type": "blob" }] }),
        )
        .with("api.github.com/repos/acme/secret/pulls/1", 404)
        .with("api.github.com/repos/acme/secret/contents/*", SECRET)
        .with("api.github.com/repos/acme/secret", repo_json(true))
}

fn read_contents(http: &HttpFake) -> bool {
    http.sent()
        .iter()
        .any(|request| request.url().contains("/contents/") || request.url().contains("/git/trees/"))
}

#[laravel::test]
async fn signed_out_reader_cannot_read_a_private_repository(app: Application) {
    let http = github_with_private_repo();

    app.get(format!("/api/github/acme/secret/blob?git_ref={HEAD}&path=src/lib.rs"))
        .await
        .assert_status(404);
    app.get(format!("/api/github/acme/secret/raw?git_ref={HEAD}&path=src/lib.rs"))
        .await
        .assert_status(404);
    app.get(format!("/api/github/acme/secret/tree?git_ref={HEAD}"))
        .await
        .assert_status(404);
    app.get("/acme/secret").await.assert_status(404);

    assert!(!read_contents(&http), "no file of the private repository was read");
}

#[laravel::test]
async fn user_without_linked_github_cannot_read_a_private_repository(app: Application) -> laravel::Result<()> {
    let user = User::factory().create().await?;
    let http = github_with_private_repo();

    app.get(format!("/api/github/acme/secret/blob?git_ref={HEAD}&path=src/lib.rs"))
        .acting_as(&user)
        .await
        .assert_status(404);
    app.get("/api/github/acme/secret/pull/1/merge")
        .acting_as(&user)
        .await
        .assert_status(404);
    app.post("/api/repositories")
        .acting_as(&user)
        .json(json!({ "owner": "acme", "name": "secret" }))
        .await
        .assert_status(422);

    assert!(!read_contents(&http));
    assert!(
        !http.sent().iter().any(|request| request.url().contains("/pulls")),
        "the merge state of a private pull request was not read"
    );
    Ok(())
}

#[laravel::test]
async fn own_token_reads_a_private_repository_without_sharing_it(app: Application) -> laravel::Result<()> {
    let user = user_with_token("ghu_owner").await?;
    let _http = github_with_private_repo();
    let url = format!("/api/github/acme/secret/blob?git_ref={HEAD}&path=src/lib.rs");

    app.get(&url)
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json_path("raw", SECRET);
    app.get(&url).await.assert_status(404);
    app.get(format!("/api/github/acme/secret/tree?git_ref={HEAD}"))
        .await
        .assert_status(404);
    Ok(())
}

#[laravel::test]
async fn tracked_repository_is_hidden_when_github_does_not_show_it(app: Application) -> laravel::Result<()> {
    create!(Repository {
        owner: "acme".to_string(),
        name: "secret".to_string(),
        default_branch: "main".to_string(),
    })
    .await?;
    let _http = client::fake().with("api.github.com/repos/acme/secret", 404);

    app.get("/acme/secret").await.assert_status(404);
    app.get("/acme/secret/pulls").await.assert_status(404);
    Ok(())
}

#[laravel::test]
async fn a_revoked_token_does_not_fall_back_to_the_public_token_for_a_private_repository(
    app: Application,
) -> laravel::Result<()> {
    let user = user_with_token("ghu_revoked").await?;
    let revoked = |request: &Request| request.has_header("authorization", "Bearer ghu_revoked");
    let _http = client::fake()
        .with(
            "api.github.com/repos/acme/secret/git/trees/*",
            json!({ "truncated": false, "tree": [{ "path": "src/lib.rs", "sha": "f1", "type": "blob" }] }),
        )
        .with(
            "api.github.com/repos/acme/secret/contents/*",
            move |request: &Request| {
                if revoked(request) {
                    client::response().status(401)
                } else {
                    client::response().status(200).body(SECRET)
                }
            },
        )
        .with("api.github.com/repos/acme/secret", repo_json(true));

    let response = app
        .get(format!("/api/github/acme/secret/raw?git_ref={HEAD}&path=src/lib.rs"))
        .acting_as(&user)
        .await;
    assert_ne!(response.status(), 200);
    assert!(!response.text().contains(SECRET));
    Ok(())
}

#[laravel::test]
async fn the_repository_list_shows_only_repositories_github_shows_the_user(app: Application) -> laravel::Result<()> {
    let user = user_with_token("ghu_outsider").await?;
    for name in ["secret", "open"] {
        create!(Repository {
            owner: "acme",
            name,
            default_branch: "main"
        })
        .await?;
    }
    let _http = client::fake()
        .with("api.github.com/user/repos*", json!([]))
        .with("api.github.com/repos/acme/secret", 404)
        .with("api.github.com/repos/acme/open", repo_json(false));

    app.get("/repositories")
        .acting_as(&user)
        .await
        .assert_inertia()
        .has_count("repositories", 1)
        .equals("repositories.0.name", "open");
    Ok(())
}

async fn tracked_secret() -> laravel::Result<Repository> {
    create!(Repository {
        owner: "acme",
        name: "secret",
        default_branch: "main"
    })
    .await
}

fn repo_with_push(push: bool) -> serde_json::Value {
    let mut repo = repo_json(false);
    repo["permissions"] = json!({ "admin": false, "push": push, "pull": true });
    repo
}

#[laravel::test]
async fn only_people_who_can_push_change_or_remove_a_tracked_repository(app: Application) -> laravel::Result<()> {
    let reader = user_with_token("ghu_reader").await?;
    let maintainer = user_with_token("ghu_maintainer").await?;
    let repository = tracked_secret().await?;
    let _http = client::fake().with("api.github.com/repos/acme/secret", |request: &Request| {
        let push = request.has_header("authorization", "Bearer ghu_maintainer");
        client::response().status(200).json(repo_with_push(push))
    });
    let settings = json!({ "default_branch": "evil", "viewed_globs": [] });

    app.put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&reader)
        .json(settings.clone())
        .await
        .assert_status(403);
    app.delete(format!("/api/repositories/{}", repository.id))
        .acting_as(&reader)
        .await
        .assert_status(403);
    let unchanged = Repository::find_or_fail(repository.id).await?;
    assert_eq!(unchanged.default_branch, "main");

    app.put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&maintainer)
        .json(settings)
        .await
        .assert_ok();
    app.delete(format!("/api/repositories/{}", repository.id))
        .acting_as(&maintainer)
        .await
        .assert_no_content();
    Ok(())
}

#[laravel::test]
async fn a_user_without_linked_github_cannot_remove_a_tracked_repository(app: Application) -> laravel::Result<()> {
    let user = User::factory().create().await?;
    let repository = tracked_secret().await?;
    let _http = client::fake().with("api.github.com/repos/acme/secret", repo_with_push(true));

    app.delete(format!("/api/repositories/{}", repository.id))
        .acting_as(&user)
        .await
        .assert_status(403);
    Ok(())
}

#[laravel::test]
async fn mcp_list_comments_does_not_reveal_which_repositories_are_tracked(app: Application) -> laravel::Result<()> {
    let user = User::factory().create().await?;
    tracked_secret().await?;
    let token = app::services::oauth::issue_tokens(
        user.id,
        &create!(app::models::OAuthClient {
            client_id: "client",
            name: "Agent",
            redirect_uris: laravel::db::Json(vec!["http://localhost/cb".to_string()]),
        })
        .await?,
    )
    .await?
    .to_json()["access_token"]
        .as_str()
        .unwrap()
        .to_string();

    let list = |name: &'static str| {
        app.post("/api/mcp")
            .header("authorization", format!("Bearer {token}"))
            .json(json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": "list_comments", "arguments": { "owner": "acme", "name": name } }
            }))
    };
    let tracked = list("secret").await.assert_ok().json();
    let untracked = list("nothing").await.assert_ok().json();
    assert!(tracked.get("error").is_none() && untracked.get("error").is_none());
    let text = |reply: &serde_json::Value| reply["result"]["content"][0]["text"].as_str().unwrap().replace("nothing", "secret");
    assert_eq!(text(&tracked), text(&untracked));
    Ok(())
}

#[laravel::test]
async fn pages_cannot_be_framed_by_another_site(app: Application) {
    app.get("/").await.assert_header("x-frame-options", "DENY");
}

#[laravel::test]
async fn a_path_or_ref_cannot_reach_another_repository(app: Application) {
    let http = client::fake()
        .with("api.github.com/repos/evil/private*", SECRET)
        .with(
            "api.github.com/repos/acme/open/git/trees/*",
            json!({ "truncated": false, "tree": [{ "path": "src/lib.rs", "sha": "f1", "type": "blob" }] }),
        )
        .with("api.github.com/repos/acme/open/contents/*", "fn open() {}")
        .with("api.github.com/repos/acme/open", repo_json(false));

    for url in [
        format!("/api/github/acme/open/raw?git_ref={HEAD}&path=../../../evil/private/contents/x"),
        format!("/api/github/acme/open/raw?git_ref={HEAD}&path=%2e%2e/%2e%2e/%2e%2e/evil/private/contents/x"),
        "/api/github/acme/open/raw?git_ref=main%26x%3D1%23&path=src/lib.rs".to_string(),
        "/api/github/acme/open/tree?git_ref=../../../../evil/private/git/trees/main".to_string(),
        format!("/api/github/acme/open/blob?git_ref={HEAD}&path=src/../../../../evil/private/contents/x"),
    ] {
        let response = app.get(&url).await;
        assert!(!response.text().contains(SECRET), "{url} read another repository");
    }
    assert!(
        !http.sent().iter().any(|request| request.url().contains("/evil/")),
        "a request left acme/open: {:?}",
        http.sent().iter().map(|request| request.url().to_string()).collect::<Vec<_>>()
    );
}

#[laravel::test]
async fn a_github_error_hides_a_tracked_repository_instead_of_showing_it(app: Application) -> laravel::Result<()> {
    let user = user_with_token("ghu_rate_limited").await?;
    tracked_secret().await?;
    let _http = client::fake()
        .with("api.github.com/user/repos*", json!([]))
        .with("api.github.com/repos/acme/secret*", 403);

    app.get("/repositories")
        .acting_as(&user)
        .await
        .assert_inertia()
        .has_count("repositories", 0);
    app.get("/acme/secret").acting_as(&user).await.assert_status(502);
    Ok(())
}

#[laravel::test]
async fn comments_and_read_marks_need_access_to_the_repository(app: Application) -> laravel::Result<()> {
    let user = user_with_token("ghu_outsider").await?;
    let repository = tracked_secret().await?;
    let _http = client::fake().with("api.github.com/repos/acme/secret", 404);

    app.get(format!("/api/repositories/{}/comments", repository.id))
        .acting_as(&user)
        .await
        .assert_status(404);
    app.post(format!("/api/repositories/{}/reads", repository.id))
        .acting_as(&user)
        .json(json!({ "branch": "main", "path": "a.rs", "content_hash": "h" }))
        .await
        .assert_status(404);
    Ok(())
}

#[laravel::test]
async fn a_tracked_repository_id_answers_like_a_missing_one_to_someone_who_cannot_see_it(
    app: Application,
) -> laravel::Result<()> {
    let user = user_with_token("ghu_outsider").await?;
    let repository = tracked_secret().await?;
    let _http = client::fake().with("api.github.com/repos/acme/secret", 404);
    let settings = json!({ "default_branch": "evil", "viewed_globs": [] });

    for id in [repository.id, repository.id + 1000] {
        app.put(format!("/api/repositories/{id}/settings"))
            .acting_as(&user)
            .json(settings.clone())
            .await
            .assert_status(404);
        app.delete(format!("/api/repositories/{id}"))
            .acting_as(&user)
            .await
            .assert_status(404);
        // Signed out, the answer is the same whether or not the id exists.
        app.get(format!("/api/repositories/{id}/comments"))
            .header("accept", "application/json")
            .await
            .assert_status(401);
        app.delete(format!("/api/repositories/{id}"))
            .header("accept", "application/json")
            .await
            .assert_status(401);
    }
    assert!(Repository::find(repository.id).await?.is_some());
    Ok(())
}
