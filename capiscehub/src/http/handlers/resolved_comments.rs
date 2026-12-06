use laravel::model::update;
use laravel::prelude::*;
use laravel::time::Timestamp;

use crate::models::{Comment, User};

pub async fn store(
    mut comment: Comment,
    Authenticated(user): Authenticated<User>,
) -> laravel::Result<Json<Comment>> {
    if comment.user_id != user.id {
        return Err(laravel::abort(404));
    }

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
    if comment.user_id != user.id {
        return Err(laravel::abort(404));
    }

    update!(comment {
        resolved_at: None::<Timestamp>,
    })
    .await?;

    Ok(Json(comment))
}
