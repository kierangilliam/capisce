//! The OAuth 2.1 authorization server behind the MCP endpoint. A coding agent registers itself, the user approves it
//! in the browser while signed in with GitHub, and the agent receives a short-lived bearer token it refreshes itself.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use laravel::cache;
use laravel::model::{create, update};
use laravel::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use crate::models::{AgentToken, OAuthClient};
use crate::services::github_client::sha256_hex;

const ACCESS_TOKEN_SECONDS: i64 = 3600;
/// An agent left unused this long has to ask the user again.
const REFRESH_IDLE_DAYS: i64 = 30;
/// However often it refreshes, an agent asks the user again this long after they approved it.
const REFRESH_LIFETIME_DAYS: i64 = 90;

/// The query string of an authorization request, read again when the user submits the consent form.
#[laravel::query]
pub struct AuthorizationParams {
    pub response_type: Option<String>,
    pub client_id: Option<String>,
    pub redirect_uri: Option<String>,
    pub code_challenge: Option<String>,
    pub code_challenge_method: Option<String>,
    pub state: Option<String>,
}

pub struct AuthorizationRequest {
    pub client: OAuthClient,
    pub redirect_uri: String,
    code_challenge: String,
    state: Option<String>,
}

pub enum AuthorizationError {
    /// The client or its redirect URI can't be trusted, so the user sees the error instead of being sent anywhere.
    Untrusted(&'static str),
    /// Reported back to the client through its redirect URI.
    Redirect(String),
}

#[derive(Serialize, Deserialize)]
pub struct IssuedCode {
    pub client_id: String,
    pub user_id: u64,
    pub redirect_uri: String,
    code_challenge: String,
}

pub async fn validate_authorization(
    params: &AuthorizationParams,
) -> laravel::Result<Result<AuthorizationRequest, AuthorizationError>> {
    let Some(client_id) = params.client_id.as_deref() else {
        return Ok(Err(AuthorizationError::Untrusted(
            "The request did not say which app is asking for access.",
        )));
    };
    let Some(client) = OAuthClient::first_where(OAuthClient::client_id.eq(client_id)).await? else {
        return Ok(Err(AuthorizationError::Untrusted(
            "This app is not registered with Capisce Hub. Try connecting it again.",
        )));
    };
    let redirect_uri = match params.redirect_uri.as_deref() {
        Some(uri) if client.allows_redirect(uri) => uri.to_string(),
        None if client.redirect_uris.len() == 1 => client.redirect_uris[0].clone(),
        _ => {
            return Ok(Err(AuthorizationError::Untrusted(
                "The app asked to be sent back to an address it did not register.",
            )));
        }
    };

    let state = params.state.clone();
    let reject = |error: &str, description: &str| {
        Ok(Err(AuthorizationError::Redirect(redirect_with(
            &redirect_uri,
            &[
                ("error", Some(error)),
                ("error_description", Some(description)),
                ("state", state.as_deref()),
            ],
        ))))
    };
    if params.response_type.as_deref() != Some("code") {
        return reject(
            "unsupported_response_type",
            "Only the authorization code flow is supported.",
        );
    }
    let Some(code_challenge) = params.code_challenge.clone() else {
        return reject("invalid_request", "PKCE is required: send a code_challenge.");
    };
    if params.code_challenge_method.as_deref() != Some("S256") {
        return reject("invalid_request", "code_challenge_method must be S256.");
    }

    Ok(Ok(AuthorizationRequest {
        client,
        redirect_uri,
        code_challenge,
        state,
    }))
}

/// Where to send the user after they answer the consent screen.
pub async fn decide(request: &AuthorizationRequest, user_id: u64, approved: bool) -> laravel::Result<String> {
    let state = request.state.as_deref();
    if !approved {
        return Ok(redirect_with(
            &request.redirect_uri,
            &[("error", Some("access_denied")), ("state", state)],
        ));
    }

    let code = laravel::str::random(48);
    let issued = IssuedCode {
        client_id: request.client.client_id.clone(),
        user_id,
        redirect_uri: request.redirect_uri.clone(),
        code_challenge: request.code_challenge.clone(),
    };
    cache::put(&code_key(&code), json!(issued), 10.minutes()).await?;

    Ok(redirect_with(
        &request.redirect_uri,
        &[("code", Some(&code)), ("state", state)],
    ))
}

/// Codes work once: taking one removes it.
pub async fn take_code(code: &str) -> laravel::Result<Option<IssuedCode>> {
    let stored: Option<Value> = cache::pull(&code_key(code)).await?;
    Ok(stored.and_then(|value| serde_json::from_value(value).ok()))
}

impl IssuedCode {
    pub fn verifies(&self, code_verifier: &str) -> bool {
        URL_SAFE_NO_PAD.encode(Sha256::digest(code_verifier.as_bytes())) == self.code_challenge
    }
}

fn code_key(code: &str) -> String {
    format!("oauth:code:{}", sha256_hex(code))
}

fn redirect_with(redirect_uri: &str, params: &[(&str, Option<&str>)]) -> String {
    let Ok(mut url) = Url::parse(redirect_uri) else {
        return redirect_uri.to_string();
    };
    {
        let mut query = url.query_pairs_mut();
        for (key, value) in params {
            if let Some(value) = value {
                query.append_pair(key, value);
            }
        }
    }
    url.to_string()
}

/// Registered redirect URIs must be HTTPS, or HTTP back to the user's own machine (where CLI agents listen).
pub fn is_allowed_redirect_uri(uri: &str) -> bool {
    let Ok(url) = Url::parse(uri) else {
        return false;
    };
    if url.fragment().is_some() {
        return false;
    }
    match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    }
}

