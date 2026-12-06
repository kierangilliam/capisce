use laravel::auth::Auth;
use laravel::prelude::*;

use crate::models::{Repository, User};
use crate::services::github_cache::{self, CacheScope, CachedBlob};
use crate::services::github_client;

#[laravel::query]
pub struct BlobQuery {
    pub git_ref: Option<String>,
    pub path: Option<String>,
}

async fn resolve_scope(
    token: Option<&str>,
    user_id: Option<u64>,
    owner: &str,
    name: &str,
) -> laravel::Result<CacheScope> {
    match github_cache::get_repository(token, user_id, owner, name).await {
        Ok(Some(gh_repo)) => Ok(CacheScope::for_repository(gh_repo.private, user_id)),
        Ok(None) => Err(laravel::abort(404)),
        Err(github_client::GitHubApiError::Status(404)) => Err(laravel::abort(404)),
        Err(_) => Ok(user_id.map_or(CacheScope::Public, CacheScope::User)),
    }
}

pub async fn show(
    repository: Repository,
    Authenticated(user): Authenticated<User>,
    Query(query): Query<BlobQuery>,
) -> laravel::Result<Json<CachedBlob>> {
    let Some(path) = query.path.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let Some(token) = &user.github_token else {
        return Err(laravel::abort(401));
    };

    let scope = resolve_scope(
        Some(token.access.as_str()),
        Some(user.id),
        &repository.owner,
        &repository.name,
    )
    .await?;

    let git_ref = query.git_ref.unwrap_or(repository.default_branch);
    let blob = github_cache::read_rendered_blob(
        scope,
        Some(token.access.as_str()),
        &repository.owner,
        &repository.name,
        &git_ref,
        &path,
    )
    .await
    .map_err(|_| laravel::abort(502))?
    .ok_or_else(|| laravel::abort(404))?;

    Ok(Json(blob))
}

pub async fn show_by_slug(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<BlobQuery>,
) -> laravel::Result<Json<CachedBlob>> {
    let Some(path) = query.path.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let user = auth.user().await?;
    let user_id = user.as_ref().map(|u| u.id);
    let token = user
        .as_ref()
        .and_then(|u| u.github_token.as_ref().map(|t| t.access.clone()))
        .or_else(github_client::public_token);

    let scope = resolve_scope(token.as_deref(), user_id, &owner, &name).await?;
    let git_ref = query.git_ref.unwrap_or_else(|| "main".to_string());
    let blob = github_cache::read_rendered_blob(
        scope,
        token.as_deref(),
        &owner,
        &name,
        &git_ref,
        &path,
    )
    .await
    .map_err(|_| laravel::abort(502))?
    .ok_or_else(|| laravel::abort(404))?;

    Ok(Json(blob))
}

fn content_type_for_path(path: &str) -> &'static str {
    let ext = path
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

pub async fn raw_by_slug(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<BlobQuery>,
) -> laravel::Result<Response> {
    let Some(path) = query.path.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let user = auth.user().await?;
    let user_id = user.as_ref().map(|u| u.id);
    let token = user
        .as_ref()
        .and_then(|u| u.github_token.as_ref().map(|t| t.access.clone()))
        .or_else(github_client::public_token);

    let scope = resolve_scope(token.as_deref(), user_id, &owner, &name).await?;
    let git_ref = query.git_ref.unwrap_or_else(|| "main".to_string());
    let bytes = github_client::read_file_bytes(token.as_deref(), &owner, &name, &git_ref, &path)
        .await
        .map_err(|_| laravel::abort(502))?
        .ok_or_else(|| laravel::abort(404))?;

    let cache_control = match scope {
        CacheScope::Public if github_cache::is_commit_sha(&git_ref) => {
            "public, max-age=86400, immutable"
        }
        CacheScope::Public => "public, max-age=300",
        CacheScope::User(_) => "private, max-age=300",
    };

    Ok(bytes
        .with_header("content-type", content_type_for_path(&path))
        .with_header("cache-control", cache_control)
        .with_header("content-security-policy", "default-src 'none'; sandbox"))
}
