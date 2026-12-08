use laravel::auth::{Access, policy};
use laravel::db::Json;
use laravel::model::{BelongsTo, model};
use laravel::prelude::*;
use laravel::time::Timestamp;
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
