use laravel::http::middleware::Throttle;
use laravel::prelude::*;
use serde_json::json;

use crate::http::handlers::{mcp, oauth_clients, oauth_tokens};

pub fn routes(route: &mut Router) {
    route.get("/version", async || Json(json!({ "laravel": laravel::VERSION })));
    route.post("/mcp", mcp::handle);
    route.get("/mcp", mcp::show);

    route.post("/oauth/register", oauth_clients::store).middleware(Throttle::per_minute(10));
    route.post("/oauth/token", oauth_tokens::store).middleware(Throttle::per_minute(60));
    route.post("/oauth/revoke", oauth_tokens::revoke).middleware(Throttle::per_minute(60));

    route.fallback(async || laravel::abort(404));
}
