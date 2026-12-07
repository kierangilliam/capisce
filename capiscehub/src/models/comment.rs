use laravel::auth::{Access, policy};
use laravel::model::{BelongsTo, model};
use laravel::time::Timestamp;

use crate::models::{Repository, User};

#[model]
pub struct Comment {
    pub id: u64,
    pub repository_id: u64,
    pub user_id: u64,
    pub pull_number: Option<i64>,
    pub branch: String,
    pub path: String,
    pub item_key: Option<String>,
    pub line: i64,
    /// `LEFT`: `line` is in the PR base (a deleted line); `RIGHT`: in `commit_sha`.
    #[default]
    pub side: String,
    pub commit_sha: String,
    pub code_snippet: Option<String>,
    pub parent_id: Option<i64>,
    #[default]
    pub author_kind: String,
    pub body: String,
    #[default]
    pub carried_to_main: bool,
    pub resolved_at: Option<Timestamp>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub repository: BelongsTo<Repository>,
    #[belongs_to]
    pub user: BelongsTo<User>,
}

pub struct CommentPolicy;

#[policy]
impl CommentPolicy {
    pub fn update(user: &User, comment: &Comment) -> Access {
        if user.id == comment.user_id {
            Access::allow()
        } else {
            Access::deny_as_not_found()
        }
    }
}
