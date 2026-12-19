//! When GitHub's rate limit runs out, pages say so (429) instead of a generic GitHub failure, so a
//! signed-out reader is told that signing in lifts it, and sign-in brings them back to the page.

use laravel::auth::social::{self, Provider};
use laravel::http::client;
use laravel::testing::prelude::*;

fn github_out_of_requests() -> client::HttpFake {
    client::fake().with(
        "api.github.com/*",
        client::response()
            .status(403)
            .header("x-ratelimit-remaining", "0")
            .json(serde_json::json!({ "message": "API rate limit exceeded" })),
    )
}

#[laravel::test]
async fn a_signed_out_reader_is_told_the_rate_limit_ran_out(app: Application) {
    let _http = github_out_of_requests();

    app.get("/kierangilliam/capisce").await.assert_status(429);
    app.get("/api/github/kierangilliam/capisce/blob?ref=main&path=README.md")
        .header("accept", "application/json")
        .await
        .assert_status(429);
}

#[laravel::test]
async fn other_github_refusals_are_still_reported_as_github_failures(app: Application) {
    let _http = client::fake().with(
        "api.github.com/*",
        client::response().status(403).header("x-ratelimit-remaining", "41"),
    );

    app.get("/kierangilliam/capisce").await.assert_status(502);
}

#[laravel::test]
async fn signing_in_returns_the_reader_to_the_page_they_were_on(app: Application) -> laravel::Result<()> {
    let _social = social::fake().with(
        Provider::GITHUB,
        social::User::fake("gh-return").verified_email("reader@example.com"),
    );

    let sent_to_github = app.get("/auth/github/redirect?return_to=%2Fkierangilliam%2Fcapisce%2Fpull%2F3").await;
    sent_to_github.assert_redirect().assert_session_has("url.intended", "/kierangilliam/capisce/pull/3");
    app.get("/auth/github/callback")
        .with_cookies_from(&sent_to_github)
        .await
        .assert_redirect_to("/kierangilliam/capisce/pull/3");
    Ok(())
}

#[laravel::test]
async fn sign_in_never_returns_to_another_site(app: Application) -> laravel::Result<()> {
    let _social = social::fake().with(
        Provider::GITHUB,
        social::User::fake("gh-elsewhere").verified_email("elsewhere@example.com"),
    );

    let sent_to_github = app.get("/auth/github/redirect?return_to=%2F%2Fevil.example%2Fphish").await;
    sent_to_github.assert_redirect().assert_session_missing("url.intended");
    app.get("/auth/github/callback")
        .with_cookies_from(&sent_to_github)
        .await
        .assert_redirect_to("/repositories");
    Ok(())
}
