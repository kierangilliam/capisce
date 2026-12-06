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
    #[default]
    pub reviewed_items_json: String,
    #[default]
    pub hidden_items_json: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub repository: BelongsTo<Repository>,
    #[belongs_to]
    pub user: BelongsTo<User>,
}
