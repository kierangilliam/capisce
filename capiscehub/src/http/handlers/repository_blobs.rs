use laravel::auth::Auth;
use laravel::prelude::*;
use serde::Serialize;

use crate::models::{Repository, User};
use crate::services::capisce_config::{CompiledCapisceConfig, TransformRule};
use crate::services::github_client;
use crate::services::transform_sandbox::run_js_transform;

#[laravel::query]
pub struct BlobQuery {
    pub git_ref: Option<String>,
    pub path: Option<String>,
}

#[derive(Serialize)]
pub struct BlobResponse {
    pub path: String,
    pub git_ref: String,
    pub raw: String,
    pub transformed: Option<String>,
    pub transform_error: Option<String>,
}

async fn load_blob(
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: String,
    path: String,
) -> laravel::Result<Json<BlobResponse>> {
    let raw = github_client::read_file(token, owner, name, &git_ref, &path)
        .await
        .map_err(|_| laravel::abort(502))?
        .ok_or_else(|| laravel::abort(404))?;

    let mut transformed = None;
    let mut transform_error = None;

    if let Ok(Some(toml_text)) =
        github_client::read_file(token, owner, name, &git_ref, ".capisce/config.toml").await
        && let Ok(config) = CompiledCapisceConfig::parse(&toml_text)
        && let Some(TransformRule::Script { script }) = config.transform_for(&path)
    {
        let script_path = format!(".capisce/{}", script.trim_start_matches('/'));
        if let Ok(Some(js_source)) =
            github_client::read_file(token, owner, name, &git_ref, &script_path).await
        {
            match run_js_transform(&js_source, &raw, &path) {
                Ok(output) => transformed = Some(output.text),
                Err(error) => transform_error = Some(error.to_string()),
            }
        }
    }

    Ok(Json(BlobResponse {
        path,
        git_ref,
        raw,
        transformed,
        transform_error,
    }))
}

pub async fn show(
    repository: Repository,
    Authenticated(user): Authenticated<User>,
    Query(query): Query<BlobQuery>,
) -> laravel::Result<Json<BlobResponse>> {
    let Some(path) = query.path.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let Some(token) = &user.github_token else {
        return Err(laravel::abort(401));
    };

    let git_ref = query.git_ref.unwrap_or(repository.default_branch);
    load_blob(
        Some(token.access.as_str()),
        &repository.owner,
        &repository.name,
        git_ref,
        path,
    )
    .await
}

pub async fn show_by_slug(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<BlobQuery>,
) -> laravel::Result<Json<BlobResponse>> {
    let Some(path) = query.path.filter(|value| !value.is_empty()) else {
        return Err(laravel::abort(400));
    };
    let user = auth.user().await?;
    let token = user
        .as_ref()
        .and_then(|u| u.github_token.as_ref().map(|t| t.access.clone()))
        .or_else(github_client::public_token);

    let git_ref = query.git_ref.unwrap_or_else(|| "main".to_string());
    load_blob(token.as_deref(), &owner, &name, git_ref, path).await
}
