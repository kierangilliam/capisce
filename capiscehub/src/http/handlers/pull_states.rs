use laravel::prelude::*;
use serde::Serialize;

use crate::models::User;
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::{self, GitHubApiError, WriteOutcome};

#[laravel::input]
#[validate(authenticated)]
pub struct UpdatePullState {
    #[validate(required, one_of("open", "closed"))]
    pub state: String,
}

#[derive(Debug, Serialize)]
pub struct PullState {
    pub number: u64,
    pub state: String,
}

/// Closes or reopens a pull request on GitHub.
pub async fn update(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<UpdatePullState>,
) -> laravel::Result<Json<PullState>> {
    let session = GitHubSession::from_user(Some(user)).await;
    let Some(token) = session
        .token()
        .filter(|_| session.using_user_token())
        .map(str::to_string)
    else {
        return Err(laravel::abort_with(
            403,
            "Connect GitHub to close or reopen pull requests.",
        ));
    };

    let pull = match github_client::get_pull(Some(&token), &owner, &name, number).await {
        Ok(Some(pull)) => pull,
        Ok(None) | Err(GitHubApiError::Status(403 | 404)) => return Err(laravel::abort(404)),
        Err(GitHubApiError::Status(401)) => return Err(session_expired()),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to load pull request from GitHub");
            return Err(laravel::abort_with(502, "GitHub could not be reached. Try again."));
        }
    };
    if pull.merged {
        return Err(laravel::abort_with(422, "This pull request is already merged."));
    }

    let outcome = if pull.state == input.state {
        Ok(WriteOutcome::Done)
    } else {
        github_client::update_pull_state(&token, &owner, &name, number, &input.state).await
    };
    github_cache::forget_pull(session.user_id(), &owner, &name, number).await;

    match outcome {
        Ok(WriteOutcome::Done) => Ok(Json(PullState {
            number,
            state: input.state,
        })),
        Ok(WriteOutcome::Rejected { status, message }) => {
            tracing::info!(owner = %owner, name = %name, number, status, message = %message, "GitHub rejected pull request state change");
            let text = if matches!(status, 403 | 404) {
                "You don’t have permission to change this pull request on GitHub.".to_string()
            } else if message.is_empty() {
                format!("GitHub refused the change ({status}).")
            } else {
                message
            };
            Err(laravel::abort_with(
                if matches!(status, 403 | 404) { 403 } else { 422 },
                text,
            ))
        }
        Err(GitHubApiError::Status(401)) => Err(session_expired()),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to change pull request state");
            Err(laravel::abort_with(502, "GitHub could not be reached. Try again."))
        }
    }
}

fn session_expired() -> laravel::Error {
    laravel::abort_with(401, "Your GitHub session expired. Reconnect GitHub and try again.")
}
