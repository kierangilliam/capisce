use std::collections::HashMap;

use laravel::auth::Auth;
use laravel::inertia::{self, Page, props};
use laravel::model::{create, update};
use laravel::prelude::*;
use serde::Serialize;

use crate::models::{BranchRead, PrFileReview, Repository, RepositoryViewedGlob, User};
use crate::services::capisce_config::{CapisceConfig, CompiledCapisceConfig, ViewedByDefault};
use crate::services::comprehension::{ReadMark, summarize_comprehension};
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client::{self, GitHubApiError};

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

#[laravel::input]
#[validate(authenticated)]
pub struct MarkPullFilesViewed {
    pub paths: Vec<String>,
    pub viewed: bool,
    #[validate(required)]
    pub head_sha: String,
    pub pull_node_id: Option<String>,
}

#[laravel::input]
#[validate(authenticated)]
pub struct UpdateRepositorySettings {
    #[validate(required)]
    pub default_branch: String,
    pub viewed_globs: Vec<String>,
}

const DEFAULT_VIEWED_GLOBS: &[&str] = &[
    "*.lock",
    "package-lock.json",
    "pnpm-lock.yaml",
    "Cargo.lock",
];

async fn load_viewed_globs(repository_id: Option<u64>) -> laravel::Result<Vec<String>> {
    if let Some(repo_id) = repository_id {
        let rows = RepositoryViewedGlob::query()
            .filter(RepositoryViewedGlob::repository_id.eq(repo_id))
            .order_by(RepositoryViewedGlob::pattern.asc())
            .get()
            .await?;
        if !rows.is_empty() {
            return Ok(rows.into_iter().map(|row| row.pattern).collect());
        }
    }
    Ok(DEFAULT_VIEWED_GLOBS.iter().map(|s| (*s).to_string()).collect())
}

fn compile_viewed_config(globs: &[String]) -> CompiledCapisceConfig {
    CompiledCapisceConfig::compile(CapisceConfig {
        default_branch: None,
        viewed_by_default: ViewedByDefault {
            globs: globs.to_vec(),
        },
        transforms: Default::default(),
    })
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

async fn resolve_repository(
    owner: &str,
    name: &str,
    session: &mut GitHubSession,
) -> laravel::Result<(RepositoryView, CacheScope)> {
    let user_id = session.user_id();
    if let Some(repository) = Repository::query()
        .filter(Repository::owner.eq(owner) & Repository::name.eq(name))
        .first()
        .await?
    {
        let scope = match session
            .call(|token| async move {
                github_cache::get_repository(token.as_deref(), user_id, owner, name).await
            })
            .await
        {
            Ok(Some(gh_repo)) => CacheScope::for_repository(gh_repo.private, session.user_id()),
            Ok(None) => CacheScope::Public,
            Err(err) => {
                tracing::warn!(owner, name, error = %err, "Failed to resolve GitHub repository metadata for tracked repo");
                if session.using_user_token() {
                    session.user_id().map_or(CacheScope::Public, CacheScope::User)
                } else {
                    CacheScope::Public
                }
            }
        };
        return Ok((RepositoryView::from(repository), scope));
    }

    match session
        .call(|token| async move {
            github_cache::get_repository(token.as_deref(), user_id, owner, name).await
        })
        .await
    {
        Ok(Some(gh_repo)) => {
            let scope = CacheScope::for_repository(gh_repo.private, session.user_id());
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
        Ok(None) | Err(GitHubApiError::Status(404)) => Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner, name, error = %err, "Failed to load repository from GitHub");
            Err(laravel::abort(502))
        }
    }
}

pub async fn index(auth: Auth<User>) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let repositories = if session.user().is_some() {
        Repository::query()
            .order_by(Repository::name.asc())
            .get()
            .await?
    } else {
        Vec::new()
    };

    let (github_repositories, github_error) = match session.user_id() {
        Some(uid) => {
            match session
                .call_authenticated(|token| async move {
                    github_cache::list_user_repositories(uid, &token).await
                })
                .await
            {
                Ok(repos) => (repos, None),
                Err(GitHubApiError::Status(401)) => (
                    Vec::new(),
                    Some(
                        "Your GitHub session expired. Reconnect GitHub to load your repositories."
                            .to_string(),
                    ),
                ),
                Err(err) => {
                    tracing::warn!(user_id = uid, error = %err, "Failed to list user GitHub repositories");
                    (Vec::new(), Some(err.to_string()))
                }
            }
        }
        None => (Vec::new(), None),
    };

    let github_connected = session.github_connected();

    Ok(inertia::render(
        "Repositories/Index",
        props! {
            repositories,
            github_repositories,
            github_error,
            github_connected,
        },
    ))
}

