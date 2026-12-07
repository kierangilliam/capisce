use laravel::prelude::*;
use serde::Serialize;

use crate::models::User;
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::{self, GitHubApiError, PullMergeOutcome};

#[laravel::input]
#[validate(authenticated)]
pub struct MergePull {
    #[validate(required, one_of("merge", "squash", "rebase"))]
    pub merge_method: String,
    #[validate(required)]
    pub sha: String,
}

#[derive(Debug, Serialize)]
pub struct PullMerge {
    pub merged: bool,
    pub sha: String,
}

pub async fn store(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<MergePull>,
) -> laravel::Result<Json<PullMerge>> {
    let mut session = GitHubSession::from_user(Some(user)).await;
    if !session.using_user_token() {
        return Err(laravel::abort_with(403, "Connect GitHub to merge pull requests."));
    }

    let outcome = session
        .call_authenticated(|token| {
            let owner = owner.clone();
            let name = name.clone();
            let merge_method = input.merge_method.clone();
            let sha = input.sha.clone();
            async move { github_client::merge_pull(&token, &owner, &name, number, &merge_method, &sha).await }
        })
        .await;

    match outcome {
        Ok(PullMergeOutcome::Merged { sha }) => {
            github_cache::forget_pull(session.user_id(), &owner, &name, number).await;
            Ok(Json(PullMerge { merged: true, sha }))
        }
        Ok(PullMergeOutcome::Rejected { status, message }) => {
            tracing::info!(owner = %owner, name = %name, number, status, message = %message, "GitHub rejected pull request merge");
            github_cache::forget_pull(session.user_id(), &owner, &name, number).await;
            Err(rejection(status, &message))
        }
        Err(GitHubApiError::Status(401)) => Err(laravel::abort_with(
            401,
            "Your GitHub session expired. Reconnect GitHub and try again.",
        )),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to merge pull request");
            Err(laravel::abort_with(502, "GitHub could not be reached. Try again."))
        }
    }
}

fn rejection(status: u16, github_message: &str) -> laravel::Error {
    match status {
        405 => laravel::abort_with(422, with_detail("This pull request can't be merged", github_message)),
        409 => laravel::abort_with(
            409,
            "The head branch changed since this page loaded. Reload and review the new commits before merging.",
        ),
        403 | 404 => laravel::abort_with(
            403,
            "You don't have permission to merge pull requests in this repository.",
        ),
        422 => laravel::abort_with(422, with_detail("GitHub refused the merge", github_message)),
        _ => laravel::abort_with(502, with_detail("GitHub returned an unexpected error", github_message)),
    }
}

fn with_detail(summary: &str, github_message: &str) -> String {
    if github_message.is_empty() {
        format!("{summary}.")
    } else {
        format!("{summary}: {github_message}")
    }
}
