use laravel::auth::Auth;
use laravel::prelude::*;
use serde_json::json;

use super::repository_blobs::resolve_scope;
use crate::models::User;
use crate::services::code_search::{self, InvalidPattern, SearchOptions};
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::GitHubApiError;

#[laravel::query]
pub struct SearchQuery {
    pub git_ref: Option<String>,
    pub query: Option<String>,
    #[default]
    pub case_sensitive: bool,
    #[default]
    pub regex: bool,
    pub include: Option<String>,
    pub exclude: Option<String>,
}

fn split_globs(globs: Option<String>) -> Vec<String> {
    globs
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|glob| !glob.is_empty())
        .map(str::to_string)
        .collect()
}

fn github_failure(owner: &str, name: &str, err: GitHubApiError) -> laravel::Error {
    match err {
        GitHubApiError::Status(404) => laravel::abort(404),
        other => {
            tracing::warn!(owner, name, error = %other, "Failed to load repository contents for search");
            laravel::abort(502)
        }
    }
}

pub async fn index(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<SearchQuery>,
) -> laravel::Result<Response> {
    let Some(pattern) = query.query.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let mut scope = resolve_scope(&mut session, &owner, &name).await?;
    let git_ref = query.git_ref.unwrap_or_else(|| "main".to_string());

    let sha = if github_cache::is_commit_sha(&git_ref) {
        git_ref
    } else {
        session
            .call_scoped(&mut scope, |scope, token| {
                let (owner, name, git_ref) = (owner.clone(), name.clone(), git_ref.clone());
                async move { github_cache::resolve_branch_sha(scope, token.as_deref(), &owner, &name, &git_ref).await }
            })
            .await
            .map_err(|err| github_failure(&owner, &name, err))?
    };

    let snapshot = session
        .call_scoped(&mut scope, |scope, token| {
            let (owner, name, sha) = (owner.clone(), name.clone(), sha.clone());
            async move { code_search::load_snapshot(scope, token.as_deref(), &owner, &name, &sha).await }
        })
        .await
        .map_err(|err| github_failure(&owner, &name, err))?;

    let options = SearchOptions {
        query: pattern,
        case_sensitive: query.case_sensitive,
        regex: query.regex,
        include: split_globs(query.include),
        exclude: split_globs(query.exclude),
    };
    let outcome = tokio::task::spawn_blocking(move || code_search::search(&snapshot, &options))
        .await
        .map_err(|err| laravel::Error::new(500, err))?;

    match outcome {
        Ok(results) => Ok(Json(json!({ "sha": sha, "results": results })).into_response()),
        Err(InvalidPattern(message)) => {
            Ok((StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": message }))).into_response())
        }
    }
}
