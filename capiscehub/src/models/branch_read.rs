use laravel::model::{BelongsTo, model};
use laravel::time::Timestamp;

use crate::models::{Repository, User};

#[model]
pub struct BranchRead {
    pub id: u64,
    pub repository_id: u64,
    pub user_id: u64,
    pub branch: String,
    pub path: String,
    #[default]
    pub item_key: String,
    pub content_hash: String,
    #[default]
    pub source: String,
    pub read_at: Timestamp,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub repository: BelongsTo<Repository>,
    #[belongs_to]
    pub user: BelongsTo<User>,
}
