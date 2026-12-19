use laravel::auth::Auth;
use laravel::prelude::*;
use serde::Serialize;

use crate::http::handlers::repositories::{load_pull_viewed_state, resolve_repository};
use crate::models::User;
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::GitHubApiError;
use crate::services::viewed_settings::ViewedSettings;

#[derive(Serialize)]
pub struct PullReviewProgress {
    pub head_sha: String,
    pub changed_files: u64,
    /// Changed files that start viewed on the pull request page: the repository's auto-viewed files
    /// and, when signed in, the ones the user marked viewed at the current head.
    pub viewed_paths: Vec<String>,
    pub mergeable: Option<bool>,
    pub mergeable_state: Option<String>,
}

/// How far the user has got reviewing a pull request, and whether it conflicts with its base: what
/// the pull request list shows on each row. Reads through the same caches as the pull request page.
pub async fn show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Json<PullReviewProgress>> {
    let mut session = GitHubSession::from_user(auth.user().await?).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let loaded = session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            async move {
                let token = token.as_deref();
                let Some(pull) = github_cache::get_pull(scope, token, &owner, &name, number).await? else {
                    return Ok(None);
                };
                let files = github_cache::list_pull_files(scope, token, &owner, &name, number, &pull.head_sha).await?;
                Ok(Some((pull, files)))
            }
        })
        .await;
    let (pull, files) = match loaded {
        Ok(Some(loaded)) => loaded,
        Ok(None) | Err(GitHubApiError::Status(404)) => return Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to load pull request review progress from GitHub");
            return Err(laravel::abort(502));
        }
    };

    let viewed_settings = ViewedSettings::load(repository.id).await?;
    let viewed = load_pull_viewed_state(&mut session, repository.id, &owner, &name, &pull).await?;
    let mut viewed_paths = viewed_settings.auto_viewed_paths(&files);
    viewed_paths.retain(|path| !viewed.unviewed_paths.contains(path));
    viewed_paths.extend(viewed.viewed_paths);
    viewed_paths.retain(|path| files.iter().any(|file| &file.filename == path));
    viewed_paths.sort();
    viewed_paths.dedup();

    Ok(Json(PullReviewProgress {
        head_sha: pull.head_sha,
        changed_files: pull.changed_files.max(files.len() as u64),
        viewed_paths,
        mergeable: pull.mergeable,
        mergeable_state: pull.mergeable_state,
    }))
}
