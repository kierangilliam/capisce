use std::collections::HashMap;

use laravel::auth::Auth;
use laravel::inertia::{self, Page, props};
use laravel::model::create;
use laravel::prelude::*;
use serde::Serialize;

use crate::models::{BranchRead, Repository, User};
use crate::services::capisce_config::CompiledCapisceConfig;
use crate::services::comprehension::{ReadMark, summarize_comprehension};
use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client;

#[laravel::input]
#[validate(authenticated)]
pub struct NewRepository {
    #[validate(required)]
    pub owner: String,
    #[validate(required)]
    pub name: String,
    pub default_branch: Option<String>,
}

#[laravel::query]
pub struct PullsQuery {
    pub state: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RepositoryView {
    pub id: Option<u64>,
    pub owner: String,
    pub name: String,
    pub default_branch: String,
    pub description: Option<String>,
    pub html_url: String,
}

impl From<Repository> for RepositoryView {
    fn from(repo: Repository) -> Self {
        let html_url = format!("https://github.com/{}/{}", repo.owner, repo.name);
        Self {
            id: Some(repo.id),
            owner: repo.owner,
            name: repo.name,
            default_branch: repo.default_branch,
            description: None,
            html_url,
        }
    }
}

fn resolve_token(user: Option<&User>) -> Option<String> {
    user.and_then(|u| u.github_token.as_ref().map(|token| token.access.clone()))
        .or_else(github_client::public_token)
}

async fn resolve_repository(
    owner: &str,
    name: &str,
    token: Option<&str>,
    user_id: Option<u64>,
) -> laravel::Result<(RepositoryView, CacheScope)> {
    if let Some(repository) = Repository::query()
        .filter(Repository::owner.eq(owner) & Repository::name.eq(name))
        .first()
        .await?
    {
        let scope = match github_cache::get_repository(token, user_id, owner, name).await {
            Ok(Some(gh_repo)) => CacheScope::for_repository(gh_repo.private, user_id),
            _ => user_id.map_or(CacheScope::Public, CacheScope::User),
        };
        return Ok((RepositoryView::from(repository), scope));
    }

    match github_cache::get_repository(token, user_id, owner, name).await {
        Ok(Some(gh_repo)) => {
            let scope = CacheScope::for_repository(gh_repo.private, user_id);
            let view = RepositoryView {
                id: None,
                owner: owner.to_string(),
                name: name.to_string(),
                default_branch: gh_repo.default_branch,
                description: gh_repo.description,
                html_url: gh_repo.html_url,
            };
            Ok((view, scope))
        }
        Ok(None) => Err(laravel::abort(404)),
        Err(github_client::GitHubApiError::Status(404)) => Err(laravel::abort(404)),
        Err(_) => Err(laravel::abort(502)),
    }
}

pub async fn index(auth: Auth<User>) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let repositories = if user.is_some() {
        Repository::query()
            .order_by(Repository::name.asc())
            .get()
            .await?
    } else {
        Vec::new()
    };

    let (github_repositories, github_error) = match user.as_ref() {
        Some(signed_in) => match &signed_in.github_token {
            Some(token) => {
                match github_cache::list_user_repositories(signed_in.id, &token.access).await {
                    Ok(repos) => (repos, None),
                    Err(err) => (Vec::new(), Some(err.to_string())),
                }
            }
            None => (Vec::new(), None),
        },
        None => (Vec::new(), None),
    };

    Ok(inertia::render(
        "Repositories/Index",
        props! {
            repositories,
            github_repositories,
            github_error,
        },
    ))
}

pub async fn store(
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<NewRepository>,
) -> laravel::Result<Response> {
    let owner = input.owner.trim().to_string();
    let name = input.name.trim().to_string();
    let token = resolve_token(Some(&user));

    let gh_repo =
        match github_cache::get_repository(token.as_deref(), Some(user.id), &owner, &name).await {
            Ok(Some(repo)) => repo,
            Ok(None) | Err(github_client::GitHubApiError::Status(404)) => {
                return Ok((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(serde_json::json!({
                        "message": format!(
                            "Repository {owner}/{name} was not found on GitHub, or your account does not have access to it."
                        )
                    })),
                )
                    .into_response());
            }
            Err(_) => {
                return Ok((
                    StatusCode::BAD_GATEWAY,
                    Json(serde_json::json!({
                        "message": "Could not verify the repository with GitHub right now. Try again in a moment."
                    })),
                )
                    .into_response());
            }
        };

    let existing = Repository::query()
        .filter(Repository::owner.eq(&owner) & Repository::name.eq(&name))
        .first()
        .await?;

    if let Some(repo) = existing {
        return Ok(Json(repo).into_response());
    }

    let repository = create!(Repository {
        owner,
        name,
        default_branch: input
            .default_branch
            .filter(|branch| !branch.trim().is_empty())
            .unwrap_or(gh_repo.default_branch),
    })
    .await?;

    Ok(Json(repository).into_response())
}

