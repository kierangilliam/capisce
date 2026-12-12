use laravel::auth::Auth;
use laravel::prelude::*;

use crate::http::handlers::repositories::resolve_repository;
use crate::models::User;
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::{GitHubApiError, GitHubPullDetail};

/// The pull request the list peeks at: its description (with GitHub's signed attachment URLs) and
/// size. Reads through the same cache as the pull request page, so peeking also warms it.
pub async fn show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Json<GitHubPullDetail>> {
    let mut session = GitHubSession::from_user(auth.user().await?).await;
    let (_, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    match session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            async move { github_cache::get_pull(scope, token.as_deref(), &owner, &name, number).await }
        })
        .await
    {
        Ok(Some(pull)) => Ok(Json(pull)),
        Ok(None) | Err(GitHubApiError::Status(404)) => Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to load pull request preview from GitHub");
            Err(laravel::abort(502))
        }
    }
}
