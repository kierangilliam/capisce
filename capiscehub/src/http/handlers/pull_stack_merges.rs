use laravel::db::Json as JsonColumn;
use laravel::model::create;
use laravel::prelude::*;

use crate::http::handlers::repositories::detect_pull_stack;
use crate::jobs::MergePullStack;
use crate::models::{StackMerge, StackMergePolicy, StackMergeStatus, StackMergeStep, StackMergeStepStatus, User};
use crate::services::github_auth::GitHubSession;
use crate::services::github_client::{self, GitHubApiError};

#[laravel::input]
#[validate(authenticated)]
pub struct MergePullStackInput {
    #[validate(required, one_of("merge", "squash", "rebase"))]
    pub merge_method: String,
    pub delete_branches: bool,
    /// The pull requests the user is merging, bottom first, with the heads they reviewed.
    pub pulls: Vec<ExpectedStackPull>,
}

#[laravel::input]
pub struct ExpectedStackPull {
    pub number: u64,
    #[validate(required)]
    pub head_sha: String,
}

/// Starts a "Merge stack up to here" for `number`: everything beneath it in the stack, then itself.
pub async fn store(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<MergePullStackInput>,
) -> laravel::Result<Response> {
    let user_id = user.id;
    let session = GitHubSession::from_user(Some(user)).await;
    let Some(token) = session
        .token()
        .filter(|_| session.using_user_token())
        .map(str::to_string)
    else {
        return Err(laravel::abort_with(403, "Connect GitHub to merge pull requests."));
    };

    let pull = match github_client::get_pull(Some(&token), &owner, &name, number).await {
        Ok(Some(pull)) => pull,
        Ok(None) => return Err(laravel::abort(404)),
        Err(GitHubApiError::Status(401)) => {
            return Err(laravel::abort_with(
                401,
                "Your GitHub session expired. Reconnect GitHub and try again.",
            ));
        }
        Err(_) => return Err(laravel::abort_with(502, "GitHub could not be reached. Try again.")),
    };
    let open_pulls = github_client::list_pulls(Some(&token), &owner, &name, "open")
        .await
        .map_err(|_| laravel::abort_with(502, "GitHub could not be reached. Try again."))?;

    let stack = detect_pull_stack(&pull, &open_pulls)
        .filter(|stack| stack.position > 1)
        .ok_or_else(|| laravel::abort_with(422, "This pull request isn't stacked on other open pull requests."))?;
    let chain = &stack.pulls[..stack.position];

    let matches_review = chain.len() == input.pulls.len()
        && chain
            .iter()
            .zip(&input.pulls)
            .all(|(entry, expected)| entry.number == expected.number && entry.head_sha == expected.head_sha);
    if !matches_review {
        return Err(laravel::abort_with(
            409,
            "The stack changed on GitHub since this page loaded (new commits, a merged or retargeted pull request). Reload and review before merging.",
        ));
    }

    // One stack merge per repository at a time. A run that will never finish (its job was lost, or no
    // queue worker is running) is marked failed here instead of blocking every merge after it.
    let unfinished = StackMerge::query()
        .filter(
            StackMerge::user_id.eq(user_id)
                & StackMerge::owner.eq(owner.as_str())
                & StackMerge::name.eq(name.as_str())
                & StackMerge::status.is_in([StackMergeStatus::Queued, StackMergeStatus::Running]),
        )
        .get()
        .await?;
    for run in unfinished {
        let run = run.expire_if_abandoned().await?;
        if !run.status.finished() {
            // The run comes back with the conflict so the page can follow it instead of dead-ending.
            let message = format!(
                "Your stack merge up to #{} is still running in this repository. Wait for it to finish.",
                run.pull_number
            );
            return Ok((
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "message": message, "stack_merge": run })),
            )
                .into_response());
        }
    }

    let steps: Vec<StackMergeStep> = chain
        .iter()
        .map(|entry| StackMergeStep {
            number: entry.number,
            title: entry.title.clone(),
            head_ref: entry.head_ref.clone(),
            head_sha: entry.head_sha.clone(),
            status: StackMergeStepStatus::Pending,
            message: None,
        })
        .collect();
    let steps = JsonColumn(steps);
    let run = create!(StackMerge {
        user_id,
        owner: owner.as_str(),
        name: name.as_str(),
        pull_number: number as i64,
        base_branch: stack.base_branch.as_str(),
        merge_method: input.merge_method.as_str(),
        delete_branches: input.delete_branches,
        status: StackMergeStatus::Queued,
        steps,
    })
    .await?;

    MergePullStack { stack_merge_id: run.id }.dispatch().await?;

    Ok(Json(StackMerge::find_or_fail(run.id).await?).into_response())
}

pub async fn show(
    stack_merge: StackMerge,
    Authenticated(user): Authenticated<User>,
) -> laravel::Result<Json<StackMerge>> {
    user.authorize(StackMergePolicy::view, &stack_merge).await?;
    Ok(Json(stack_merge.expire_if_abandoned().await?))
}
