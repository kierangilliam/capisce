use app::models::User;
use laravel::auth::social::{self, Provider, Token};
use laravel::http::client::{self, Request};
use laravel::model::update;
use laravel::testing::prelude::*;
use laravel::time::SignedDuration;
use serde_json::json;

fn ensure_github_oauth_env() {
    if std::env::var("GITHUB_CLIENT_ID")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .is_none()
    {
        unsafe {
            std::env::set_var("GITHUB_CLIENT_ID", "test-github-client-id");
        }
    }
    if std::env::var("GITHUB_CLIENT_SECRET")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .is_none()
    {
        unsafe {
            std::env::set_var("GITHUB_CLIENT_SECRET", "test-github-client-secret");
        }
    }
}

fn pull_detail_json(number: u64, sha: &str) -> serde_json::Value {
    json!({
        "number": number,
        "title": "Fix token refresh",
        "body": "Handles expiring GitHub App user tokens",
        "state": "open",
        "draft": false,
        "html_url": format!("https://github.com/acme/demo/pull/{number}"),
        "updated_at": "2026-12-07T12:00:00Z",
        "additions": 10,
        "deletions": 2,
        "changed_files": 1,
        "user": { "login": "alice" },
        "head": { "ref": "fix/token-refresh", "sha": sha },
        "base": { "ref": "main", "sha": sha }
    })
}

fn repo_json(private: bool) -> serde_json::Value {
    json!({
        "default_branch": "main",
        "description": "Demo repository",
        "private": private,
        "html_url": "https://github.com/acme/demo"
    })
}

#[laravel::test]
async fn refreshes_expired_github_app_user_token_and_persists_new_token(
    app: Application,
) -> laravel::Result<()> {
    ensure_github_oauth_env();

    let mut user = User::factory().create().await?;
    let expired_at = laravel::now()
        .timestamp()
        .checked_sub(SignedDuration::from_secs(3600))
        .unwrap();
    update!(user {
        github_token: Some(Token {
            access: "ghu_expired".to_string(),
            refresh: Some("ghr_old_refresh".to_string()),
            expires_at: Some(expired_at),
            scopes: vec!["repo".to_string()],
        })
    })
    .await?;

    let sha = "1111111111111111111111111111111111111111";
    let _http = client::fake()
        .with(
            "github.com/login/oauth/access_token",
            json!({
                "access_token": "ghu_refreshed",
                "refresh_token": "ghr_new_refresh",
                "expires_in": 28800,
                "scope": "repo read:user"
            }),
        )
        .with("api.github.com/repos/acme/demo/pulls/16/files*", |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_refreshed") {
                client::response().status(200).json(json!([]))
            } else {
                client::response().status(401)
            }
        })
        .with("api.github.com/repos/acme/demo/pulls/16", move |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_refreshed") {
                client::response().status(200).json(pull_detail_json(16, sha))
            } else {
                client::response().status(401)
            }
        })
        .with("api.github.com/repos/acme/demo/contents/*", 404)
        .with("api.github.com/repos/acme/demo", |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_refreshed") {
                client::response().status(200).json(repo_json(false))
            } else {
                client::response().status(401)
            }
        })
        .with("api.github.com/graphql", |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_refreshed") {
                client::response().status(200).json(json!({
                    "data": { "repository": { "pullRequest": { "id": "PR_1", "files": { "nodes": [] } } } }
                }))
            } else {
                client::response().status(401)
            }
        });

    app.get("/acme/demo/pull/16")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Repositories/PullShow")
        .equals("github_connected", true);

    let reloaded = User::find_or_fail(user.id).await?;
    let token = reloaded.github_token.expect("refreshed token persisted");
    assert_eq!(token.access, "ghu_refreshed");
    assert_eq!(token.refresh.as_deref(), Some("ghr_new_refresh"));
    assert!(token.expires_at.is_some());

    Ok(())
}

#[laravel::test]
async fn falls_back_to_public_read_and_clears_revoked_token_on_401(
    app: Application,
) -> laravel::Result<()> {
    let mut user = User::factory().create().await?;
    update!(user {
        github_token: Some(Token {
            access: "ghu_revoked".to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await?;

    let sha = "2222222222222222222222222222222222222222";
    let _http = client::fake()
        .with("api.github.com/repos/acme/public-fallback/pulls/16/files*", |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_revoked") {
                client::response().status(401)
            } else {
                client::response().status(200).json(json!([]))
            }
        })
        .with("api.github.com/repos/acme/public-fallback/pulls/16", move |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_revoked") {
                client::response().status(401)
            } else {
                client::response().status(200).json(pull_detail_json(16, sha))
            }
        })
        .with("api.github.com/repos/acme/public-fallback/contents/*", 404)
        .with("api.github.com/repos/acme/public-fallback", |req: &Request| {
            if req.has_header("authorization", "Bearer ghu_revoked") {
                client::response().status(401)
            } else {
                client::response().status(200).json(repo_json(false))
            }
        });

    app.get("/acme/public-fallback/pull/16")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Repositories/PullShow")
        .equals("github_connected", false);

    let reloaded = User::find_or_fail(user.id).await?;
    assert!(reloaded.github_token.is_none());

    Ok(())
}

#[laravel::test]
async fn signed_in_user_can_reconnect_github_via_oauth_redirect(
    app: Application,
) -> laravel::Result<()> {
    let user = User::factory().create().await?;
    let social = social::fake().with(
        Provider::GITHUB,
        social::User::fake("gh-123")
            .name("Alice")
            .verified_email(&user.email),
    );

    app.get("/auth/github/redirect")
        .acting_as(&user)
        .await
        .assert_redirect();

    social.assert_redirected(Provider::GITHUB);

    Ok(())
}

#[laravel::test]
async fn another_github_account_with_the_same_email_cannot_take_over_a_user(
    app: Application,
) -> laravel::Result<()> {
    let user = User::factory().create().await?;
    let _social = social::fake().with(
        Provider::GITHUB,
        social::User::fake("someone-else").verified_email(&user.email),
    );

    app.get("/auth/github/callback").await.assert_redirect();

    let unchanged = User::find_or_fail(user.id).await?;
    assert_eq!(unchanged.provider_id, user.provider_id);
    assert!(unchanged.github_token.is_none());
    Ok(())
}
