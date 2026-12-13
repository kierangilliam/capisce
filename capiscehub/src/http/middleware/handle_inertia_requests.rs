use laravel::inertia::{self, Props, props};
use laravel::prelude::*;

use crate::models::User;
use crate::services::transforms::Flavor;

pub struct HandleInertiaRequests;

impl inertia::Middleware for HandleInertiaRequests {
    async fn share(&self, request: &Request) -> laravel::Result<Props> {
        let user = request.user::<User>().await.ok().flatten();
        let github_connected = user.as_ref().is_some_and(|u| u.github_token.is_some());
        let pseudocode_flavor = Flavor::for_user(user.as_ref());
        Ok(props! {
            name => laravel::config().app.name.clone(),
            status => request.session().ok().and_then(|session| session.get::<String>("status")),
            user => user,
            github_connected => github_connected,
            pseudocode_flavor => pseudocode_flavor,
        })
    }

    fn error_page(&self) -> Option<&str> {
        Some("Error")
    }
}
