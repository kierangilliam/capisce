//! The token endpoint trades an authorization code or a refresh token for a new access token, and the revocation
//! endpoint lets an agent give its tokens up.

use laravel::prelude::*;
use serde_json::json;

use crate::models::OAuthClient;
use crate::services::oauth;

#[laravel::input]
pub struct TokenRequest {
    grant_type: Option<String>,
    code: Option<String>,
    redirect_uri: Option<String>,
    client_id: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
}

pub async fn store(request: Request) -> laravel::Result<Response> {
    let Ok(input) = request.parse::<TokenRequest>() else {
        return Ok(token_error("invalid_request", "The token request could not be read."));
    };

    let pair = match input.grant_type.as_deref() {
        Some("authorization_code") => {
            let (Some(code), Some(verifier)) = (input.code.as_deref(), input.code_verifier.as_deref()) else {
                return Ok(token_error("invalid_request", "Send code and code_verifier."));
            };
            let Some(issued) = oauth::take_code(code).await? else {
                return Ok(token_error(
                    "invalid_grant",
                    "The authorization code is invalid, expired or already used.",
                ));
            };
            let matches_request = input.client_id.as_deref() == Some(issued.client_id.as_str())
                && input
                    .redirect_uri
                    .as_deref()
                    .is_none_or(|uri| uri == issued.redirect_uri)
                && issued.verifies(verifier);
            if !matches_request {
                return Ok(token_error(
                    "invalid_grant",
                    "The authorization code does not match this request.",
                ));
            }
            let Some(client) = OAuthClient::first_where(OAuthClient::client_id.eq(&issued.client_id)).await? else {
                return Ok(token_error("invalid_client", "The client is no longer registered."));
            };
            oauth::issue_tokens(issued.user_id, &client).await?
        }
        Some("refresh_token") => {
            let Some(refresh_token) = input.refresh_token.as_deref() else {
                return Ok(token_error("invalid_request", "Send refresh_token."));
            };
            let Some(pair) = oauth::refresh_tokens(refresh_token, input.client_id.as_deref()).await? else {
                return Ok(token_error(
                    "invalid_grant",
                    "The refresh token is invalid or was already used.",
                ));
            };
            pair
        }
        _ => {
            return Ok(token_error(
                "unsupported_grant_type",
                "Use authorization_code or refresh_token.",
            ));
        }
    };

    Ok(Json(pair.to_json()).with_headers([("cache-control", "no-store"), ("pragma", "no-cache")]))
}

#[laravel::input]
pub struct RevocationRequest {
    token: Option<String>,
}

/// RFC 7009: the answer is 200 whether or not the token was known.
pub async fn revoke(request: Request) -> laravel::Result<Response> {
    let Some(token) = request.parse::<RevocationRequest>().ok().and_then(|input| input.token) else {
        return Ok(token_error("invalid_request", "Send the token to revoke."));
    };
    oauth::revoke_token(&token).await?;
    Ok(StatusCode::OK.with_header("cache-control", "no-store"))
}

fn token_error(error: &str, description: &str) -> Response {
    Json(json!({ "error": error, "error_description": description }))
        .with_status(StatusCode::BAD_REQUEST)
        .with_header("cache-control", "no-store")
}
