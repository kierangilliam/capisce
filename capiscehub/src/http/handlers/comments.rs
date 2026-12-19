use laravel::model::create;
use laravel::prelude::*;

use crate::http::handlers::repositories::authorize_reader;
use crate::models::{Comment, Repository, User};

#[laravel::query]
pub struct CommentQuery {
    pub pull_number: Option<i64>,
    pub branch: Option<String>,
    pub path: Option<String>,
    pub unresolved_only: Option<bool>,
}

#[laravel::input]
#[validate(authenticated)]
pub struct NewComment {
    pub pull_number: Option<i64>,
    #[validate(required)]
    pub branch: String,
    #[validate(required)]
    pub path: String,
    pub item_key: Option<String>,
    pub line: i64,
    #[validate(one_of("LEFT", "RIGHT"))]
    pub side: Option<String>,
    #[validate(required)]
    pub commit_sha: String,
    pub code_snippet: Option<String>,
    pub parent_id: Option<i64>,
    #[validate(required)]
    pub body: String,
}

pub async fn index(
    Authenticated(user): Authenticated<User>,
    repository: Repository,
    Query(query): Query<CommentQuery>,
) -> laravel::Result<Json<Vec<Comment>>> {
    authorize_reader(&user, &repository).await?;
    let mut builder = Comment::query()
        .filter(Comment::repository_id.eq(repository.id) & Comment::user_id.eq(user.id))
        .order_by(Comment::created_at.asc());

    if let Some(pull_number) = query.pull_number {
        builder = builder.filter(Comment::pull_number.eq(pull_number));
    } else {
        // Branch views show head code; LEFT comments point at lines in a PR's base version.
        builder = builder.filter(Comment::side.eq("RIGHT"));
    }

    if let (None, Some(branch)) = (query.pull_number, query.branch) {
        if branch == repository.default_branch {
            builder = builder.filter(
                Comment::branch.eq(&branch)
                    | (Comment::carried_to_main.eq(true) & Comment::resolved_at.is_null()),
            );
        } else {
            builder = builder.filter(Comment::branch.eq(branch));
        }
    }

    if let Some(path) = query.path {
        builder = builder.filter(Comment::path.eq(path));
    }

    if query.unresolved_only.unwrap_or(false) {
        builder = builder.filter(Comment::resolved_at.is_null());
    }

    let comments = builder.get().await?;
    Ok(Json(comments))
}

pub async fn store(
    Authenticated(user): Authenticated<User>,
    repository: Repository,
    Valid(input): Valid<NewComment>,
) -> laravel::Result<Json<Comment>> {
    authorize_reader(&user, &repository).await?;
    let comment = create!(Comment {
        repository_id: repository.id,
        user_id: user.id,
        pull_number: input.pull_number,
        branch: input.branch,
        path: input.path,
        item_key: input.item_key,
        line: input.line,
        side: input.side.unwrap_or_else(|| "RIGHT".to_string()),
        commit_sha: input.commit_sha,
        code_snippet: input.code_snippet,
        parent_id: input.parent_id,
        author_kind: "user",
        body: input.body,
        carried_to_main: false,
    })
    .await?;

    Ok(Json(comment))
}
