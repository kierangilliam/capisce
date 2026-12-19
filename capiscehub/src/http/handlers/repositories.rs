use std::collections::HashMap;

use laravel::auth::Auth;
use laravel::inertia::{self, Page, props};
use laravel::model::{create, update};
use laravel::prelude::*;
use serde::Serialize;

use crate::models::{BranchRead, PrFileReview, Repository, RepositoryViewedGlob, StackMerge, User};
use crate::services::comprehension::{ReadMark, summarize_comprehension};
use crate::services::github_auth::{GitHubSession, RepositoryDenied};
use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client::{self, GitHubApiError};
use crate::services::viewed_settings::{ViewedSettings, normalize_globs};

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
    pub base_sha: Option<String>,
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
    pub head_sha: String,
    pub draft: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PullStack {
    pub position: usize,
    pub base_branch: String,
    pub pulls: Vec<PullStackEntry>,
}

pub fn detect_pull_stack(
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
            head_sha: parent.head_sha.clone(),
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
            head_sha: child.head_sha.clone(),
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
        head_sha: current.head_sha.clone(),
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
    /// Left out by older clients; keeps the current value.
    pub auto_view_removed_files: Option<bool>,
    /// Left out by older clients; keeps the current value.
    pub auto_view_style_blocks: Option<bool>,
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

pub(crate) async fn resolve_repository(
    owner: &str,
    name: &str,
    session: &mut GitHubSession,
) -> laravel::Result<(RepositoryView, CacheScope)> {
    let (gh_repo, scope) = session
        .repository_access(owner, name)
        .await
        .map_err(|denied| {
            tracing::warn!(owner, name, ?denied, "Repository is not readable by this session");
            denied.abort()
        })?;

    if let Some(repository) = Repository::query()
        .filter(Repository::owner.eq(owner) & Repository::name.eq(name))
        .first()
        .await?
    {
        return Ok((RepositoryView::from(repository), scope));
    }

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

#[derive(Debug, Clone, Serialize)]
pub struct GitHubRepositoryListing {
    pub repositories: Vec<github_client::GitHubUserRepository>,
    pub error: Option<String>,
    pub connected: bool,
}

pub async fn index(auth: Auth<User>) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let repositories = if session.user().is_some() {
        visible_repositories(&mut session).await?
    } else {
        Vec::new()
    };
    let github_connected = session.github_connected();
    let user_id = session.user_id();

    Ok(inertia::render(
        "Repositories/Index",
        props! {
            repositories,
            github_connected,
            if let Some(uid) = user_id {
                github_listing => inertia::defer(async move || {
                    Ok::<_, laravel::Error>(load_github_repositories(session, uid).await)
                })
                .rescue(),
            }
        },
    ))
}

/// Tracked repositories are shared by every user, so each user sees only those GitHub shows them:
/// listing a private one would reveal that it exists, and its name, to people outside it.
async fn visible_repositories(session: &mut GitHubSession) -> laravel::Result<Vec<Repository>> {
    let tracked = Repository::query().order_by(Repository::name.asc()).get().await?;
    let mut visible = Vec::with_capacity(tracked.len());
    for repository in tracked {
        if session.repository_access(&repository.owner, &repository.name).await.is_ok() {
            visible.push(repository);
        }
    }
    Ok(visible)
}

async fn load_github_repositories(mut session: GitHubSession, uid: u64) -> GitHubRepositoryListing {
    let (repositories, error) = match session
        .call_authenticated(|token| async move {
            github_cache::list_user_repositories(uid, &token).await
        })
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

pub async fn store(
    Authenticated(user): Authenticated<User>,
    Valid(input): Valid<NewRepository>,
) -> laravel::Result<Response> {
    let owner = input.owner.trim().to_string();
    let name = input.name.trim().to_string();
    let mut session = GitHubSession::from_user(Some(user)).await;

    let gh_repo = match session.repository_access(&owner, &name).await {
        Ok((repo, _)) => repo,
        Err(RepositoryDenied::NotFound) => {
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
        Err(RepositoryDenied::Unavailable(GitHubApiError::Status(401))) => {
            return Ok((
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({
                    "message": "Your GitHub session expired. Reconnect GitHub and try again."
                })),
            )
                .into_response());
        }
        Err(RepositoryDenied::Unavailable(_)) => {
            tracing::warn!(owner = %owner, name = %name, "Failed to verify repository with GitHub");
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

/// A tracked repository's id reaches the per-user routes (comments, read marks). Answering for one
/// the user can't see on GitHub would let anyone count tracked repositories and probe their ids.
pub(crate) async fn authorize_reader(user: &User, repository: &Repository) -> laravel::Result<()> {
    let mut session = GitHubSession::from_user(Some(user.clone())).await;
    session
        .repository_access(&repository.owner, &repository.name)
        .await
        .map(|_| ())
        .map_err(RepositoryDenied::abort)
}

/// Tracked repositories and their settings are shared by everyone who reviews them, so only
/// someone who can push to the repository on GitHub may change or remove them. Someone who can't
/// see the repository gets the same 404 as for an id that doesn't exist.
async fn authorize_maintainer(user: User, repository: &Repository) -> laravel::Result<()> {
    authorize_reader(&user, repository).await?;
    let mut session = GitHubSession::from_user(Some(user)).await;
    let (owner, name) = (repository.owner.as_str(), repository.name.as_str());
    let can_push = session
        .call_authenticated(|token| async move { github_client::can_push(&token, owner, name).await })
        .await;
    match can_push {
        Ok(true) => Ok(()),
        Ok(false) => Err(laravel::abort_with(
            403,
            "Only people who can push to this repository on GitHub can change it here.",
        )),
        Err(GitHubApiError::Status(401)) => Err(laravel::abort_with(
            403,
            "Connect GitHub to change this repository.",
        )),
        Err(err) => {
            tracing::warn!(owner, name, error = %err, "Failed to check repository permissions on GitHub");
            Err(err.unavailable())
        }
    }
}

pub async fn update_settings(
    Authenticated(user): Authenticated<User>,
    mut repository: Repository,
    Valid(input): Valid<UpdateRepositorySettings>,
) -> laravel::Result<Json<serde_json::Value>> {
    authorize_maintainer(user, &repository).await?;
    let patterns = normalize_globs(&input.viewed_globs)?;

    let default_branch = input.default_branch.trim().to_string();
    if !default_branch.is_empty() && default_branch != repository.default_branch {
        update!(repository { default_branch: default_branch.clone() }).await?;
    }

    let auto_view_removed_files = input
        .auto_view_removed_files
        .unwrap_or(repository.auto_view_removed_files);
    let auto_view_style_blocks = input
        .auto_view_style_blocks
        .unwrap_or(repository.auto_view_style_blocks);
    if !repository.viewed_settings_configured
        || repository.auto_view_removed_files != auto_view_removed_files
        || repository.auto_view_style_blocks != auto_view_style_blocks
    {
        update!(repository {
            auto_view_removed_files: auto_view_removed_files,
            auto_view_style_blocks: auto_view_style_blocks,
            viewed_settings_configured: true,
        })
        .await?;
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
        "auto_view_removed_files": repository.auto_view_removed_files,
        "auto_view_style_blocks": repository.auto_view_style_blocks,
        "configured": true,
    })))
}

pub async fn destroy(
    Authenticated(user): Authenticated<User>,
    repository: Repository,
) -> laravel::Result<StatusCode> {
    authorize_maintainer(user, &repository).await?;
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
    let viewed_settings = ViewedSettings::load(repository.id).await?;
    let config = viewed_settings.compile();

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
            viewed_settings,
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

    // The top bar counts open pull requests whichever state tab is showing; other tabs read the cached open list.
    let open_count = match state.as_str() {
        _ if error.is_some() => None,
        "open" => Some(pulls.len()),
        "all" => Some(pulls.iter().filter(|pull| pull.state == "open").count()),
        _ => session
            .call_scoped(&mut scope, |scope, token| {
                let owner = owner.clone();
                let name = name.clone();
                async move { github_cache::list_pulls(scope, token.as_deref(), &owner, &name, "open").await }
            })
            .await
            .ok()
            .map(|open| open.len()),
    };

    let github_connected = session.github_connected();
    let viewed_settings = ViewedSettings::load(repository.id).await?;

    Ok(inertia::render(
        "Repositories/Pulls",
        props! {
            repository,
            viewed_settings,
            pulls,
            open_count,
            state,
            error,
            github_connected,
        },
    ))
}

/// Starts the pull page's reads that don't depend on the pull itself while the pull and its files load.
/// They only warm the cache: the session-wrapped calls below read the cached results and still handle
/// token refresh when GitHub rejects the token...
fn prefetch_pull_reads(
    session: &GitHubSession,
    scope: CacheScope,
    owner: &str,
    name: &str,
    number: u64,
) -> impl Future<Output = ()> + use<> {
    let token = session.token().map(str::to_string);
    let viewed = session.user_id().filter(|_| session.using_user_token()).zip(token.clone());
    let (owner, name) = (owner.to_string(), name.to_string());

    async move {
        let viewed_files = async {
            if let Some((uid, user_token)) = &viewed {
                let _ = github_cache::get_pull_viewed_files(*uid, user_token, &owner, &name, number, None).await;
            }
        };
        let open_pulls = github_cache::list_pulls(scope, token.as_deref(), &owner, &name, "open");
        let _ = tokio::join!(viewed_files, open_pulls);
    }
}

async fn load_pull_and_files(
    session: &mut GitHubSession,
    scope: &mut CacheScope,
    owner: &str,
    name: &str,
    number: u64,
) -> laravel::Result<(github_client::GitHubPullDetail, Vec<github_client::GitHubPullFile>)> {
    let pull = match session
        .call_scoped(scope, |scope, token| {
            let owner = owner.to_string();
            let name = name.to_string();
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
            return Err(err.unavailable());
        }
    };

    let (files, merge_base) = match session
        .call_scoped(scope, |scope, token| {
            let owner = owner.to_string();
            let name = name.to_string();
            let head_sha = pull.head_sha.clone();
            let base_sha = pull.base_sha.clone();
            async move {
                let token = token.as_deref();
                let (files, merge_base) = tokio::join!(
                    github_cache::list_pull_files(scope, token, &owner, &name, number, &head_sha),
                    github_cache::get_merge_base(scope, token, &owner, &name, &base_sha, &head_sha),
                );
                if let Err(err) = &merge_base {
                    tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to resolve pull request merge base from GitHub");
                }
                Ok((files?, merge_base.ok()))
            }
        })
        .await
    {
        Ok(loaded) => loaded,
        Err(err) => {
            tracing::warn!(owner = %owner, name = %name, number, error = %err, "Failed to list pull request files from GitHub");
            (Vec::new(), None)
        }
    };
    // GitHub diffs a pull against the merge base, not the base branch tip it reports as `base.sha`,
    // and the page reads every "before" blob at `base_sha`.
    let mut pull = pull;
    if let Some(sha) = merge_base {
        pull.base_sha = sha;
    }
    Ok((pull, files))
}

pub async fn pull_show(
    Params((owner, name, number)): Params<(String, String, u64)>,
    auth: Auth<User>,
) -> laravel::Result<Page> {
    let user = auth.user().await?;
    let mut session = GitHubSession::from_user(user).await;
    let (repository, mut scope) = resolve_repository(&owner, &name, &mut session).await?;

    let prefetch = prefetch_pull_reads(&session, scope, &owner, &name, number);
    let (pull_and_files, ()) = tokio::join!(
        load_pull_and_files(&mut session, &mut scope, &owner, &name, number),
        prefetch,
    );
    let (pull, files) = pull_and_files?;

    let viewed_settings = ViewedSettings::load(repository.id).await?;
    let PullViewedState {
        viewed_paths,
        unviewed_paths,
        changed_since_viewed_shas,
        changed_since_viewed_base_shas,
        pull_node_id,
    } = load_pull_viewed_state(&mut session, repository.id, &owner, &name, &pull).await?;
    // A file the reviewer un-marked stays unviewed even when a "viewed by default" glob matches it.
    let mut auto_viewed_paths = viewed_settings.auto_viewed_paths(&files);
    auto_viewed_paths.retain(|path| !unviewed_paths.contains(path));

    let open_pulls = session
        .call_scoped(&mut scope, |scope, token| {
            let owner = owner.clone();
            let name = name.clone();
            async move {
                github_cache::list_pulls(scope, token.as_deref(), &owner, &name, "open").await
            }
        })
        .await
        .unwrap_or_default();
    let stack = detect_pull_stack(&pull, &open_pulls);

    let user_id = session.user_id();
    let gh_repo = session.repository_access(&owner, &name).await.ok().map(|(repo, _)| repo);
    let merge_methods = gh_repo
        .as_ref()
        .map(|gh_repo| gh_repo.merge_methods())
        .unwrap_or_else(|| vec!["merge", "squash", "rebase"]);
    let delete_branch_on_merge = gh_repo.and_then(|gh_repo| gh_repo.delete_branch_on_merge).unwrap_or(false);
    let stack_merge = match user_id {
        Some(uid) => latest_stack_merge(uid, &owner, &name, number).await?,
        None => None,
    };

    let github_connected = session.github_connected();

    Ok(inertia::render(
        "Repositories/PullShow",
        props! {
            repository,
            pull,
            files,
            auto_viewed_paths,
            viewed_settings,
            viewed_paths,
            changed_since_viewed_shas,
            changed_since_viewed_base_shas,
            pull_node_id,
            stack,
            merge_methods,
            delete_branch_on_merge,
            stack_merge,
            github_connected,
        },
    ))
}

/// The files the signed-in user has viewed at the pull's current head (on GitHub or here), and the
/// ones they viewed at an older head that have changed since.
pub struct PullViewedState {
    pub viewed_paths: Vec<String>,
    /// Files the reviewer explicitly un-marked, which override "viewed by default" globs.
    pub unviewed_paths: Vec<String>,
    pub changed_since_viewed_shas: HashMap<String, String>,
    pub changed_since_viewed_base_shas: HashMap<String, String>,
    pub pull_node_id: Option<String>,
}

pub async fn load_pull_viewed_state(
    session: &mut GitHubSession,
    repository_id: Option<u64>,
    owner: &str,
    name: &str,
    pull: &github_client::GitHubPullDetail,
) -> laravel::Result<PullViewedState> {
    let number = pull.number;
    let mut viewed_paths: Vec<String> = Vec::new();
    let mut unviewed_paths: Vec<String> = Vec::new();
    let mut changed_since_viewed_shas: HashMap<String, String> = HashMap::new();
    let mut changed_since_viewed_base_shas: HashMap<String, String> = HashMap::new();
    let mut pull_node_id: Option<String> = None;

    if let Some(uid) = session.user_id() {
        let mut gh_viewed: Option<Vec<String>> = None;
        if let Ok(gh) = session
            .call_authenticated(|token| {
                let owner = owner.to_string();
                let name = name.to_string();
                let head = pull.head_sha.clone();
                async move {
                    github_cache::get_pull_viewed_files(uid, &token, &owner, &name, number, Some(&head))
                        .await
                }
            })
            .await
        {
            pull_node_id = gh.node_id;
            gh_viewed = Some(gh.viewed);
        }

        if let Some(repo_id) = repository_id {
            let db_reviews = PrFileReview::query()
                .filter(
                    PrFileReview::repository_id.eq(repo_id)
                        & PrFileReview::user_id.eq(uid)
                        & PrFileReview::pull_number.eq(number as i64),
                )
                .get()
                .await?;
            // Viewed at an older head: GitHub keeps a file viewed when the push left it untouched, so
            // only a file GitHub no longer reports viewed (or with no GitHub state) changed since.
            for review in db_reviews {
                if review.unviewed {
                    unviewed_paths.push(review.path);
                    continue;
                }
                let still_viewed_on_github = gh_viewed.as_ref().is_some_and(|paths| paths.contains(&review.path));
                if review.viewed_sha == pull.head_sha || still_viewed_on_github {
                    viewed_paths.push(review.path);
                } else {
                    if let Some(base_sha) = review.viewed_base_sha.filter(|sha| *sha != pull.base_sha) {
                        changed_since_viewed_base_shas.insert(review.path.clone(), base_sha);
                    }
                    changed_since_viewed_shas.insert(review.path, review.viewed_sha);
                }
            }
        }

        viewed_paths.extend(gh_viewed.unwrap_or_default());
        viewed_paths.sort();
        viewed_paths.dedup();
    }

    Ok(PullViewedState {
        viewed_paths,
        unviewed_paths,
        changed_since_viewed_shas,
        changed_since_viewed_base_shas,
        pull_node_id,
    })
}

/// The user's most recent stack merge that includes this pull request, so a reload keeps showing its progress.
async fn latest_stack_merge(user_id: u64, owner: &str, name: &str, number: u64) -> laravel::Result<Option<StackMerge>> {
    let recent = StackMerge::query()
        .filter(StackMerge::user_id.eq(user_id) & StackMerge::owner.eq(owner) & StackMerge::name.eq(name))
        .order_by(StackMerge::id.desc())
        .limit(10)
        .get()
        .await?;
    match recent.into_iter().find(|run| run.steps.iter().any(|step| step.number == number)) {
        Some(run) => Ok(Some(run.expire_if_abandoned().await?)),
        None => Ok(None),
    }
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

            // Un-marking keeps a row flagged `unviewed` so a "viewed by default" glob can't re-mark the file.
            let unviewed = !input.viewed;
            if let Some(mut review) = existing {
                update!(review {
                    viewed_sha: input.head_sha.clone(),
                    viewed_base_sha: input.base_sha.clone(),
                    unviewed: unviewed,
                })
                .await?;
            } else {
                create!(PrFileReview {
                    repository_id,
                    user_id,
                    pull_number: number as i64,
                    path: path.clone(),
                    viewed_sha: input.head_sha.clone(),
                    viewed_base_sha: input.base_sha.clone(),
                    unviewed: unviewed,
                })
                .await?;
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
                        github_cache::get_pull_viewed_files(user_id, &token, &owner, &name, number, None)
                            .await
                    }
                })
                .await
                .ok()
                .and_then(|gh| gh.node_id),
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
    github_cache::forget_pull_viewed_files(user_id, &owner, &name, number).await;

    Ok(Json(serde_json::json!({ "ok": true, "synced_to_github": synced_to_github })))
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
            async move {
                github_client::list_pull_comments(token.as_deref(), &owner, &name, number).await
            }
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
