mod handle_inertia_requests;

use laravel::auth::Auth;
use laravel::http::{Method, Next, middleware};
use laravel::prelude::*;

pub use handle_inertia_requests::HandleInertiaRequests;

use crate::http::handlers::onboarding;
use crate::models::User;

/// Paths a signed-in user can reach before choosing a pseudocode flavor.
const BEFORE_ONBOARDING: [&str; 7] = [
    "/onboarding",
    "/api/",
    "/auth/",
    "/oauth/",
    "/.well-known/",
    "/logout",
    "/up",
];

/// Sends a signed-in user who has not chosen a pseudocode flavor to onboarding first, and back afterwards.
#[middleware]
pub async fn ensure_onboarded(auth: Auth<User>, request: Request, next: Next) -> laravel::Result<Response> {
    let path = request.path().to_string();
    let exempt = request.method() != Method::GET || BEFORE_ONBOARDING.iter().any(|prefix| path.starts_with(prefix));
    if !exempt
        && let Some(user) = auth.user().await?
        && user.pseudocode_flavor.is_none()
    {
        let full_url = request.full_url();
        let return_to = full_url
            .strip_prefix(request.origin().as_str())
            .unwrap_or(path.as_str())
            .to_string();
        request.session()?.put(onboarding::RETURN_TO, return_to);
        return Ok(Redirect::to("/onboarding").into_response());
    }
    Ok(next.run(request).await)
}

/// No page may be framed by another site: a framed consent or merge button can be clicked by a
/// victim who sees only the attacker's page on top of it.
#[middleware]
pub async fn deny_framing(request: Request, next: Next) -> laravel::Result<Response> {
    Ok(next.run(request).await.with_header("x-frame-options", "DENY"))
}
