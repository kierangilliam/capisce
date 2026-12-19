use app::models::{AgentToken, User};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use laravel::model::update;
use laravel::testing::prelude::*;
use sha2::{Digest, Sha256};

const REDIRECT_URI: &str = "http://localhost:4567/callback";
const VERIFIER: &str = "a-long-random-code-verifier-that-the-agent-keeps-to-itself";

fn challenge() -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes()))
}

fn authorize_url(client_id: &str) -> String {
    format!(
        "/oauth/authorize?response_type=code&client_id={client_id}&redirect_uri={}&code_challenge={}&code_challenge_method=S256&state=xyz",
        url_encode(REDIRECT_URI),
        challenge()
    )
}

fn url_encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

fn query_param(location: &str, key: &str) -> Option<String> {
    url::Url::parse(location)
        .unwrap()
        .query_pairs()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.into_owned())
}

async fn register(app: &Application) -> String {
    let registered = app
        .post("/api/oauth/register")
        .json(json!({ "client_name": "Claude Code", "redirect_uris": [REDIRECT_URI] }))
        .await
        .assert_created()
        .json();
    registered["client_id"].as_str().unwrap().to_string()
}

/// Answers the consent screen the way its page does: an Inertia visit, which a plain form can't make.
async fn decide(app: &Application, user: &User, client_id: &str, approve: bool) -> String {
    let response = app
        .post(authorize_url(client_id))
        .acting_as(user)
        .header("X-Inertia", "true")
        .json(json!({ "approve": approve }))
        .await;
    response.assert_status(409);
    response.header("x-inertia-location").unwrap().to_string()
}

async fn approve(app: &Application, user: &User, client_id: &str) -> String {
    let location = decide(app, user, client_id, true).await;
    assert!(location.starts_with(REDIRECT_URI), "{location}");
    assert_eq!(query_param(&location, "state").as_deref(), Some("xyz"));
    query_param(&location, "code").expect("an authorization code")
}

async fn exchange(app: &Application, client_id: &str, code: &str) -> serde_json::Value {
    app.post("/api/oauth/token")
        .form([
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", REDIRECT_URI),
            ("client_id", client_id),
            ("code_verifier", VERIFIER),
        ])
        .await
        .json()
}

fn tools_list() -> serde_json::Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })
}

#[laravel::test]
async fn an_unauthenticated_mcp_request_points_the_client_at_sign_in(app: Application) {
    app.post("/api/mcp")
        .json(tools_list())
        .await
        .assert_unauthorized()
        .assert_header_contains("www-authenticate", "/.well-known/oauth-protected-resource/api/mcp");

    let resource = app.get("/.well-known/oauth-protected-resource/api/mcp").await.assert_ok().json();
    let issuer = resource["authorization_servers"][0].as_str().unwrap().to_string();
    assert!(resource["resource"].as_str().unwrap().ends_with("/api/mcp"));

    let server = app.get("/.well-known/oauth-authorization-server").await.assert_ok().json();
    assert_eq!(server["issuer"], issuer);
    assert_eq!(server["authorization_endpoint"], format!("{issuer}/oauth/authorize"));
    assert_eq!(server["token_endpoint"], format!("{issuer}/api/oauth/token"));
    assert_eq!(server["registration_endpoint"], format!("{issuer}/api/oauth/register"));
    assert_eq!(server["code_challenge_methods_supported"], json!(["S256"]));
}

#[laravel::test]
async fn registration_only_accepts_https_or_localhost_redirects(app: Application) {
    app.post("/api/oauth/register")
        .json(json!({ "redirect_uris": ["http://evil.example.com/callback"] }))
        .await
        .assert_bad_request()
        .assert_json_path("error", "invalid_redirect_uri");

    app.post("/api/oauth/register")
        .json(json!({ "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"] }))
        .await
        .assert_created();
}

