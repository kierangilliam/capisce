use std::collections::HashMap;

use laravel::auth::Auth;
use laravel::inertia::{self, Page, props};
use laravel::model::{create, update};
use laravel::prelude::*;
use serde::Serialize;

use crate::models::{BranchRead, PrFileReview, Repository, RepositoryViewedGlob, User};
use crate::services::capisce_config::{CapisceConfig, CompiledCapisceConfig, ViewedByDefault};
use crate::services::comprehension::{ComprehensionSummary, ReadMark, summarize_comprehension};
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client::{self, GitHubApiError, GitHubPullDetail, GitHubPullFile, GitHubUserRepository};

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
pub struct CreatePullComment {
    #[validate(required)]
    pub path: String,
    pub line: u64,
    #[validate(required)]
    pub side: String,
    #[validate(required)]
    pub body: String,
    #[validate(required)]
    pub commit_id: String,
    pub in_reply_to: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PullStackEntry {
    pub number: u64,
    pub title: String,
    pub head_ref: String,
    pub draft: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PullStack {
    pub position: usize,
    pub base_branch: String,
    pub pulls: Vec<PullStackEntry>,
}

fn detect_pull_stack(
    current: &github_client::GitHubPullDetail,
    open_pulls: &[github_client::GitHubPullRequest],
) -> Option<PullStack> {
    use std::collections::HashSet;
    let by_head: HashMap<&str, &github_client::GitHubPullRequest> =
        open_pulls.iter().map(|pr| (pr.head_ref.as_str(), pr)).collect();
    let by_base: HashMap<&str, Vec<&github_client::GitHubPullRequest>> = {
        let mut map: HashMap<&str, Vec<&github_client::GitHubPullRequest>> = HashMap::new();
        for pr in open_pulls {
            map.entry(pr.base_ref.as_str()).or_default().push(pr);
        }
        map
    };

    let mut seen = HashSet::new();
    let mut below: Vec<PullStackEntry> = Vec::new();
    let mut base_ref = current.base_ref.as_str();
    seen.insert(current.number);
    while let Some(parent) = by_head.get(base_ref) {
        if !seen.insert(parent.number) {
            break;
        }
        below.push(PullStackEntry {
            number: parent.number,
            title: parent.title.clone(),
            head_ref: parent.head_ref.clone(),
            draft: parent.draft,
        });
        base_ref = parent.base_ref.as_str();
    }
    below.reverse();
    let root_base = base_ref.to_string();

    let mut above: Vec<PullStackEntry> = Vec::new();
    let mut head_ref = current.head_ref.as_str();
    while let Some(children) = by_base.get(head_ref) {
        if children.len() != 1 {
            break;
        }
        let child = children[0];
        if !seen.insert(child.number) {
            break;
        }
        above.push(PullStackEntry {
            number: child.number,
            title: child.title.clone(),
            head_ref: child.head_ref.clone(),
            draft: child.draft,
        });
        head_ref = child.head_ref.as_str();
    }

    if below.is_empty() && above.is_empty() {
        return None;
    }

    let position = below.len() + 1;
    let mut pulls = below;
    pulls.push(PullStackEntry {
        number: current.number,
        title: current.title.clone(),
        head_ref: current.head_ref.clone(),
        draft: current.draft,
    });
    pulls.extend(above);

    Some(PullStack {
        position,
        base_branch: root_base,
        pulls,
    })
}

#[laravel::input]
#[validate(authenticated)]
pub struct UpdateRepositorySettings {
    #[validate(required)]
    pub default_branch: String,
    pub viewed_globs: Vec<String>,
}

const DEFAULT_VIEWED_GLOBS: &[&str] = &["*.lock", "package-lock.json", "pnpm-lock.yaml", "Cargo.lock"];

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
        viewed_by_default: ViewedByDefault { globs: globs.to_vec() },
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
            .call(|token| async move { github_cache::get_repository(token.as_deref(), user_id, owner, name).await })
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
        .call(|token| async move { github_cache::get_repository(token.as_deref(), user_id, owner, name).await })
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

#[derive(Serialize)]
struct GitHubRepositoryListing {
    repositories: Vec<GitHubUserRepository>,
    error: Option<String>,
    connected: bool,
}

async fn load_github_repositories(mut session: GitHubSession, uid: u64) -> GitHubRepositoryListing {
    let (repositories, error) = match session
        .call_authenticated(|token| async move { github_cache::list_user_repositories(uid, &token).await })
        .await
    {
        Ok(repos) => (repos, None),
        Err(GitHubApiError::Status(401)) => (
            Vec::new(),
            Some("Your GitHub session expired. Reconnect GitHub to load your repositories.".to_string()),
        ),
        Err(err) => {
            tracing::warn!(user_id = uid, error = %err, "Failed to list user GitHub repositories");
            (Vec::new(), Some(err.to_string()))
        }
    };
    GitHubRepositoryListing {
        repositories,
        error,
        connected: session.github_connected(),
    }
}

pub async fn index(auth: Auth<User>) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let session = GitHubSession::from_user(user).await;
    let user_id = session.user_id();
    let github_connected = session.github_connected();

    Ok(inertia::render(
        "Repositories/Index",
        props! {
            repositories => inertia::lazy(async move || {
                if user_id.is_some() {
                    Repository::query().order_by(Repository::name.asc()).get().await
                } else {
                    Ok(Vec::new())
                }
            }),
            github_connected,
            if let Some(uid) = user_id {
                github_listing => inertia::defer(async move || {
                    load_github_repositories(session, uid).await
                }).group("github-repositories").rescue(),
            }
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
            async move { github_cache::get_repository(token.as_deref(), Some(user_id), &owner, &name).await }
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
        update!(repository {
            default_branch: default_branch.clone()
        })
        .await?;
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

pub async fn destroy(repository: Repository, Authenticated(_user): Authenticated<User>) -> laravel::Result<StatusCode> {
    repository.delete().await?;

    Ok(StatusCode::NO_CONTENT)
}

pub fn split_blob_ref_and_path(ref_and_path: &str, default_branch: &str) -> Option<(String, String)> {
    let trimmed = ref_and_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    if !default_branch.is_empty()
        && let Some(rest) = trimmed.strip_prefix(default_branch).and_then(|s| s.strip_prefix('/'))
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

#[derive(Serialize)]
struct RepositoryContent {
    github_connected: bool,
    head_sha: Option<String>,
    file_tree: ComprehensionSummary,
    viewed_globs: Vec<String>,
}

async fn load_repository_content(
    mut session: GitHubSession,
    repository: RepositoryView,
    mut scope: CacheScope,
    branch: String,
    head_sha: Option<String>,
) -> laravel::Result<RepositoryContent> {
    let head_sha = match head_sha {
        Some(sha) => Some(sha),
        None => resolve_ref_sha(&mut session, &mut scope, &repository.owner, &repository.name, &branch).await,
    };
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
            async move { github_cache::list_tree(scope, token.as_deref(), &owner, &name, &tree_ref).await }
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

    Ok(RepositoryContent {
        github_connected: session.github_connected(),
        head_sha,
        file_tree: summarize_comprehension(&paths, &hashes, &[], &config),
        viewed_globs,
    })
}

async fn render_repository_show(
    session: GitHubSession,
    repository: RepositoryView,
    scope: CacheScope,
    branch: String,
    head_sha: Option<String>,
    initial_path: Option<String>,
) -> laravel::Result<Page> {
    let user_id = session.user_id();
    let repository_id = repository.id;
    let github_connected = session.github_connected();
    let content_repository = repository.clone();
    let content_branch = branch.clone();
    let read_branch = branch.clone();

    Ok(inertia::render(
        "Repositories/Show",
        props! {
            repository,
            branch,
            initial_path,
            github_connected,
            content => inertia::lazy(async move || {
                load_repository_content(session, content_repository, scope, content_branch, head_sha).await
            }),
            if let (Some(uid), Some(repo_id)) = (user_id, repository_id) {
                read_marks => inertia::defer(async move || {
                    let rows = BranchRead::query()
                        .filter(BranchRead::repository_id.eq(repo_id)
                            & BranchRead::user_id.eq(uid)
                            & BranchRead::branch.eq(&read_branch))
                        .get().await?;
                    Ok::<_, laravel::Error>(rows.iter().map(ReadMark::from).collect::<Vec<_>>())
                }).group("read-state").rescue(),
            } else {
                read_marks => Vec::<ReadMark>::new(),
            }
        },
    ))
}

pub async fn show(Params((owner, name)): Params<(String, String)>, auth: Auth<User>) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, scope) = resolve_repository(&owner, &name, &mut session).await?;
    let branch = repository.default_branch.clone();

    render_repository_show(session, repository, scope, branch, None, None).await
}

pub async fn blob_show(
    Params((owner, name, ref_and_path)): Params<(String, String, String)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let Some((default_ref, default_path)) = split_blob_ref_and_path(&ref_and_path, &repository.default_branch) else {
        return Err(laravel::abort(404));
    };

    let (branch, initial_path, head_sha) =
        if let Some(sha) = resolve_ref_sha(&mut session, &mut scope, &owner, &name, &default_ref).await {
            (default_ref, default_path, Some(sha))
        } else {
            let mut matched = None;
            for (candidate_ref, candidate_path) in candidate_blob_splits(&ref_and_path, 5) {
                if candidate_ref == default_ref {
                    continue;
                }
                if let Some(sha) = resolve_ref_sha(&mut session, &mut scope, &owner, &name, &candidate_ref).await {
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
            async move { github_cache::list_pulls(scope, token.as_deref(), &owner, &name, &state).await }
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

#[derive(Serialize)]
struct PullContent {
    stack: Option<PullStack>,
    merge_methods: Vec<&'static str>,
    github_connected: bool,
    pull: GitHubPullDetail,
    files: Vec<GitHubPullFile>,
    auto_viewed_paths: Vec<String>,
}

#[derive(Default, Serialize)]
struct PullReviewState {
    changed_since_viewed_shas: HashMap<String, String>,
    viewed_paths: Vec<String>,
    pull_node_id: Option<String>,
    github_unavailable: bool,
}

async fn load_pull(
    session: &mut GitHubSession,
    scope: &mut CacheScope,
    owner: &str,
    name: &str,
    number: u64,
) -> laravel::Result<GitHubPullDetail> {
    match session
        .call_scoped(scope, |scope, token| async move {
            github_cache::get_pull(scope, token.as_deref(), owner, name, number).await
        })
        .await
    {
        Ok(Some(pull)) => Ok(pull),
        Ok(None) | Err(GitHubApiError::Status(404)) => Err(laravel::abort(404)),
        Err(err) => {
            tracing::warn!(owner, name, number, error = %err, "Failed to load pull request from GitHub");
            Err(laravel::abort(502))
        }
    }
}

async fn load_pull_content(
    mut session: GitHubSession,
    repository: RepositoryView,
    mut scope: CacheScope,
    pull: GitHubPullDetail,
) -> laravel::Result<PullContent> {
    let owner = repository.owner.clone();
    let name = repository.name.clone();
    let number = pull.number;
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

    let open_pulls = session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            async move { github_cache::list_pulls(scope, token.as_deref(), &owner, &name, "open").await }
        })
        .await
        .unwrap_or_default();
    let stack = detect_pull_stack(&pull, &open_pulls);

    let user_id = session.user_id();
    let merge_methods = session
        .call(|token| {
            let owner = owner.clone();
            let name = name.clone();
            async move { github_cache::get_repository(token.as_deref(), user_id, &owner, &name).await }
        })
        .await
        .ok()
        .flatten()
        .map(|gh_repo| gh_repo.merge_methods())
        .unwrap_or_else(|| vec!["merge", "squash", "rebase"]);

    Ok(PullContent {
        stack,
        merge_methods,
        github_connected: session.github_connected(),
        pull,
        files,
        auto_viewed_paths,
    })
}

async fn load_pull_review_state(
    user: Option<User>,
    repository: RepositoryView,
    mut scope: CacheScope,
    number: u64,
) -> laravel::Result<PullReviewState> {
    let mut session = GitHubSession::from_user(user).await;
    let owner = repository.owner.clone();
    let name = repository.name.clone();
    let pull = load_pull(&mut session, &mut scope, &owner, &name, number).await?;
    let mut state = PullReviewState::default();
    if let Some(uid) = session.user_id() {
        match session
            .call_authenticated(|token| {
                let owner = owner.clone();
                let name = name.clone();
                async move { github_client::get_pull_viewed_files(&token, &owner, &name, number).await }
            })
            .await
        {
            Ok((node_id, paths)) => {
                state.pull_node_id = node_id;
                state.viewed_paths = paths;
            }
            Err(err) => {
                tracing::warn!(owner, name, number, error = %err, "Failed to load GitHub viewed state");
                state.github_unavailable = true;
            }
        }
        if let Some(repo_id) = repository.id {
            let reviews = PrFileReview::query()
                .filter(
                    PrFileReview::repository_id.eq(repo_id)
                        & PrFileReview::user_id.eq(uid)
                        & PrFileReview::pull_number.eq(number as i64),
                )
                .get()
                .await?;
            for review in reviews {
                if review.viewed_sha == pull.head_sha {
                    if !state.viewed_paths.contains(&review.path) {
                        state.viewed_paths.push(review.path);
                    }
                } else {
                    state.changed_since_viewed_shas.insert(review.path, review.viewed_sha);
                }
            }
        }
    }
    Ok(state)
}

pub async fn pull_show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;
    let pull = load_pull(&mut session, &mut scope, &owner, &name, number).await?;
    let user = session.user().cloned();
    let signed_in = user.is_some();
    let github_connected = session.github_connected();
    let content_repository = repository.clone();
    let review_repository = repository.clone();

    Ok(inertia::render(
        "Repositories/PullShow",
        props! {
            repository,
            github_connected,
            content => inertia::lazy(async move || {
                load_pull_content(session, content_repository, scope, pull).await
            }),
            if signed_in {
                review_state => inertia::defer(async move || {
                    load_pull_review_state(user, review_repository, scope, number).await
                }).group("review-state").rescue(),
            } else {
                review_state => PullReviewState::default(),
            }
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
                    update!(review {
                        viewed_sha: input.head_sha.clone()
                    })
                    .await?;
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
                    async move { github_client::get_pull_viewed_files(&token, &owner, &name, number).await }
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
                        async move { github_client::set_pull_file_viewed(&token, &pr_id, &path, viewed).await }
                    })
                    .await;
                if res.is_err() {
                    synced_to_github = false;
                }
            }
        }
    }

    Ok(Json(
        serde_json::json!({ "ok": true, "synced_to_github": synced_to_github }),
    ))
}

pub async fn pull_comments_index(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Json<Vec<github_client::GitHubPullComment>>> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (_, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let comments = session
        .call_scoped(&mut scope, |_scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            async move { github_client::list_pull_comments(token.as_deref(), &owner, &name, number).await }
        })
        .await
        .unwrap_or_default();

    Ok(Json(comments))
}

pub async fn pull_comments_store(
    Params((owner, name, number)): Params<(String, String, u64)>,
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<CreatePullComment>,
) -> laravel::Result<Json<github_client::GitHubPullComment>> {
    let mut session = GitHubSession::from_user(Some(user)).await;
    if !session.using_user_token() {
        return Err(laravel::abort(403));
    }

    let comment = session
        .call_authenticated(|token| {
            let owner = owner.clone();
            let name = name.clone();
            let commit_id = input.commit_id.clone();
            let path = input.path.clone();
            let side = input.side.clone();
            let body = input.body.clone();
            let line = input.line;
            let in_reply_to = input.in_reply_to;
            async move {
                github_client::create_pull_comment(
                    &token,
                    &owner,
                    &name,
                    number,
                    &commit_id,
                    &path,
                    line,
                    &side,
                    &body,
                    in_reply_to,
                )
                .await
            }
        })
        .await
        .map_err(|err| {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to post PR review comment");
            laravel::abort(502)
        })?;

    Ok(Json(comment))
}
