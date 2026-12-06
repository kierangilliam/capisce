use laravel::inertia::{self, props};
use laravel::prelude::*;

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

pub async fn show() -> Response {
    if let Some(path) = default_repository_path() {
        return Redirect::to(path).into_response();
    }
    if is_self_hosted() {
        return Redirect::to("/repositories").into_response();
    }

    inertia::render("Welcome", props! { laravelVersion => laravel::VERSION }).into_response()
}
