use laravel::auth::Auth;
use laravel::inertia::{self, props};
use laravel::prelude::*;

use crate::models::User;

fn default_repository_path() -> Option<String> {
    let raw = std::env::var("DEFAULT_REPOSITORY").ok()?;
    let trimmed = raw.trim().trim_matches('/');
    let mut parts = trimmed.split('/').filter(|part| !part.is_empty());
    let owner = parts.next()?;
    let name = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    Some(format!("/{owner}/{name}"))
}

fn is_self_hosted() -> bool {
    matches!(
        std::env::var("SELF_HOSTED")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "yes")
    )
}

pub async fn show(auth: Auth<User>) -> laravel::Result<Response> {
    if let Some(path) = auth.user().await?.and_then(|user| user.home_path) {
        return Ok(Redirect::to(path).into_response());
    }
    if let Some(path) = default_repository_path() {
        return Ok(Redirect::to(path).into_response());
    }
    if is_self_hosted() {
        return Ok(Redirect::to("/repositories").into_response());
    }

    Ok(inertia::render("Welcome", props! { laravelVersion => laravel::VERSION }).into_response())
}
