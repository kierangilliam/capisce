use laravel::model::update;
use laravel::prelude::*;
use laravel::time::Timestamp;

use crate::models::{Comment, CommentPolicy, User};

pub async fn store(
    mut comment: Comment,
    Authenticated(user): Authenticated<User>,
) -> laravel::Result<Json<Comment>> {
    user.authorize(CommentPolicy::update, &comment).await?;

    update!(comment {
        resolved_at: Some(laravel::now()),
    })
    .await?;

    Ok(Json(comment))
}

pub async fn destroy(
    mut comment: Comment,
    Authenticated(user): Authenticated<User>,
) -> laravel::Result<Json<Comment>> {
    user.authorize(CommentPolicy::update, &comment).await?;

    update!(comment {
        resolved_at: None::<Timestamp>,
    })
    .await?;

    Ok(Json(comment))
}
