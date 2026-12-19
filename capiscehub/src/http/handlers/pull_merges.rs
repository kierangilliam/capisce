use std::time::Duration;

use laravel::prelude::*;
use serde::Serialize;

use crate::http::handlers::repositories::{PullStack, detect_pull_stack};
use crate::models::User;
use crate::services::github_auth::{GitHubSession, RepositoryDenied};
use crate::services::github_cache;
use crate::services::github_client::{self, GitHubApiError, GitHubPullDetail};
use crate::services::pull_merging::{self, MergeResult, PullMergeRequest};

/// How long a merge request waits for GitHub's asynchronous merge before answering "pending".
const ASYNC_MERGE_WAIT: Duration = Duration::from_secs(8);

#[laravel::input]
#[validate(authenticated)]
pub struct MergePull {
    #[validate(required, one_of("merge", "squash", "rebase"))]
    pub merge_method: String,
    #[validate(required)]
    pub sha: String,
    /// The base branch the user saw; GitHub retargets stacked pull requests when their base merges.
    pub base_ref: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PullMerge {
    pub merged: bool,
    pub sha: String,
    /// `merged`, `enqueued` (in GitHub's merge queue), or `pending` (GitHub is still merging).
    pub status: &'static str,
}

/// The pull request's mergeability straight from GitHub, so the page can notice that GitHub
/// rebased or retargeted it (for example after the stack below it merged) since it loaded.
#[derive(Debug, Serialize)]
pub struct PullMergeState {
    pub number: u64,
    pub state: String,
    pub merged: bool,
    pub draft: bool,
    pub mergeable: Option<bool>,
    pub mergeable_state: Option<String>,
    pub head_sha: String,
    pub base_ref: String,
    /// Left out when GitHub's open pull requests couldn't be listed: the stack is unknown, which is
    /// not the same as the pull request no longer being stacked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack: Option<Option<PullStack>>,
}

pub async fn show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
) -> laravel::Result<Json<PullMergeState>> {
    let mut session = GitHubSession::from_user(Some(user)).await;
    session.repository_access(&owner, &name).await.map_err(RepositoryDenied::abort)?;
    let token = session.token().map(str::to_string);
    let pull = fetch_pull(token.as_deref(), &owner, &name, number).await?;
    let open_pulls = github_client::list_pulls(token.as_deref(), &owner, &name, "open").await;
    github_cache::forget_pull(session.user_id(), &owner, &name, number).await;

    Ok(Json(PullMergeState {
        stack: open_pulls.ok().map(|open_pulls| detect_pull_stack(&pull, &open_pulls)),
        number: pull.number,
        state: pull.state,
        merged: pull.merged,
        draft: pull.draft,
        mergeable: pull.mergeable,
        mergeable_state: pull.mergeable_state,
        head_sha: pull.head_sha,
        base_ref: pull.base_ref,
    }))
}

pub async fn store(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<MergePull>,
) -> laravel::Result<Json<PullMerge>> {
    let session = GitHubSession::from_user(Some(user)).await;
    let Some(token) = session
        .token()
        .filter(|_| session.using_user_token())
        .map(str::to_string)
    else {
        return Err(laravel::abort_with(403, "Connect GitHub to merge pull requests."));
    };
    let forget = || github_cache::forget_pull(session.user_id(), &owner, &name, number);

    // The page's copy can be up to a minute old; never merge on it.
    let pull = fetch_pull(Some(&token), &owner, &name, number).await?;
    if pull.merged {
        forget().await;
        return Ok(Json(PullMerge {
            merged: true,
            sha: String::new(),
            status: "merged",
        }));
    }
    if pull.state != "open" {
        forget().await;
        return Err(laravel::abort_with(422, "This pull request is closed."));
    }
    if pull.head_sha != input.sha {
        forget().await;
        return Err(laravel::abort_with(
            409,
            "GitHub has a newer head for this pull request than the one you reviewed (new commits, or GitHub rebased it after its base merged). Reload and review before merging.",
        ));
    }
    if let Some(base_ref) = input.base_ref.as_deref()
        && base_ref != pull.base_ref
    {
        forget().await;
        return Err(laravel::abort_with(
            409,
            format!(
                "This pull request now targets {} instead of {base_ref} (GitHub retargets stacked pull requests when their base merges). Reload and review before merging.",
                pull.base_ref
            ),
        ));
    }

    let native_stack = match github_client::get_pull_stack(&token, &owner, &name, number).await {
        Ok(stack) => stack,
        Err(GitHubApiError::Status(401)) => return Err(session_expired()),
        Err(err) => {
            tracing::info!(owner = %owner, name = %name, number, error = %err, "Could not read native stack; merging as a single pull request");
            None
        }
    };
    if let Some(stack) = &native_stack {
        let below = stack.unmerged_below(number);
        if !below.is_empty() {
            let list = below.iter().map(|n| format!("#{n}")).collect::<Vec<_>>().join(", ");
            return Err(laravel::abort_with(
                422,
                format!(
                    "This pull request is stacked on {list}, which aren't merged yet. Use “Merge stack up to here” to merge them together."
                ),
            ));
        }
    }

    let request = PullMergeRequest {
        token: &token,
        owner: &owner,
        name: &name,
        number,
        merge_method: &input.merge_method,
        head_sha: &input.sha,
    };
    let result = pull_merging::merge(&request, native_stack.is_some(), ASYNC_MERGE_WAIT).await;
    forget().await;

    match result {
        Ok(MergeResult::Merged { sha }) => Ok(Json(PullMerge {
            merged: true,
            sha,
            status: "merged",
        })),
        Ok(MergeResult::Enqueued) => Ok(Json(PullMerge {
            merged: false,
            sha: String::new(),
            status: "enqueued",
        })),
        Ok(MergeResult::Pending) => Ok(Json(PullMerge {
            merged: false,
            sha: String::new(),
            status: "pending",
        })),
        Ok(MergeResult::Rejected { status, message }) => {
            tracing::info!(owner = %owner, name = %name, number, status, message = %message, "GitHub rejected pull request merge");
            let text = pull_merging::describe_rejection(status, &message, pull.mergeable.is_none());
            Err(laravel::abort_with(rejection_status(status), text))
        }
        Err(GitHubApiError::Status(401)) => Err(session_expired()),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to merge pull request");
            Err(laravel::abort_with(502, "GitHub could not be reached. Try again."))
        }
    }
}

async fn fetch_pull(token: Option<&str>, owner: &str, name: &str, number: u64) -> laravel::Result<GitHubPullDetail> {
    match github_client::get_pull(token, owner, name, number).await {
        Ok(Some(pull)) => Ok(pull),
        Ok(None) => Err(laravel::abort(404)),
        Err(GitHubApiError::Status(401)) => Err(session_expired()),
        Err(GitHubApiError::Status(403 | 404)) => Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to load pull request from GitHub");
            Err(laravel::abort_with(502, "GitHub could not be reached. Try again."))
        }
    }
}

fn rejection_status(github_status: u16) -> u16 {
    match github_status {
        405 | 400 | 422 => 422,
        409 => 409,
        403 | 404 => 403,
        _ => 502,
    }
}

fn session_expired() -> laravel::Error {
    laravel::abort_with(401, "Your GitHub session expired. Reconnect GitHub and try again.")
}
