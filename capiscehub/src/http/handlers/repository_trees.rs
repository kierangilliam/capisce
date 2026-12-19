use laravel::auth::Auth;
use laravel::prelude::*;
use serde::Serialize;

use crate::http::handlers::repository_blobs::resolve_scope;
use crate::models::User;
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::GitHubApiError;

#[laravel::query]
pub struct TreeQuery {
    pub git_ref: Option<String>,
}

#[derive(Serialize)]
pub struct TreeResponse {
    paths: Vec<String>,
}

/// Every file path at a commit, so symbol links can find the files an import names without probing.
pub async fn show_by_slug(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<TreeQuery>,
) -> laravel::Result<Json<TreeResponse>> {
    let Some(git_ref) = query.git_ref.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let mut scope = resolve_scope(&mut session, &owner, &name).await?;
    let tree = session
        .call_scoped(&mut scope, |scope, token| {
            let (owner, name, git_ref) = (owner.clone(), name.clone(), git_ref.clone());
            async move { github_cache::list_tree(scope, token.as_deref(), &owner, &name, &git_ref).await }
        })
        .await
        .map_err(|err| match err {
            GitHubApiError::Status(404) => laravel::abort(404),
            other => {
                tracing::warn!(owner = %owner, name = %name, git_ref = %git_ref, error = %other, "Failed to list repository tree from GitHub");
                other.unavailable()
            }
        })?;

    Ok(Json(TreeResponse {
        paths: tree.into_iter().map(|entry| entry.path).collect(),
    }))
}
