use laravel::model::{BelongsTo, model};
use laravel::time::Timestamp;

use crate::models::Repository;

#[model]
pub struct RepositoryViewedGlob {
    pub id: u64,
    pub repository_id: u64,
    pub pattern: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,

    #[belongs_to]
    pub repository: BelongsTo<Repository>,
}