pub async fn destroy(
    repository: Repository,
    Authenticated(_user): Authenticated<User>,
) -> laravel::Result<StatusCode> {
    repository.delete().await?;

    Ok(StatusCode::NO_CONTENT)
}

pub async fn show(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let user_id = user.as_ref().map(|u| u.id);
    let token = resolve_token(user.as_ref());
    let (repository, scope) = resolve_repository(&owner, &name, token.as_deref(), user_id).await?;

    let branch = repository.default_branch.clone();
    let mut head_sha: Option<String> = None;
    let mut paths: Vec<String> = Vec::new();
    let mut hashes: HashMap<String, String> = HashMap::new();
    let mut config = CompiledCapisceConfig::default();

    if let Ok(sha) =
        github_cache::resolve_branch_sha(scope, token.as_deref(), &owner, &name, &branch).await
    {
        head_sha = Some(sha.clone());
        for config_path in [".capisce/hub/config.toml", ".capisce/config.toml"] {
            if let Ok(Some(toml_text)) =
                github_cache::read_file(scope, token.as_deref(), &owner, &name, &sha, config_path)
                    .await
                && let Ok(parsed) = CompiledCapisceConfig::parse(&toml_text)
            {
                config = parsed;
                break;
            }
        }
        if let Ok(tree) =
            github_cache::list_tree(scope, token.as_deref(), &owner, &name, &sha).await
        {
            for entry in tree {
                hashes.insert(entry.path.clone(), entry.sha);
                paths.push(entry.path);
            }
        }
    }

    let marks: Vec<ReadMark> = match (user.as_ref(), repository.id) {
        (Some(signed_in), Some(repo_id)) => BranchRead::query()
            .filter(
                BranchRead::repository_id.eq(repo_id)
                    & BranchRead::user_id.eq(signed_in.id)
                    & BranchRead::branch.eq(&branch),
            )
            .get()
            .await?
            .iter()
            .map(ReadMark::from)
            .collect(),
        _ => Vec::new(),
    };

    let comprehension = summarize_comprehension(&paths, &hashes, &marks, &config);

    Ok(inertia::render(
        "Repositories/Show",
        props! {
            repository,
            branch,
            head_sha,
            comprehension,
        },
    ))
}

pub async fn pulls(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<PullsQuery>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let user_id = user.as_ref().map(|u| u.id);
    let token = resolve_token(user.as_ref());
    let (repository, scope) = resolve_repository(&owner, &name, token.as_deref(), user_id).await?;

    let state = match query.state.as_deref() {
        Some("closed") => "closed",
        Some("merged") => "merged",
        Some("all") => "all",
        _ => "open",
    }
    .to_string();

    let (pulls, error) =
        match github_cache::list_pulls(scope, token.as_deref(), &owner, &name, &state).await {
            Ok(list) => (list, None),
            Err(err) => (Vec::new(), Some(err.to_string())),
        };

    Ok(inertia::render(
        "Repositories/Pulls",
        props! {
            repository,
            pulls,
            state,
            error,
        },
    ))
}

pub async fn pull_show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let user_id = user.as_ref().map(|u| u.id);
    let token = resolve_token(user.as_ref());
    let (repository, scope) = resolve_repository(&owner, &name, token.as_deref(), user_id).await?;

    let pull = match github_cache::get_pull(scope, token.as_deref(), &owner, &name, number).await {
        Ok(Some(detail)) => detail,
        Ok(None) | Err(github_client::GitHubApiError::Status(404)) => return Err(laravel::abort(404)),
        Err(_) => return Err(laravel::abort(502)),
    };

    let files = github_cache::list_pull_files(
        scope,
        token.as_deref(),
        &owner,
        &name,
        number,
        &pull.head_sha,
    )
    .await
    .unwrap_or_default();

    let mut auto_viewed_paths: Vec<String> = Vec::new();
    for config_path in [".capisce/hub/config.toml", ".capisce/config.toml"] {
        if let Ok(Some(toml_text)) = github_cache::read_file(
            scope,
            token.as_deref(),
            &owner,
            &name,
            &pull.head_sha,
            config_path,
        )
        .await
            && let Ok(config) = CompiledCapisceConfig::parse(&toml_text)
        {
            for file in &files {
                if config.is_viewed_by_default(&file.filename) {
                    auto_viewed_paths.push(file.filename.clone());
                }
            }
            break;
        }
    }

    Ok(inertia::render(
        "Repositories/PullShow",
        props! {
            repository,
            pull,
            files,
            auto_viewed_paths,
        },
    ))
}
