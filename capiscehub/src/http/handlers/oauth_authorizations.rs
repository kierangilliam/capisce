//! The consent screen where a signed-in user lets a coding agent act on their Capisce Hub account.

use laravel::auth::Authenticated;
use laravel::inertia::{self, props};
use laravel::prelude::*;

use crate::models::User;
use crate::services::oauth::{self, AuthorizationError, AuthorizationParams};

#[laravel::input]
pub struct Decision {
    #[serde(default)]
    approve: bool,
}

pub async fn show(
    Authenticated(_user): Authenticated<User>,
    Query(params): Query<AuthorizationParams>,
) -> laravel::Result<Response> {
    Ok(match oauth::validate_authorization(&params).await? {
        Ok(request) => inertia::render(
            "OAuth/Authorize",
            props! {
                client_name => request.client.name,
                redirect_uri => request.redirect_uri,
            },
        )
        .into_response(),
        Err(AuthorizationError::Untrusted(message)) => inertia::render("OAuth/Authorize", props! { error => message })
            .with_status(StatusCode::BAD_REQUEST)
            .into_response(),
        Err(AuthorizationError::Redirect(url)) => Redirect::to(url).into_response(),
    })
}

pub async fn store(
    Authenticated(user): Authenticated<User>,
    Query(params): Query<AuthorizationParams>,
    request: Request,
) -> laravel::Result<Response> {
    // Only the consent page's own script sends this header. A plain HTML form cannot, so a form
    // planted in rendered repository Markdown can never approve an app as the viewer.
    if request.header("x-inertia").is_none() {
        return Err(laravel::abort(403));
    }
    let decision: Decision = request.parse()?;
    let destination = match oauth::validate_authorization(&params).await? {
        Ok(authorization) => oauth::decide(&authorization, user.id, decision.approve).await?,
        Err(AuthorizationError::Redirect(url)) => url,
        Err(AuthorizationError::Untrusted(_)) => return Err(laravel::abort(400)),
    };
    // An Inertia visit can't follow a redirect to another origin, such as the agent's localhost callback.
    Ok(inertia::location(destination)?.into_response())
}
