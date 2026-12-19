use laravel::model::{create, update};
use laravel::prelude::*;

use crate::http::handlers::repositories::authorize_reader;
use crate::models::{BranchRead, Repository, User};

#[laravel::input]
#[validate(authenticated)]
pub struct MarkBranchRead {
    #[validate(required)]
    pub branch: String,
    #[validate(required)]
    pub path: String,
    pub item_key: Option<String>,
    #[validate(required)]
    pub content_hash: String,
    pub source: Option<String>,
}

pub async fn store(
    Authenticated(user): Authenticated<User>,
    repository: Repository,
    Valid(input): Valid<MarkBranchRead>,
) -> laravel::Result<Json<BranchRead>> {
    authorize_reader(&user, &repository).await?;
    let item_key = input.item_key.unwrap_or_default();
    let source = input.source.unwrap_or_else(|| "manual".to_string());

    let existing = BranchRead::query()
        .filter(
            BranchRead::repository_id.eq(repository.id)
                & BranchRead::user_id.eq(user.id)
                & BranchRead::branch.eq(&input.branch)
                & BranchRead::path.eq(&input.path)
                & BranchRead::item_key.eq(&item_key),
        )
        .first()
        .await?;

    let record = if let Some(mut read) = existing {
        update!(read {
            content_hash: input.content_hash,
            source,
            read_at: laravel::now(),
        })
        .await?;
        read
    } else {
        create!(BranchRead {
            repository_id: repository.id,
            user_id: user.id,
            branch: input.branch,
            path: input.path,
            item_key,
            content_hash: input.content_hash,
            source,
            read_at: laravel::now(),
        })
        .await?
    };

    Ok(Json(record))
}

#[laravel::input]
#[validate(authenticated)]
pub struct UnmarkBranchReads {
    #[validate(required)]
    pub branch: String,
    pub paths: Vec<String>,
}

/// Unmarks files as read on a branch, so they count as unread again.
pub async fn destroy(
    Authenticated(user): Authenticated<User>,
    repository: Repository,
    Valid(input): Valid<UnmarkBranchReads>,
) -> laravel::Result<Json<serde_json::Value>> {
    authorize_reader(&user, &repository).await?;
    let reads = BranchRead::query()
        .filter(
            BranchRead::repository_id.eq(repository.id)
                & BranchRead::user_id.eq(user.id)
                & BranchRead::branch.eq(&input.branch)
                & BranchRead::item_key.eq("")
                & BranchRead::path.is_in(input.paths),
        )
        .get()
        .await?;

    let unmarked = reads.len();
    for read in reads {
        read.delete().await?;
    }

    Ok(Json(serde_json::json!({ "unmarked": unmarked })))
}
