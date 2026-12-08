use std::time::{Duration, Instant};

use laravel::task;

use crate::services::github_client::{self, AsyncMergeOutcome, AsyncMergeStatus, GitHubApiError, PullMergeOutcome};

/// One pull request merge, pinned to the head sha the user reviewed.
pub struct PullMergeRequest<'a> {
    pub token: &'a str,
    pub owner: &'a str,
    pub name: &'a str,
    pub number: u64,
    pub merge_method: &'a str,
    pub head_sha: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeResult {
    Merged {
        sha: String,
    },
    /// GitHub put the pull request (and any stack below it) into the merge queue.
    Enqueued,
    /// GitHub accepted an asynchronous merge that had not finished within the wait budget.
    Pending,
    Rejected {
        status: u16,
        message: String,
    },
}

/// Merges through the synchronous endpoint, switching to GitHub's asynchronous one for pull
/// requests in a native stack (the synchronous endpoint refuses those), and waits up to `wait`
/// for an asynchronous merge to finish.
pub async fn merge(
    request: &PullMergeRequest<'_>,
    native_stack: bool,
    wait: Duration,
) -> Result<MergeResult, GitHubApiError> {
    if !native_stack {
        match github_client::merge_pull(
            request.token,
            request.owner,
            request.name,
            request.number,
            request.merge_method,
            request.head_sha,
        )
        .await?
        {
            PullMergeOutcome::Merged { sha } => return Ok(MergeResult::Merged { sha }),
            PullMergeOutcome::Rejected { status, message } if !github_client::requires_async_merge(&message) => {
                return Ok(MergeResult::Rejected { status, message });
            }
            PullMergeOutcome::Rejected { .. } => {}
        }
    }

    let mut merge = match github_client::merge_pull_async(
        request.token,
        request.owner,
        request.name,
        request.number,
        request.merge_method,
        request.head_sha,
    )
    .await?
    {
        AsyncMergeOutcome::Accepted(merge) => merge,
        AsyncMergeOutcome::Rejected { status, message } => return Ok(MergeResult::Rejected { status, message }),
    };

    let uuid = merge.uuid.clone();
    let started = Instant::now();
    for attempt in 0.. {
        match merge.status {
            AsyncMergeStatus::Merged => {
                return Ok(MergeResult::Merged {
                    sha: merge.sha.unwrap_or_default(),
                });
            }
            AsyncMergeStatus::Enqueued => return Ok(MergeResult::Enqueued),
            AsyncMergeStatus::Failed => {
                return Ok(MergeResult::Rejected {
                    status: 422,
                    message: merge.message,
                });
            }
            AsyncMergeStatus::Pending => {}
        }
        let Some(uuid) = uuid.as_deref() else {
            return Ok(MergeResult::Pending);
        };
        let delay = poll_delay(attempt);
        if started.elapsed() + delay > wait {
            return Ok(MergeResult::Pending);
        }
        task::sleep(delay).await;
        merge =
            github_client::get_async_merge(request.token, request.owner, request.name, request.number, uuid).await?;
    }
    Ok(MergeResult::Pending)
}

/// Backoff between polls of GitHub while it works in the background.
pub fn poll_delay(attempt: u32) -> Duration {
    const DELAYS_MS: [u64; 5] = [500, 1_000, 2_000, 3_000, 5_000];
    Duration::from_millis(DELAYS_MS[(attempt as usize).min(DELAYS_MS.len() - 1)])
}

/// A user-facing explanation of why GitHub refused a merge.
pub fn describe_rejection(status: u16, github_message: &str, mergeable_unknown: bool) -> String {
    let lower = github_message.to_ascii_lowercase();
    match status {
        405 if mergeable_unknown => {
            "GitHub is still checking whether this pull request can be merged (this happens right after its base changes). Try again in a few seconds.".to_string()
        }
        405 => with_detail("This pull request can't be merged", github_message),
        409 if lower.contains("enqueued") || lower.contains("already") => {
            "A merge for this pull request is already in progress on GitHub.".to_string()
        }
        409 => "GitHub has a newer head for this pull request than the one you reviewed (new commits, or GitHub rebased it after its base merged). Reload and review before merging.".to_string(),
        403 | 404 => "You don't have permission to merge pull requests in this repository.".to_string(),
        400 | 422 => with_detail("GitHub refused the merge", github_message),
        _ => with_detail("GitHub returned an unexpected error", github_message),
    }
}

fn with_detail(summary: &str, github_message: &str) -> String {
    if github_message.is_empty() {
        format!("{summary}.")
    } else {
        format!("{summary}: {github_message}")
    }
}