pub async fn store(
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<NewRepository>,
) -> laravel::Result<Response> {
    let owner = input.owner.trim().to_string();
    let name = input.name.trim().to_string();
    let user_id = user.id;
    let mut session = GitHubSession::from_user(Some(user)).await;

    let gh_repo = match session
        .call(|token| {
            let owner = owner.clone();
            let name = name.clone();
            async move {
                github_cache::get_repository(token.as_deref(), Some(user_id), &owner, &name).await
            }
        })
        .await
    {
        Ok(Some(repo)) => repo,
        Ok(None) | Err(GitHubApiError::Status(404)) => {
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
        Err(GitHubApiError::Status(401)) => {
            return Ok((
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({
                    "message": "Your GitHub session expired. Reconnect GitHub and try again."
                })),
            )
                .into_response());
        }
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, error = %err, "Failed to verify repository with GitHub");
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

    for pattern in DEFAULT_VIEWED_GLOBS {
        let _ = create!(RepositoryViewedGlob {
            repository_id: repository.id,
            pattern: (*pattern).to_string(),
        })
        .await;
    }

    Ok(Json(repository).into_response())
}

pub async fn update_settings(
    mut repository: Repository,
    Authenticated(_user): Authenticated<User>,
    Valid(input): Valid<UpdateRepositorySettings>,
) -> laravel::Result<Json<serde_json::Value>> {
    let default_branch = input.default_branch.trim().to_string();
    if !default_branch.is_empty() && default_branch != repository.default_branch {
        update!(repository { default_branch: default_branch.clone() }).await?;
    }

    let mut patterns: Vec<String> = Vec::new();
    for raw in input.viewed_globs {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && !patterns.contains(&trimmed) {
            patterns.push(trimmed);
        }
    }

    let existing = RepositoryViewedGlob::query()
        .filter(RepositoryViewedGlob::repository_id.eq(repository.id))
        .get()
        .await?;
    for row in existing {
        row.delete().await?;
    }
    for pattern in &patterns {
        create!(RepositoryViewedGlob {
            repository_id: repository.id,
            pattern: pattern.clone(),
        })
        .await?;
    }

    Ok(Json(serde_json::json!({
        "default_branch": repository.default_branch,
        "viewed_globs": patterns,
    })))
}

pub async fn destroy(
    repository: Repository,
    Authenticated(_user): Authenticated<User>,
) -> laravel::Result<StatusCode> {
    repository.delete().await?;

    Ok(StatusCode::NO_CONTENT)
}

pub fn split_blob_ref_and_path(
    ref_and_path: &str,
    default_branch: &str,
) -> Option<(String, String)> {
    let trimmed = ref_and_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    if !default_branch.is_empty()
        && let Some(rest) = trimmed
            .strip_prefix(default_branch)
            .and_then(|s| s.strip_prefix('/'))
        && !rest.is_empty()
    {
        return Some((default_branch.to_string(), rest.to_string()));
    }

    let (first, rest) = trimmed.split_once('/')?;
    if first.is_empty() || rest.is_empty() {
        return None;
    }
    Some((first.to_string(), rest.to_string()))
}

pub fn candidate_blob_splits(ref_and_path: &str, max_ref_segments: usize) -> Vec<(String, String)> {
    let trimmed = ref_and_path.trim_start_matches('/');
    let mut splits = Vec::new();
    for (idx, ch) in trimmed.char_indices() {
        if ch != '/' {
            continue;
        }
        let git_ref = &trimmed[..idx];
        let path = &trimmed[idx + 1..];
        if !git_ref.is_empty() && !path.is_empty() {
            splits.push((git_ref.to_string(), path.to_string()));
            if splits.len() >= max_ref_segments {
                break;
            }
        }
    }
    splits
}

