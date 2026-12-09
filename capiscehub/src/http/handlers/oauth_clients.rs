//! Dynamic client registration (RFC 7591): an MCP client registers itself before asking the user for access.

use laravel::model::create;
use laravel::prelude::*;
use serde_json::json;

use crate::models::OAuthClient;
use crate::services::oauth;

#[laravel::input]
pub struct Registration {
    #[serde(default)]
    redirect_uris: Vec<String>,
    client_name: Option<String>,
}

pub async fn store(request: Request) -> laravel::Result<Response> {
    let Ok(registration) = request.parse::<Registration>() else {
        return Ok(invalid(
            "invalid_client_metadata",
            "The registration request could not be read.",
        ));
    };
    if registration.redirect_uris.is_empty() {
        return Ok(invalid("invalid_redirect_uri", "Register at least one redirect URI."));
    }
    if let Some(uri) = registration
        .redirect_uris
        .iter()
        .find(|uri| !oauth::is_allowed_redirect_uri(uri))
    {
        return Ok(invalid(
            "invalid_redirect_uri",
            &format!("{uri} is not allowed: use https, or http on localhost."),
        ));
    }

    let name: String = registration
        .client_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("MCP client")
        .chars()
        .take(100)
        .collect();
    let client = create!(OAuthClient {
        client_id: laravel::str::random(32),
        name,
        redirect_uris: laravel::db::Json(registration.redirect_uris),
    })
    .await?;

    let body = json!({
        "client_id": client.client_id,
        "client_id_issued_at": client.created_at.as_second(),
        "client_name": client.name,
        "redirect_uris": client.redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    Ok(Json(body).with_status(StatusCode::CREATED))
}

fn invalid(error: &str, description: &str) -> Response {
    Json(json!({ "error": error, "error_description": description })).with_status(StatusCode::BAD_REQUEST)
}
