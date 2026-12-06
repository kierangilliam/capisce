use laravel::auth::RedirectIfAuthenticated;
use laravel::http::middleware::PreventRequestForgery;
use laravel::prelude::*;

use crate::http::handlers::{github_auth, repositories, welcome};

pub fn routes(route: &mut Router) {
    route.get("/", welcome::show);

    route.middleware(RedirectIfAuthenticated).group(|route| {
        route.get("/auth/github/redirect", github_auth::redirect);
        route.get("/auth/github/callback", github_auth::callback);
    });

    route.post("/logout", github_auth::destroy);
    route.get("/repositories", repositories::index);
    route.get("/{owner}/{name}/pulls", repositories::pulls);
    route.get("/{owner}/{name}", repositories::show);

    route
        .fallback(async || laravel::abort(404))
        .without_middleware::<PreventRequestForgery>();
}
