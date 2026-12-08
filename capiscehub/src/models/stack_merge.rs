use laravel::auth::{Access, policy};
use laravel::db::Json;
use laravel::model::{BelongsTo, model, update};
use laravel::prelude::*;
use laravel::time::{SignedDuration, Timestamp};
use serde::{Deserialize, Serialize};

use crate::models::User;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Enum)]
#[serde(rename_all = "snake_case")]
pub enum StackMergeStatus {
    Queued,
    Running,
    Merged,
    /// GitHub accepted the stack into the repository's merge queue.
    Enqueued,
    Failed,
}

impl StackMergeStatus {
    pub fn finished(self) -> bool {
        matches!(self, Self::Merged | Self::Enqueued | Self::Failed)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StackMergeStepStatus {
    Pending,
    Merging,
    Merged,
    Enqueued,
    Failed,
}

/// One pull request of the stack, bottom first, with the head the user reviewed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StackMergeStep {
    pub number: u64,
    pub title: String,
    pub head_ref: String,
    pub head_sha: String,
    pub status: StackMergeStepStatus,
    #[serde(default)]
    pub message: Option<String>,
}

/// A "Merge stack up to here" run: merges `steps` bottom to top into `base_branch`.
#[model]
pub struct StackMerge {
    pub id: u64,
    pub user_id: u64,
    pub owner: String,
    pub name: String,
    pub pull_number: i64,
    pub base_branch: String,
    pub merge_method: String,
    #[default]
    pub delete_branches: bool,
    /// `native` when GitHub merged its own stack, `sequential` when we merged one PR at a time.
    #[default]
    pub mode: String,
    pub status: StackMergeStatus,
    pub message: Option<String>,
    pub steps: Json<Vec<StackMergeStep>>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub user: BelongsTo<User>,
}

/// A queued run no worker picked up within this long is never going to start (no queue worker is running).
const QUEUED_ABANDONED_AFTER: SignedDuration = SignedDuration::from_mins(5);
/// The merge job times out after 30 minutes, so a run still "running" past that lost its worker.
const RUNNING_ABANDONED_AFTER: SignedDuration = SignedDuration::from_mins(31);

impl StackMerge {
    /// Why an unfinished run will never finish on its own, if it won't.
    pub fn abandoned_reason(&self, now: Timestamp) -> Option<&'static str> {
        match self.status {
            StackMergeStatus::Queued if now.duration_since(self.created_at) > QUEUED_ABANDONED_AFTER => Some(
                "This stack merge never started: no queue worker picked it up. Nothing was merged; start it again.",
            ),
            StackMergeStatus::Running if now.duration_since(self.updated_at) > RUNNING_ABANDONED_AFTER => {
                Some("This stack merge stopped responding. Check the pull requests on GitHub, then start it again.")
            }
            _ => None,
        }
    }

    /// Marks an abandoned run failed, so it neither blocks new stack merges nor keeps the page polling.
    pub async fn expire_if_abandoned(mut self) -> laravel::Result<Self> {
        if let Some(reason) = self.abandoned_reason(laravel::now().timestamp()) {
            let run = &mut self;
            update!(run {
                status: StackMergeStatus::Failed,
                message: Some(reason.to_string())
            })
            .await?;
        }
        Ok(self)
    }
}

pub struct StackMergePolicy;

#[policy]
impl StackMergePolicy {
    pub fn view(user: &User, stack_merge: &StackMerge) -> Access {
        if user.id == stack_merge.user_id {
            Access::allow()
        } else {
            Access::deny_as_not_found()
        }
    }
}