#[laravel::test]
async fn an_agent_signs_in_through_the_browser_and_calls_tools(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;

    // Guests sign in with GitHub first and come back to the consent screen.
    app.get(&authorize_url(&client_id)).await.assert_redirect_contains("/auth/github/redirect");

    app.get(&authorize_url(&client_id))
        .acting_as(&user)
        .await
        .assert_inertia()
        .component("OAuth/Authorize")
        .equals("client_name", "Claude Code")
        .equals("redirect_uri", REDIRECT_URI);

    let code = approve(&app, &user, &client_id).await;
    let tokens = exchange(&app, &client_id, &code).await;
    let access_token = tokens["access_token"].as_str().unwrap().to_string();
    let refresh_token = tokens["refresh_token"].as_str().unwrap().to_string();
    assert_eq!(tokens["token_type"], "Bearer");
    assert_eq!(tokens["expires_in"], 3600);

    // A code works once.
    assert_eq!(exchange(&app, &client_id, &code).await["error"], "invalid_grant");

    let listed = app.post("/api/mcp").token(&access_token).json(tools_list()).await.assert_ok().json();
    assert!(listed["result"]["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "list_comments"));

    let refreshed = app
        .post("/api/oauth/token")
        .form([
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.as_str()),
            ("client_id", client_id.as_str()),
        ])
        .await
        .assert_ok()
        .json();
    let new_access_token = refreshed["access_token"].as_str().unwrap();
    assert_ne!(new_access_token, access_token);

    // Refreshing rotates both tokens.
    app.post("/api/mcp").token(&access_token).json(tools_list()).await.assert_unauthorized();
    app.post("/api/mcp").token(new_access_token).json(tools_list()).await.assert_ok();
    app.post("/api/oauth/token")
        .form([("grant_type", "refresh_token"), ("refresh_token", refresh_token.as_str())])
        .await
        .assert_bad_request()
        .assert_json_path("error", "invalid_grant");
}

#[laravel::test]
async fn a_code_is_rejected_without_the_matching_verifier(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;
    let code = approve(&app, &user, &client_id).await;

    app.post("/api/oauth/token")
        .form([
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("client_id", client_id.as_str()),
            ("code_verifier", "not-the-verifier"),
        ])
        .await
        .assert_bad_request()
        .assert_json_path("error", "invalid_grant");
}

#[laravel::test]
async fn expired_access_tokens_are_refused(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;
    let code = approve(&app, &user, &client_id).await;
    let access_token = exchange(&app, &client_id, &code).await["access_token"].as_str().unwrap().to_string();

    let mut token = AgentToken::first_where(AgentToken::user_id.eq(user.id)).await.unwrap().unwrap();
    update!(token { expires_at: Some(laravel::now().minus(1.minutes())) }).await.unwrap();

    app.post("/api/mcp").token(&access_token).json(tools_list()).await.assert_unauthorized();
}

#[laravel::test]
async fn denying_access_sends_the_agent_an_error(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;

    let location = decide(&app, &user, &client_id, false).await;
    assert_eq!(query_param(&location, "error").as_deref(), Some("access_denied"));
    assert_eq!(query_param(&location, "code"), None);
}

#[laravel::test]
async fn a_plain_form_post_cannot_approve_an_app(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;

    app.post(authorize_url(&client_id))
        .acting_as(&user)
        .header("Sec-Fetch-Site", "same-origin")
        .form([("approve", "true")])
        .await
        .assert_status(403);
}

#[laravel::test]
async fn an_unregistered_redirect_is_shown_to_the_user_instead_of_followed(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;
    let url = authorize_url(&client_id).replace(&url_encode(REDIRECT_URI), &url_encode("http://localhost:9999/steal"));

    app.get(&url)
        .acting_as(&user)
        .await
        .assert_bad_request()
        .assert_inertia()
        .component("OAuth/Authorize")
        .has("error");
}

#[laravel::test]
async fn notifications_and_pings_get_protocol_replies(app: Application) {
    let user = User::factory().create().await.unwrap();
    let client_id = register(&app).await;
    let code = approve(&app, &user, &client_id).await;
    let access_token = exchange(&app, &client_id, &code).await["access_token"].as_str().unwrap().to_string();

    app.post("/api/mcp")
        .token(&access_token)
        .json(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
        .await
        .assert_status(202);

    app.post("/api/mcp")
        .token(&access_token)
        .json(json!({ "jsonrpc": "2.0", "id": 7, "method": "ping" }))
        .await
        .assert_ok()
        .assert_json_path("result", json!({}));

    let initialized = app
        .post("/api/mcp")
        .token(&access_token)
        .json(json!({ "jsonrpc": "2.0", "id": 8, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } }))
        .await
        .assert_ok()
        .json();
    assert_eq!(initialized["result"]["protocolVersion"], "2025-06-18");

    app.get("/api/mcp").await.assert_status(405);
}

async fn refresh(app: &Application, refresh_token: &str, client_id: Option<&str>) -> laravel::testing::TestResponse {
    let mut form = vec![("grant_type", "refresh_token"), ("refresh_token", refresh_token)];
    if let Some(client_id) = client_id {
        form.push(("client_id", client_id));
    }
    app.post("/api/oauth/token").form(form).await
}

async fn connect(app: &Application, user: &User) -> (String, serde_json::Value) {
    let client_id = register(app).await;
    let code = approve(app, user, &client_id).await;
    let tokens = exchange(app, &client_id, &code).await;
    (client_id, tokens)
}

#[laravel::test]
async fn a_refresh_token_only_works_for_the_app_it_was_issued_to(app: Application) {
    let user = User::factory().create().await.unwrap();
    let (client_id, tokens) = connect(&app, &user).await;
    let other_client = register(&app).await;
    let refresh_token = tokens["refresh_token"].as_str().unwrap();

    refresh(&app, refresh_token, None).await.assert_bad_request().assert_json_path("error", "invalid_grant");
    refresh(&app, refresh_token, Some(&other_client)).await.assert_bad_request();
    refresh(&app, refresh_token, Some(&client_id)).await.assert_ok();
}

#[laravel::test]
async fn an_agent_left_unused_for_a_month_has_to_ask_again(app: Application) {
    let user = User::factory().create().await.unwrap();
    let (client_id, tokens) = connect(&app, &user).await;

    let mut token = AgentToken::first_where(AgentToken::user_id.eq(user.id)).await.unwrap().unwrap();
    update!(token { updated_at: laravel::now().minus((31 * 24).hours()) }).await.unwrap();

    refresh(&app, tokens["refresh_token"].as_str().unwrap(), Some(&client_id)).await.assert_bad_request();
    assert!(AgentToken::first_where(AgentToken::user_id.eq(user.id)).await.unwrap().is_none());
}

#[laravel::test]
async fn an_agent_has_to_ask_again_three_months_after_it_was_approved(app: Application) {
    let user = User::factory().create().await.unwrap();
    let (client_id, tokens) = connect(&app, &user).await;

    let mut token = AgentToken::first_where(AgentToken::user_id.eq(user.id)).await.unwrap().unwrap();
    update!(token { created_at: laravel::now().minus((91 * 24).hours()) }).await.unwrap();

    refresh(&app, tokens["refresh_token"].as_str().unwrap(), Some(&client_id)).await.assert_bad_request();
}

#[laravel::test]
async fn an_agent_can_revoke_its_own_tokens(app: Application) {
    let user = User::factory().create().await.unwrap();
    let (client_id, tokens) = connect(&app, &user).await;
    let access_token = tokens["access_token"].as_str().unwrap();

    app.post("/api/oauth/revoke").form([("token", tokens["refresh_token"].as_str().unwrap())]).await.assert_ok();
    // Unknown tokens get the same answer, so the endpoint can't be used to test whether one exists.
    app.post("/api/oauth/revoke").form([("token", "not-a-token")]).await.assert_ok();

    app.post("/api/mcp").token(access_token).json(tools_list()).await.assert_unauthorized();
    refresh(&app, tokens["refresh_token"].as_str().unwrap(), Some(&client_id)).await.assert_bad_request();
}

#[laravel::test]
async fn signing_out_disconnects_every_agent(app: Application) {
    let user = User::factory().create().await.unwrap();
    let other = User::factory().create().await.unwrap();
    let (client_id, tokens) = connect(&app, &user).await;
    let (_, others_tokens) = connect(&app, &other).await;

    app.post("/logout").acting_as(&user).await;

    app.post("/api/mcp").token(tokens["access_token"].as_str().unwrap()).json(tools_list()).await.assert_unauthorized();
    refresh(&app, tokens["refresh_token"].as_str().unwrap(), Some(&client_id)).await.assert_bad_request();
    app.post("/api/mcp").token(others_tokens["access_token"].as_str().unwrap()).json(tools_list()).await.assert_ok();
}