async fn resolve_ref_sha(
    session: &mut GitHubSession,
    scope: &mut CacheScope,
    owner: &str,
    name: &str,
    git_ref: &str,
) -> Option<String> {
    if github_cache::is_commit_sha(git_ref) {
        return Some(git_ref.to_string());
    }
    match session
        .call_scoped(scope, |scope, token| async move {
            github_cache::resolve_branch_sha(scope, token.as_deref(), owner, name, git_ref).await
        })
        .await
    {
        Ok(sha) => Some(sha),
        Err(err) => {
            tracing::warn!(owner, name, git_ref, error = %err, "Failed to resolve branch SHA from GitHub");
            None
        }
    }
}

async fn render_repository_show(
    mut session: GitHubSession,
    repository: RepositoryView,
    mut scope: CacheScope,
    branch: String,
    head_sha: Option<String>,
    initial_path: Option<String>,
) -> laravel::Result<Page> {
    let owner = repository.owner.clone();
    let name = repository.name.clone();
    let mut paths: Vec<String> = Vec::new();
    let mut hashes: HashMap<String, String> = HashMap::new();
    let viewed_globs = load_viewed_globs(repository.id).await?;
    let config = compile_viewed_config(&viewed_globs);

    let tree_ref = head_sha.as_deref().unwrap_or(branch.as_str()).to_string();
    match session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            let tree_ref = tree_ref.clone();
            async move {
                github_cache::list_tree(scope, token.as_deref(), &owner, &name, &tree_ref).await
            }
        })
        .await
    {
        Ok(tree) => {
            for entry in tree {
                hashes.insert(entry.path.clone(), entry.sha);
                paths.push(entry.path);
            }
        }
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, tree_ref = %tree_ref, error = %err, "Failed to list repository tree from GitHub");
        }
    }

    let marks: Vec<ReadMark> = match (session.user(), repository.id) {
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
    let github_connected = session.github_connected();

    Ok(inertia::render(
        "Repositories/Show",
        props! {
            repository,
            branch,
            head_sha,
            comprehension,
            viewed_globs,
            initial_path,
            github_connected,
        },
    ))
}

pub async fn show(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;
    let branch = repository.default_branch.clone();
    let head_sha = resolve_ref_sha(&mut session, &mut scope, &owner, &name, &branch).await;

    render_repository_show(session, repository, scope, branch, head_sha, None).await
}

pub async fn blob_show(
    Params((owner, name, ref_and_path)): Params<(String, String, String)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let Some((default_ref, default_path)) =
        split_blob_ref_and_path(&ref_and_path, &repository.default_branch)
    else {
        return Err(laravel::abort(404));
    };

    let (branch, initial_path, head_sha) = if let Some(sha) =
        resolve_ref_sha(&mut session, &mut scope, &owner, &name, &default_ref).await
    {
        (default_ref, default_path, Some(sha))
    } else {
        let mut matched = None;
        for (candidate_ref, candidate_path) in candidate_blob_splits(&ref_and_path, 5) {
            if candidate_ref == default_ref {
                continue;
            }
            if let Some(sha) =
                resolve_ref_sha(&mut session, &mut scope, &owner, &name, &candidate_ref).await
            {
                matched = Some((candidate_ref, candidate_path, Some(sha)));
                break;
            }
        }
        matched.unwrap_or((default_ref, default_path, None))
    };

    render_repository_show(session, repository, scope, branch, head_sha, Some(initial_path)).await
}

pub async fn pulls(
    Params((owner, name)): Params<(String, String)>,
    auth: Auth<User>,
    Query(query): Query<PullsQuery>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let state = match query.state.as_deref() {
        Some("closed") => "closed",
        Some("merged") => "merged",
        Some("all") => "all",
        _ => "open",
    }
    .to_string();

    let (pulls, error) = match session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            let state = state.clone();
            async move {
                github_cache::list_pulls(scope, token.as_deref(), &owner, &name, &state).await
            }
        })
        .await
    {
        Ok(list) => (list, None),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, state = %state, error = %err, "Failed to list pull requests from GitHub");
            (Vec::new(), Some(err.to_string()))
        }
    };

    let github_connected = session.github_connected();

    Ok(inertia::render(
        "Repositories/Pulls",
        props! {
            repository,
            pulls,
            state,
            error,
            github_connected,
        },
    ))
}

