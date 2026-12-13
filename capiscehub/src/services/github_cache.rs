use std::time::Duration;

use laravel::cache;
use serde::{Deserialize, Serialize};

use crate::services::capisce_config::{CompiledCapisceConfig, TransformRule};
use crate::services::github_client::{
    self, GitHubApiError, GitHubPullDetail, GitHubPullFile, GitHubPullRequest, GitHubRepository,
    GitHubUserRepository, TreeEntry,
};
use crate::services::transforms::{self, Flavor, Transform, rendered::RenderedFile};

const METADATA_TTL: Duration = Duration::from_secs(60);
const IMMUTABLE_TTL: Duration = Duration::from_secs(60 * 60 * 24);
const ERROR_TTL: Duration = Duration::from_secs(30);

/// Cache isolation boundary so private repositories are never shared across users.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheScope {
    Public,
    User(u64),
}

impl CacheScope {
    pub fn key_segment(self) -> String {
        match self {
            Self::Public => "pub".to_string(),
            Self::User(user_id) => format!("u{user_id}"),
        }
    }

    pub fn for_repository(private: bool, user_id: Option<u64>) -> Self {
        if private {
            match user_id {
                Some(id) => Self::User(id),
                None => Self::Public,
            }
        } else {
            Self::Public
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CachedBlob {
    pub path: String,
    pub git_ref: String,
    pub raw: String,
    /// Output of a text-only transform script.
    pub transformed: Option<String>,
    /// Structured pseudocode (lines mapped to source lines, symbols, items).
    #[serde(default)]
    pub rendered: Option<RenderedFile>,
    pub transform_error: Option<String>,
}

pub fn is_commit_sha(git_ref: &str) -> bool {
    git_ref.len() == 40 && git_ref.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn ttl_for_ref(git_ref: &str) -> Duration {
    if is_commit_sha(git_ref) {
        IMMUTABLE_TTL
    } else {
        METADATA_TTL
    }
}

fn repo_hash(owner: &str, name: &str) -> String {
    let slug = format!("{}/{}", owner.to_ascii_lowercase(), name.to_ascii_lowercase());
    github_client::sha256_hex(&slug)[..16].to_string()
}

pub fn key_for_repo(scope: CacheScope, owner: &str, name: &str) -> String {
    format!("v1:gh:{}:repo:{}", scope.key_segment(), repo_hash(owner, name))
}

pub fn key_for_branch_sha(scope: CacheScope, owner: &str, name: &str, branch: &str) -> String {
    let branch_hash = &github_client::sha256_hex(branch)[..16];
    format!("v1:gh:{}:ref:{}:{branch_hash}", scope.key_segment(), repo_hash(owner, name))
}

pub fn key_for_tree(scope: CacheScope, owner: &str, name: &str, sha: &str) -> String {
    format!("v1:gh:{}:tree:{}:{sha}", scope.key_segment(), repo_hash(owner, name))
}

pub fn key_for_config_paths(scope: CacheScope, owner: &str, name: &str, sha: &str) -> String {
    format!("v1:gh:{}:configs:{}:{sha}", scope.key_segment(), repo_hash(owner, name))
}

pub fn key_for_file(scope: CacheScope, owner: &str, name: &str, git_ref: &str, path: &str) -> String {
    let path_hash = &github_client::sha256_hex(path)[..24];
    format!("v1:gh:{}:file:{}:{git_ref}:{path_hash}", scope.key_segment(), repo_hash(owner, name))
}

pub fn key_for_rendered_blob(
    scope: CacheScope,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
    flavor: Flavor,
) -> String {
    let path_hash = &github_client::sha256_hex(path)[..24];
    // The blob carries rendered pseudocode, so a new transform bundle must not reuse older renders.
    format!(
        "v6:gh:{}:blob:{}:{}:{}:{git_ref}:{path_hash}",
        scope.key_segment(),
        repo_hash(owner, name),
        transforms::runtime_version(),
        flavor.name(),
    )
}

pub fn key_for_pulls(scope: CacheScope, owner: &str, name: &str, state: &str) -> String {
    format!(
        "v1:gh:{}:pulls:{}:{state}",
        scope.key_segment(),
        repo_hash(owner, name)
    )
}

pub fn key_for_pull(scope: CacheScope, owner: &str, name: &str, number: u64) -> String {
    format!("v1:gh:{}:pull:{}:{number}", scope.key_segment(), repo_hash(owner, name))
}

pub fn key_for_merge_base(
    scope: CacheScope,
    owner: &str,
    name: &str,
    base_sha: &str,
    head_sha: &str,
) -> String {
    format!(
        "v1:gh:{}:mergebase:{}:{base_sha}:{head_sha}",
        scope.key_segment(),
        repo_hash(owner, name)
    )
}

pub fn key_for_pull_files(
    scope: CacheScope,
    owner: &str,
    name: &str,
    number: u64,
    head_sha: &str,
) -> String {
    format!(
        "v1:gh:{}:prfiles:{}:{number}:{head_sha}",
        scope.key_segment(),
        repo_hash(owner, name)
    )
}

pub fn key_for_pull_viewed_files(user_id: u64, owner: &str, name: &str, number: u64) -> String {
    format!("v2:gh:u{user_id}:viewed:{}:{number}", repo_hash(owner, name))
}

pub fn key_for_user_repositories(user_id: u64) -> String {
    format!("v1:gh:u{user_id}:user_repos")
}

pub async fn list_user_repositories(
    user_id: u64,
    token: &str,
) -> Result<Vec<GitHubUserRepository>, GitHubApiError> {
    let key = key_for_user_repositories(user_id);
    if let Ok(Some(repos)) = cache::get::<Vec<GitHubUserRepository>>(&key).await {
        return Ok(repos);
    }

    let repos = github_client::list_user_repositories(token).await?;
    let _ = cache::put(&key, &repos, METADATA_TTL).await;
    Ok(repos)
}

pub async fn get_repository(
    token: Option<&str>,
    user_id: Option<u64>,
    owner: &str,
    name: &str,
) -> Result<Option<GitHubRepository>, GitHubApiError> {
    let public_key = key_for_repo(CacheScope::Public, owner, name);
    if let Ok(Some(repo)) = cache::get::<GitHubRepository>(&public_key).await {
        return Ok(Some(repo));
    }

    if let Some(uid) = user_id {
        let user_key = key_for_repo(CacheScope::User(uid), owner, name);
        if let Ok(Some(repo)) = cache::get::<GitHubRepository>(&user_key).await {
            return Ok(Some(repo));
        }
    }

    let fetched = github_client::get_repository(token, owner, name).await?;
    if let Some(repo) = &fetched {
        let scope = CacheScope::for_repository(repo.private, user_id);
        let key = key_for_repo(scope, owner, name);
        let _ = cache::put(&key, repo, METADATA_TTL).await;
    }

    Ok(fetched)
}

pub async fn resolve_branch_sha(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    branch: &str,
) -> Result<String, GitHubApiError> {
    let key = key_for_branch_sha(scope, owner, name, branch);
    if let Ok(Some(sha)) = cache::get::<String>(&key).await {
        return Ok(sha);
    }

    let sha = github_client::resolve_branch_sha(token, owner, name, branch).await?;
    let _ = cache::put(&key, &sha, METADATA_TTL).await;
    Ok(sha)
}

pub async fn list_tree(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    sha: &str,
) -> Result<Vec<TreeEntry>, GitHubApiError> {
    let key = key_for_tree(scope, owner, name, sha);
    if let Ok(Some(tree)) = cache::get::<Vec<TreeEntry>>(&key).await {
        return Ok(tree);
    }

    let tree = github_client::list_tree(token, owner, name, sha).await?;
    let _ = cache::put(&key, &tree, ttl_for_ref(sha)).await;
    Ok(tree)
}

pub async fn read_file(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
) -> Result<Option<String>, GitHubApiError> {
    let key = key_for_file(scope, owner, name, git_ref, path);
    if let Ok(Some(cached)) = cache::get::<Option<String>>(&key).await {
        return Ok(cached);
    }

    let contents = github_client::read_file(token, owner, name, git_ref, path).await?;
    let _ = cache::put(&key, &contents, ttl_for_ref(git_ref)).await;
    Ok(contents)
}

pub async fn list_pulls(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    state: &str,
) -> Result<Vec<GitHubPullRequest>, GitHubApiError> {
    let key = key_for_pulls(scope, owner, name, state);
    if let Ok(Some(pulls)) = cache::get::<Vec<GitHubPullRequest>>(&key).await {
        return Ok(pulls);
    }

    let pulls = github_client::list_pulls(token, owner, name, state).await?;
    let _ = cache::put(&key, &pulls, METADATA_TTL).await;
    Ok(pulls)
}

pub async fn get_pull(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<Option<GitHubPullDetail>, GitHubApiError> {
    let key = key_for_pull(scope, owner, name, number);
    if let Ok(Some(pull)) = cache::get::<GitHubPullDetail>(&key).await {
        return Ok(Some(pull));
    }

    let pull = github_client::get_pull(token, owner, name, number).await?;
    if let Some(detail) = &pull {
        let _ = cache::put(&key, detail, METADATA_TTL).await;
    }
    Ok(pull)
}

/// Two commits always have the same merge base, so it is cached for as long as any immutable read.
pub async fn get_merge_base(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    base_sha: &str,
    head_sha: &str,
) -> Result<String, GitHubApiError> {
    let key = key_for_merge_base(scope, owner, name, base_sha, head_sha);
    if let Ok(Some(sha)) = cache::get::<String>(&key).await {
        return Ok(sha);
    }

    let sha = github_client::get_merge_base(token, owner, name, base_sha, head_sha).await?;
    let _ = cache::put(&key, &sha, IMMUTABLE_TTL).await;
    Ok(sha)
}

/// Merging changes a pull's state everywhere it is listed, so drop it from every scope...
pub async fn forget_pull(user_id: Option<u64>, owner: &str, name: &str, number: u64) {
    let scopes = std::iter::once(CacheScope::Public).chain(user_id.map(CacheScope::User));
    for scope in scopes {
        let _ = cache::forget(&key_for_pull(scope, owner, name, number)).await;
        for state in ["open", "closed", "merged", "all"] {
            let _ = cache::forget(&key_for_pulls(scope, owner, name, state)).await;
        }
    }
}

/// The pull's node id and the files the user marked viewed on GitHub. Cached as briefly as the pull
/// itself, forgotten whenever the user marks files from here, and refetched when it was read at a
/// different head than `expected_head`: a push dismisses the viewed state of the files it changed.
pub async fn get_pull_viewed_files(
    user_id: u64,
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    expected_head: Option<&str>,
) -> Result<github_client::PullViewedFiles, GitHubApiError> {
    let key = key_for_pull_viewed_files(user_id, owner, name, number);
    if let Ok(Some(viewed)) = cache::get::<github_client::PullViewedFiles>(&key).await
        && expected_head.is_none_or(|head| viewed.head_sha.as_deref() == Some(head))
    {
        return Ok(viewed);
    }

    let viewed = github_client::get_pull_viewed_files(token, owner, name, number).await?;
    let _ = cache::put(&key, &viewed, METADATA_TTL).await;
    Ok(viewed)
}

pub async fn forget_pull_viewed_files(user_id: u64, owner: &str, name: &str, number: u64) {
    let _ = cache::forget(&key_for_pull_viewed_files(user_id, owner, name, number)).await;
}

pub async fn list_pull_files(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    number: u64,
    head_sha: &str,
) -> Result<Vec<GitHubPullFile>, GitHubApiError> {
    let key = key_for_pull_files(scope, owner, name, number, head_sha);
    if let Ok(Some(files)) = cache::get::<Vec<GitHubPullFile>>(&key).await {
        return Ok(files);
    }

    let files = github_client::list_pull_files(token, owner, name, number).await?;
    let _ = cache::put(&key, &files, ttl_for_ref(head_sha)).await;
    Ok(files)
}

pub async fn read_rendered_blob(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
    flavor: Flavor,
) -> Result<Option<CachedBlob>, GitHubApiError> {
    let key = key_for_rendered_blob(scope, owner, name, git_ref, path, flavor);
    if let Ok(Some(cached)) = cache::get::<CachedBlob>(&key).await {
        return Ok(Some(cached));
    }

    let (raw, config_paths) = tokio::join!(
        read_file(scope, token, owner, name, git_ref, path),
        config_paths_at(scope, token, owner, name, git_ref),
    );
    let Some(raw) = raw? else {
        return Ok(None);
    };

    let (transform, lookup_failed) =
        find_transform(scope, token, owner, name, git_ref, path, config_paths.as_deref()).await;
    let result = transforms::render_cached(&raw, path, &transform.with_flavor(flavor)).await;

    let blob = CachedBlob {
        path: path.to_string(),
        git_ref: git_ref.to_string(),
        raw,
        transformed: result.text,
        rendered: result.rendered,
        transform_error: result.error,
    };

    let ttl = if blob.transform_error.is_some() || lookup_failed {
        ERROR_TTL
    } else {
        ttl_for_ref(git_ref)
    };
    let _ = cache::put(&key, &blob, ttl).await;

    Ok(Some(blob))
}

/// Finds the transform for `path` from the nearest `.capisce/hub/config.toml` (or `.capisce/config.toml`),
/// walking from the file's directory up to the repository root.
pub async fn load_transform(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
) -> Transform {
    let config_paths = config_paths_at(scope, token, owner, name, git_ref).await;
    find_transform(scope, token, owner, name, git_ref, path, config_paths.as_deref())
        .await
        .0
}

/// `config_paths`, when known, skips configs that don't exist at this commit. The flag is true when a
/// config or script read failed transiently, so the caller can avoid caching the fallback for long.
async fn find_transform(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
    config_paths: Option<&[String]>,
) -> (Transform, bool) {
    let mut candidate_dirs: Vec<String> = Vec::new();
    let mut current_dir = path.rsplit_once('/').map(|(dir, _)| dir);
    while let Some(dir) = current_dir {
        candidate_dirs.push(dir.to_string());
        current_dir = dir.rsplit_once('/').map(|(parent, _)| parent);
    }
    candidate_dirs.push(String::new());

    for base_dir in candidate_dirs {
        for config_subdir in [".capisce/hub", ".capisce"] {
            let config_path = if base_dir.is_empty() {
                format!("{config_subdir}/config.toml")
            } else {
                format!("{base_dir}/{config_subdir}/config.toml")
            };

            if config_paths.is_some_and(|paths| !paths.contains(&config_path)) {
                continue;
            }

            let toml_text = match read_file(scope, token, owner, name, git_ref, &config_path).await {
                Ok(Some(text)) => text,
                Ok(None) => continue,
                Err(error) => {
                    tracing::warn!(owner, name, git_ref, config_path, error = %error, "Failed to read capisce config");
                    return (Transform::default_for_path(path), true);
                }
            };

            let Ok(config) = CompiledCapisceConfig::parse(&toml_text) else {
                return (Transform::default_for_path(path), false);
            };

            let relative_path = if base_dir.is_empty() {
                path
            } else {
                path.strip_prefix(&format!("{base_dir}/")).unwrap_or(path)
            };

            return match config.transform_for(relative_path).or_else(|| config.transform_for(path)) {
                Some(TransformRule::Preset { preset, options }) => (Transform::preset(preset, options.clone()), false),
                Some(TransformRule::Script { script, options }) => {
                    let clean_script = script.trim_start_matches('/');
                    let script_path = if base_dir.is_empty() {
                        format!("{config_subdir}/{clean_script}")
                    } else {
                        format!("{base_dir}/{config_subdir}/{clean_script}")
                    };
                    match read_file(scope, token, owner, name, git_ref, &script_path).await {
                        Ok(Some(source)) => (
                            Transform::Script {
                                path: script_path,
                                source,
                                options: options.clone(),
                            },
                            false,
                        ),
                        Ok(None) => (Transform::default_for_path(path), false),
                        Err(error) => {
                            tracing::warn!(owner, name, git_ref, script_path, error = %error, "Failed to read capisce transform script");
                            (Transform::default_for_path(path), true)
                        }
                    }
                }
                None => (Transform::default_for_path(path), false),
            };
        }
    }

    (Transform::default_for_path(path), false)
}

/// The capisce config files present at a commit, so a blob only fetches configs that exist instead of
/// probing every ancestor directory. `None` when the tree can't answer (a branch ref, a truncated
/// listing, or a failed request), which falls back to probing...
async fn config_paths_at(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
) -> Option<Vec<String>> {
    if !is_commit_sha(git_ref) {
        return None;
    }

    let key = key_for_config_paths(scope, owner, name, git_ref);
    if let Ok(Some(paths)) = cache::get::<Vec<String>>(&key).await {
        return Some(paths);
    }

    let tree = match github_client::get_tree(token, owner, name, git_ref).await {
        Ok(tree) => tree,
        Err(error) => {
            tracing::warn!(owner, name, git_ref, error = %error, "Failed to list tree for capisce config lookup");
            return None;
        }
    };
    let _ = cache::put(&key_for_tree(scope, owner, name, git_ref), &tree.entries, IMMUTABLE_TTL).await;
    if tree.truncated {
        return None;
    }

    let paths: Vec<String> = tree
        .entries
        .into_iter()
        .map(|entry| entry.path)
        .filter(|path| is_config_path(path))
        .collect();
    let _ = cache::put(&key, &paths, IMMUTABLE_TTL).await;
    Some(paths)
}

fn is_config_path(path: &str) -> bool {
    [".capisce/hub/config.toml", ".capisce/config.toml"]
        .iter()
        .any(|suffix| path == *suffix || path.ends_with(&format!("/{suffix}")))
}
