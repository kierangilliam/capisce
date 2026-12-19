use laravel::model::{BelongsTo, model};
use laravel::time::Timestamp;

use crate::models::{Repository, User};

#[model]
pub struct PrFileReview {
    pub id: u64,
    pub repository_id: u64,
    pub user_id: u64,
    pub pull_number: i64,
    pub path: String,
    pub viewed_sha: String,
    pub viewed_base_sha: Option<String>,
    /// The reviewer un-marked this file: it stays unviewed even when a "viewed by default" glob matches it.
    #[default]
    pub unviewed: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub repository: BelongsTo<Repository>,
    #[belongs_to]
    pub user: BelongsTo<User>,
}

#[model]
pub struct PrItemReview {
    pub id: u64,
    pub repository_id: u64,
    pub user_id: u64,
    pub pull_number: i64,
    pub path: String,
    pub item_key: String,
    #[default]
    pub hidden: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub repository: BelongsTo<Repository>,
    #[belongs_to]
    pub user: BelongsTo<User>,
}