pub async fn pull_show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let pull = match session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            async move {
                github_cache::get_pull(scope, token.as_deref(), &owner, &name, number).await
            }
        })
        .await
    {
        Ok(Some(detail)) => detail,
        Ok(None) | Err(GitHubApiError::Status(404)) => return Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to load pull request from GitHub");
            return Err(laravel::abort(502));
        }
    };

    let files = match session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            let head_sha = pull.head_sha.clone();
            async move {
                github_cache::list_pull_files(
                    scope,
                    token.as_deref(),
                    &owner,
                    &name,
                    number,
                    &head_sha,
                )
                .await
            }
        })
        .await
    {
        Ok(files) => files,
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to list pull request files from GitHub");
            Vec::new()
        }
    };

    let viewed_globs = load_viewed_globs(repository.id).await?;
    let viewed_config = compile_viewed_config(&viewed_globs);
    let auto_viewed_paths: Vec<String> = files
        .iter()
        .filter(|file| viewed_config.is_viewed_by_default(&file.filename))
        .map(|file| file.filename.clone())
        .collect();

    let mut viewed_paths: Vec<String> = Vec::new();
    let mut pull_node_id: Option<String> = None;

    if let Some(uid) = session.user_id() {
        if let Ok((node_id, gh_viewed)) = session
            .call_authenticated(|token| {
                let owner = owner.clone();
                let name = name.clone();
                async move {
                    github_client::get_pull_viewed_files(&token, &owner, &name, number).await
                }
            })
            .await
        {
            pull_node_id = node_id;
            viewed_paths.extend(gh_viewed);
        }

        if let Some(repo_id) = repository.id {
            let db_reviews = PrFileReview::query()
                .filter(
                    PrFileReview::repository_id.eq(repo_id)
                        & PrFileReview::user_id.eq(uid)
                        & PrFileReview::pull_number.eq(number as i64)
                        & PrFileReview::viewed_sha.eq(&pull.head_sha),
                )
                .get()
                .await?;
            for review in db_reviews {
                if !viewed_paths.contains(&review.path) {
                    viewed_paths.push(review.path);
                }
            }
        }
    }

    let github_connected = session.github_connected();

    Ok(inertia::render(
        "Repositories/PullShow",
        props! {
            repository,
            pull,
            files,
            auto_viewed_paths,
            viewed_paths,
            pull_node_id,
            github_connected,
        },
    ))
}

pub async fn pull_mark_viewed(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<MarkPullFilesViewed>,
) -> laravel::Result<Json<serde_json::Value>> {
    let user_id = user.id;
    let mut session = GitHubSession::from_user(Some(user)).await;
    let repo_id = match Repository::query()
        .filter(Repository::owner.eq(&owner) & Repository::name.eq(&name))
        .first()
        .await?
    {
        Some(repo) => Some(repo.id),
        None => None,
    };

    if let Some(repository_id) = repo_id {
        for path in &input.paths {
            let existing = PrFileReview::query()
                .filter(
                    PrFileReview::repository_id.eq(repository_id)
                        & PrFileReview::user_id.eq(user_id)
                        & PrFileReview::pull_number.eq(number as i64)
                        & PrFileReview::path.eq(path),
                )
                .first()
                .await?;

            if input.viewed {
                if let Some(mut review) = existing {
                    update!(review { viewed_sha: input.head_sha.clone() }).await?;
                } else {
                    create!(PrFileReview {
                        repository_id,
                        user_id,
                        pull_number: number as i64,
                        path: path.clone(),
                        viewed_sha: input.head_sha.clone(),
                    })
                    .await?;
                }
            } else if let Some(review) = existing {
                review.delete().await?;
            }
        }
    }

    let mut synced_to_github = false;
    if session.using_user_token() {
        let node_id = match input.pull_node_id {
            Some(id) if !id.is_empty() => Some(id),
            _ => session
                .call_authenticated(|token| {
                    let owner = owner.clone();
                    let name = name.clone();
                    async move {
                        github_client::get_pull_viewed_files(&token, &owner, &name, number).await
                    }
                })
                .await
                .ok()
                .and_then(|(id, _)| id),
        };
        if let Some(pr_id) = node_id {
            synced_to_github = true;
            for path in &input.paths {
                let res = session
                    .call_authenticated(|token| {
                        let pr_id = pr_id.clone();
                        let path = path.clone();
                        let viewed = input.viewed;
                        async move {
                            github_client::set_pull_file_viewed(&token, &pr_id, &path, viewed).await
                        }
                    })
                    .await;
                if res.is_err() {
                    synced_to_github = false;
                }
            }
        }
    }

    Ok(Json(serde_json::json!({ "ok": true, "synced_to_github": synced_to_github })))
}
