//! Discovery documents that let an MCP client find out how to sign the user in (RFC 9728 and RFC 8414).

use laravel::prelude::*;
use serde_json::{Value, json};

pub async fn protected_resource(request: Request) -> Json<Value> {
    let origin = request.origin();
    Json(json!({
        "resource": format!("{origin}/api/mcp"),
        "authorization_servers": [origin],
        "bearer_methods_supported": ["header"],
        "resource_name": "Capisce Hub",
    }))
}

pub async fn authorization_server(request: Request) -> Json<Value> {
    let origin = request.origin();
    Json(json!({
        "issuer": origin,
        "authorization_endpoint": format!("{origin}/oauth/authorize"),
        "token_endpoint": format!("{origin}/api/oauth/token"),
        "registration_endpoint": format!("{origin}/api/oauth/register"),
        "revocation_endpoint": format!("{origin}/api/oauth/revoke"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
    }))
}