pub struct TokenPair {
    access_token: String,
    refresh_token: String,
}

impl TokenPair {
    fn generate() -> Self {
        Self {
            access_token: laravel::str::random(48),
            refresh_token: laravel::str::random(48),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "access_token": self.access_token,
            "token_type": "Bearer",
            "expires_in": ACCESS_TOKEN_SECONDS,
            "refresh_token": self.refresh_token,
        })
    }
}

pub async fn issue_tokens(user_id: u64, client: &OAuthClient) -> laravel::Result<TokenPair> {
    let pair = TokenPair::generate();
    create!(AgentToken {
        user_id,
        name: client.name.clone(),
        client_id: Some(client.client_id.clone()),
        token_hash: sha256_hex(&pair.access_token),
        refresh_token_hash: Some(sha256_hex(&pair.refresh_token)),
        expires_at: Some(laravel::now().plus(ACCESS_TOKEN_SECONDS.seconds())),
    })
    .await?;
    Ok(pair)
}

/// Swaps a refresh token for a new pair. The old refresh token stops working, so a leaked one is only good once.
/// Only the app the token was issued to may use it, and it lapses after a month unused or three months in all.
pub async fn refresh_tokens(refresh_token: &str, client_id: Option<&str>) -> laravel::Result<Option<TokenPair>> {
    let Some(mut token) = AgentToken::first_where(AgentToken::refresh_token_hash.eq(sha256_hex(refresh_token))).await?
    else {
        return Ok(None);
    };
    if client_id.is_none() || token.client_id.as_deref() != client_id {
        return Ok(None);
    }
    let idle = token.updated_at.plus((REFRESH_IDLE_DAYS * 24).hours()).is_past();
    let too_old = token.created_at.plus((REFRESH_LIFETIME_DAYS * 24).hours()).is_past();
    if idle || too_old {
        token.delete().await?;
        return Ok(None);
    }

    let pair = TokenPair::generate();
    update!(token {
        token_hash: sha256_hex(&pair.access_token),
        refresh_token_hash: Some(sha256_hex(&pair.refresh_token)),
        expires_at: Some(laravel::now().plus(ACCESS_TOKEN_SECONDS.seconds())),
    })
    .await?;
    Ok(Some(pair))
}

/// Revokes the grant an access or refresh token belongs to (RFC 7009), so neither works again.
/// Unknown tokens are ignored: the answer must not tell a caller whether a token existed.
pub async fn revoke_token(token: &str) -> laravel::Result<()> {
    let hash = sha256_hex(token.trim());
    let found = AgentToken::first_where(AgentToken::token_hash.eq(&hash) | AgentToken::refresh_token_hash.eq(&hash)).await?;
    if let Some(found) = found {
        found.delete().await?;
    }
    Ok(())
}

/// Cuts off every agent the user has connected, for when they sign out.
pub async fn revoke_user_tokens(user_id: u64) -> laravel::Result<()> {
    for token in AgentToken::query().filter(AgentToken::user_id.eq(user_id)).get().await? {
        token.delete().await?;
    }
    Ok(())
}

/// The user a bearer token belongs to, if it is known and has not expired.
pub async fn token_user(bearer: &str) -> laravel::Result<Option<u64>> {
    let Some(mut token) = AgentToken::first_where(AgentToken::token_hash.eq(sha256_hex(bearer.trim()))).await? else {
        return Ok(None);
    };
    if token.expires_at.is_some_and(|expires_at| expires_at.is_past()) {
        return Ok(None);
    }

    let user_id = token.user_id;
    let _ = update!(token {
        last_used_at: Some(laravel::now()),
    })
    .await;
    Ok(Some(user_id))
}
