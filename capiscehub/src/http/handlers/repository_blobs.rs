use laravel::auth::Auth;
use laravel::prelude::*;

use crate::models::{Repository, User};
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache::{self, CacheScope, CachedBlob};
use crate::services::github_client::{self, GitHubApiError};
use crate::services::transforms::Flavor;

#[laravel::query]
pub struct BlobQuery {
    pub git_ref: Option<String>,
    pub path: Option<String>,
    /// Pseudocode flavor; defaults to the signed-in user's choice. Signed-out readers pass theirs.
    pub flavor: Option<String>,
}

fn flavor_for(requested: Option<&str>, user: Option<&User>) -> Flavor {
    requested
        .and_then(Flavor::from_name)
        .unwrap_or_else(|| Flavor::for_user(user))
}

/// Resolves the cache scope for a repository the session can see; 404 when it cannot see it.
pub async fn resolve_scope(
    session: &mut GitHubSession,
    owner: &str,
    name: &str,
) -> laravel::Result<CacheScope> {
    let user_id = session.user_id();
    match session
        .call(|token| async move {
            github_cache::get_repository(token.as_deref(), user_id, owner, name).await
        })
        .await
    {
        Ok(Some(gh_repo)) => Ok(CacheScope::for_repository(gh_repo.private, session.user_id())),
        Ok(None) | Err(GitHubApiError::Status(404)) => Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner, name, error = %err, "Failed to resolve GitHub repository scope for blob request");
            if session.using_user_token() {
                Ok(session.user_id().map_or(CacheScope::Public, CacheScope::User))
            } else {
                Ok(CacheScope::Public)
            }
        }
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
    let flavor = flavor_for(query.flavor.as_deref(), Some(&user));
    let mut session = GitHubSession::from_user(Some(user)).await;
    if !session.using_user_token() {
        return Err(laravel::abort(401));
    }

    let scope = resolve_scope(&mut session, &repository.owner, &repository.name).await?;
    let git_ref = query.git_ref.unwrap_or(repository.default_branch);
    let blob = session
        .call_authenticated(|token| {
            let owner = repository.owner.clone();
            let name = repository.name.clone();
            let git_ref = git_ref.clone();
            let path = path.clone();
            async move {
                github_cache::read_rendered_blob(scope, Some(&token), &owner, &name, &git_ref, &path, flavor)
                    .await
            }
        })
        .await
        .map_err(|err| match err {
            GitHubApiError::Status(401) => laravel::abort(401),
            GitHubApiError::Status(404) => laravel::abort(404),
            other => {
                tracing::warn!(owner = %repository.owner, name = %repository.name, path = %path, error = %other, "Failed to fetch repository blob from GitHub");
                laravel::abort(502)
            }
        })?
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
    let flavor = flavor_for(query.flavor.as_deref(), user.as_ref());
    let mut session = GitHubSession::from_user(user).await;

    let git_ref = query.git_ref.unwrap_or_else(|| "main".to_string());
    let blob = read_visible_blob(&mut session, &owner, &name, &git_ref, &path, flavor).await?;
    Ok(Json(blob))
}

/// Reads a file the session can see, with its transform applied (shared with the MCP tools).
pub async fn read_visible_blob(
    session: &mut GitHubSession,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
    flavor: Flavor,
) -> laravel::Result<CachedBlob> {
    let mut scope = resolve_scope(session, owner, name).await?;
    session
        .call_scoped(&mut scope, |scope, token| async move {
            github_cache::read_rendered_blob(scope, token.as_deref(), owner, name, git_ref, path, flavor)
                .await
        })
        .await
        .map_err(|err| match err {
            GitHubApiError::Status(404) => laravel::abort(404),
            other => {
                tracing::warn!(owner = %owner, name = %name, path = %path, error = %other, "Failed to fetch blob by slug from GitHub");
                laravel::abort(502)
            }
        })?
        .ok_or_else(|| laravel::abort(404))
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
        "bmp" => "image/bmp",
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
    let mut session = GitHubSession::from_user(user).await;

    let scope = resolve_scope(&mut session, &owner, &name).await?;
    let git_ref = query.git_ref.unwrap_or_else(|| "main".to_string());
    let bytes = session
        .call(|token| {
            let owner = owner.clone();
            let name = name.clone();
            let git_ref = git_ref.clone();
            let path = path.clone();
            async move {
                github_client::read_file_bytes(token.as_deref(), &owner, &name, &git_ref, &path)
                    .await
            }
        })
        .await
        .map_err(|err| match err {
            GitHubApiError::Status(404) => laravel::abort(404),
            other => {
                tracing::warn!(owner = %owner, name = %name, path = %path, error = %other, "Failed to fetch raw file from GitHub");
                laravel::abort(502)
            }
        })?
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
