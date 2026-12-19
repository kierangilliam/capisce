use laravel::http::client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

const GITHUB_API: &str = "https://api.github.com";

#[derive(Debug, Error)]
pub enum GitHubApiError {
    #[error("GitHub request failed: {0}")]
    Request(String),
    #[error("GitHub returned status {0}")]
    Status(u16),
}

impl GitHubApiError {
    /// The response for a GitHub failure: 429 when GitHub's rate limit ran out, so the page can say
    /// that signing in lifts it, and 502 for anything else.
    pub fn unavailable(&self) -> laravel::Error {
        match self {
            Self::Status(429) => laravel::abort(429),
            _ => laravel::abort(502),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TreeEntry {
    pub path: String,
    pub sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubRepository {
    pub default_branch: String,
    pub description: Option<String>,
    pub private: bool,
    pub html_url: String,
    #[serde(default)]
    pub allow_merge_commit: Option<bool>,
    #[serde(default)]
    pub allow_squash_merge: Option<bool>,
    #[serde(default)]
    pub allow_rebase_merge: Option<bool>,
    #[serde(default)]
    pub delete_branch_on_merge: Option<bool>,
}

impl GitHubRepository {
    /// GitHub only reports allowed merge methods to collaborators, so unknown means allowed...
    pub fn merge_methods(&self) -> Vec<&'static str> {
        [
            ("merge", self.allow_merge_commit),
            ("squash", self.allow_squash_merge),
            ("rebase", self.allow_rebase_merge),
        ]
        .into_iter()
        .filter(|(_, allowed)| allowed.unwrap_or(true))
        .map(|(method, _)| method)
        .collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubUserRepository {
    pub owner: String,
    pub name: String,
    pub full_name: String,
    pub default_branch: String,
    pub description: Option<String>,
    pub private: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubPullRequest {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub draft: bool,
    pub merged: bool,
    pub html_url: String,
    pub user_login: String,
    pub head_ref: String,
    #[serde(default)]
    pub head_sha: String,
    pub base_ref: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubPullDetail {
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
    /// GitHub's own rendering of `body`. Images and videos uploaded to GitHub only load through the
    /// short-lived signed URLs this HTML carries, so the page prefers it over rendering `body` itself.
    #[serde(default)]
    pub body_html: Option<String>,
    pub state: String,
    pub draft: bool,
    #[serde(default)]
    pub merged: bool,
    #[serde(default)]
    pub mergeable: Option<bool>,
    #[serde(default)]
    pub mergeable_state: Option<String>,
    pub html_url: String,
    pub user_login: String,
    pub head_ref: String,
    pub head_sha: String,
    pub base_ref: String,
    pub base_sha: String,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubPullFile {
    pub filename: String,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    pub changes: u64,
    pub patch: Option<String>,
    pub previous_filename: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubPullComment {
    pub id: u64,
    pub path: String,
    pub line: Option<u64>,
    pub side: String,
    pub body: String,
    pub author: String,
    pub author_avatar_url: Option<String>,
    pub created_at: String,
    pub in_reply_to_id: Option<u64>,
    pub html_url: String,
}

#[derive(Deserialize)]
struct PullCommentApiItem {
    id: u64,
    path: String,
    line: Option<u64>,
    original_line: Option<u64>,
    side: Option<String>,
    body: String,
    user: Option<PullCommentUser>,
    created_at: String,
    in_reply_to_id: Option<u64>,
    html_url: String,
}

#[derive(Deserialize)]
struct PullCommentUser {
    login: String,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct CompareResponse {
    merge_base_commit: GitRefObject,
}

#[derive(Deserialize)]
struct GitRefResponse {
    object: GitRefObject,
}

#[derive(Deserialize)]
struct GitRefObject {
    sha: String,
}

#[derive(Deserialize)]
struct GitTreeResponse {
    tree: Vec<GitTreeItem>,
    #[serde(default)]
    truncated: bool,
}

/// A commit's blobs, and whether GitHub cut the listing short for a very large repository.
#[derive(Debug, Clone)]
pub struct GitTree {
    pub entries: Vec<TreeEntry>,
    pub truncated: bool,
}

#[derive(Deserialize)]
struct GitTreeItem {
    path: String,
    sha: String,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct PullRequestApiItem {
    number: u64,
    title: String,
    state: String,
    #[serde(default)]
    draft: bool,
    merged_at: Option<String>,
    html_url: String,
    updated_at: String,
    user: Option<PullUser>,
    head: PullBranchRef,
    base: PullBranchRef,
}

#[derive(Deserialize)]
struct PullUser {
    login: String,
}

#[derive(Deserialize)]
struct UserRepoApiItem {
    name: String,
    full_name: String,
    default_branch: String,
    description: Option<String>,
    #[serde(default)]
    private: bool,
    updated_at: String,
    owner: PullUser,
}

#[derive(Deserialize)]
struct PullBranchRef {
    #[serde(rename = "ref")]
    git_ref: String,
    #[serde(default)]
    sha: String,
}

#[derive(Deserialize)]
struct PullDetailApiItem {
    number: u64,
    title: String,
    body: Option<String>,
    #[serde(default)]
    body_html: Option<String>,
    state: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    merged: bool,
    mergeable: Option<bool>,
    mergeable_state: Option<String>,
    html_url: String,
    updated_at: String,
    #[serde(default)]
    additions: u64,
    #[serde(default)]
    deletions: u64,
    #[serde(default)]
    changed_files: u64,
    user: Option<PullUser>,
    head: PullBranchRef,
    base: PullBranchRef,
}

/// The API URL of a repository. Every piece a caller passes in goes through `segment`, `segments`
/// or `query_value`: a raw `..`, `?` or `#` would point the request at another repository or
/// endpoint than the one whose visibility was checked.
fn repo_url(owner: &str, name: &str) -> Result<String, GitHubApiError> {
    Ok(format!("{GITHUB_API}/repos/{}/{}", segment(owner)?, segment(name)?))
}

/// One percent-encoded path segment. `.` and `..` are refused, not encoded: URL parsing reads
/// `%2e%2e` as `..` too.
fn segment(value: &str) -> Result<String, GitHubApiError> {
    if matches!(value, "" | "." | "..") {
        return Err(GitHubApiError::Status(404));
    }
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    Ok(encoded)
}

/// A `/`-separated path (a file path, or a branch name with slashes), each part a `segment`.
fn segments(value: &str) -> Result<String, GitHubApiError> {
    Ok(value.split('/').map(segment).collect::<Result<Vec<_>, _>>()?.join("/"))
}

fn query_value(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// A token for signed-out reads, honored only in local development, where it lends the developer's
/// own GitHub login to raise the rate limit. A deployed server never holds a shared token: one that
/// could see private repositories would be a standing way for a mistake to leak them, so signed-out
/// visitors there read GitHub anonymously and see only what GitHub shows everyone.
pub fn public_token() -> Option<String> {
    if std::env::var("APP_ENV").as_deref() != Ok("local") {
        return None;
    }
    std::env::var("GITHUB_PUBLIC_TOKEN")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

async fn send_get(
    url: &str,
    token: Option<&str>,
    accept: &str,
) -> Result<client::Response, GitHubApiError> {
    let request = client::get(url)
        .header("user-agent", "capiscehub")
        .header("accept", accept)
        .header("x-github-api-version", "2022-11-28");

    let response = match token {
        Some(access) => request.token(access).await,
        None => request.await,
    }
    .map_err(|error| GitHubApiError::Request(error.to_string()))?;
    if is_rate_limited(&response) {
        return Err(GitHubApiError::Status(429));
    }
    Ok(response)
}

/// GitHub answers 429, or 403 with no requests remaining, once a token or (for signed-out readers)
/// the server's address has used up its hourly allowance.
fn is_rate_limited(response: &client::Response) -> bool {
    let status = response.status().as_u16();
    status == 429 || (status == 403 && response.header("x-ratelimit-remaining") == Some("0"))
}

pub async fn get_repository(
    token: Option<&str>,
    owner: &str,
    name: &str,
) -> Result<Option<GitHubRepository>, GitHubApiError> {
    let url = repo_url(owner, name)?;
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if status == 404 {
        return Ok(None);
    }
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let parsed: GitHubRepository = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(Some(parsed))
}

/// Whether `token`'s user can push to the repository. Read fresh every time: GitHub reports the
/// permissions of whoever asks, so the answer must never come from a cache another user filled.
pub async fn can_push(token: &str, owner: &str, name: &str) -> Result<bool, GitHubApiError> {
    #[derive(Deserialize)]
    struct Permissions {
        #[serde(default)]
        push: bool,
    }
    #[derive(Deserialize)]
    struct WithPermissions {
        permissions: Option<Permissions>,
    }

    let url = repo_url(owner, name)?;
    let response = send_get(&url, Some(token), "application/vnd.github+json").await?;
    let status = response.status().as_u16();
    if status == 404 {
        return Ok(false);
    }
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }
    let parsed: WithPermissions = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;
    Ok(parsed.permissions.is_some_and(|permissions| permissions.push))
}

pub async fn resolve_branch_sha(
    token: Option<&str>,
    owner: &str,
    name: &str,
    branch: &str,
) -> Result<String, GitHubApiError> {
    let url = format!("{base}/git/ref/heads/{branch}", base = repo_url(owner, name)?, branch = segments(branch)?);
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let parsed: GitRefResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(parsed.object.sha)
}

/// The commit a pull request's diff is taken against: the merge base of its base and head commits.
/// A pull's `base.sha` is the base branch tip, so diffing against it would show everything merged
/// into the base branch since the pull branched off as reverted by the pull.
pub async fn get_merge_base(
    token: Option<&str>,
    owner: &str,
    name: &str,
    base_sha: &str,
    head_sha: &str,
) -> Result<String, GitHubApiError> {
    // `per_page=1` keeps GitHub from listing every commit in the range; only the merge base is read.
    let url = format!(
        "{base}/compare/{base_sha}...{head_sha}?per_page=1",
        base = repo_url(owner, name)?,
        base_sha = segment(base_sha)?,
        head_sha = segment(head_sha)?,
    );
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let parsed: CompareResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(parsed.merge_base_commit.sha)
}

pub async fn list_tree(
    token: Option<&str>,
    owner: &str,
    name: &str,
    sha: &str,
) -> Result<Vec<TreeEntry>, GitHubApiError> {
    get_tree(token, owner, name, sha).await.map(|tree| tree.entries)
}

pub async fn get_tree(
    token: Option<&str>,
    owner: &str,
    name: &str,
    sha: &str,
) -> Result<GitTree, GitHubApiError> {
    let url = format!("{base}/git/trees/{sha}?recursive=1", base = repo_url(owner, name)?, sha = segment(sha)?);
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let parsed: GitTreeResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(GitTree {
        entries: parsed
            .tree
            .into_iter()
            .filter(|item| item.kind == "blob")
            .map(|item| TreeEntry {
                path: item.path,
                sha: item.sha,
            })
            .collect(),
        truncated: parsed.truncated,
    })
}

pub async fn read_file(
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
) -> Result<Option<String>, GitHubApiError> {
    let url = format!(
        "{base}/contents/{path}?ref={git_ref}",
        base = repo_url(owner,
        name)?,
        path = segments(path)?,
        git_ref = query_value(git_ref),
    );
    let response = send_get(&url, token, "application/vnd.github.raw+json").await?;

    let status = response.status().as_u16();
    if status == 404 {
        return Ok(None);
    }
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    Ok(Some(response.text().to_string()))
}

pub async fn read_file_bytes(
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
) -> Result<Option<Vec<u8>>, GitHubApiError> {
    let url = format!(
        "{base}/contents/{path}?ref={git_ref}",
        base = repo_url(owner,
        name)?,
        path = segments(path)?,
        git_ref = query_value(git_ref),
    );
    let response = send_get(&url, token, "application/vnd.github.raw+json").await?;

    let status = response.status().as_u16();
    if status == 404 {
        return Ok(None);
    }
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    Ok(Some(response.bytes().to_vec()))
}

pub async fn list_pulls(
    token: Option<&str>,
    owner: &str,
    name: &str,
    state_filter: &str,
) -> Result<Vec<GitHubPullRequest>, GitHubApiError> {
    let api_state = match state_filter {
        "closed" | "merged" => "closed",
        "all" => "all",
        _ => "open",
    };
    let url = format!("{base}/pulls?state={api_state}&per_page=50", base = repo_url(owner, name)?);
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let items: Vec<PullRequestApiItem> = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let mut pulls: Vec<GitHubPullRequest> = items
        .into_iter()
        .map(|item| GitHubPullRequest {
            number: item.number,
            title: item.title,
            state: item.state,
            draft: item.draft,
            merged: item.merged_at.is_some(),
            html_url: item.html_url,
            user_login: item
                .user
                .map(|user| user.login)
                .unwrap_or_else(|| "ghost".to_string()),
            head_ref: item.head.git_ref,
            head_sha: item.head.sha,
            base_ref: item.base.git_ref,
            updated_at: item.updated_at,
        })
        .collect();

    match state_filter {
        "merged" => pulls.retain(|pull| pull.merged),
        "closed" => pulls.retain(|pull| !pull.merged),
        "open" => pulls.retain(|pull| pull.state == "open" && !pull.merged),
        _ => {}
    }

    Ok(pulls)
}

pub async fn get_pull(
    token: Option<&str>,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<Option<GitHubPullDetail>, GitHubApiError> {
    let url = format!("{base}/pulls/{number}", base = repo_url(owner, name)?);
    // `full` adds `body_html`, whose attachment URLs are signed for a few minutes.
    let response = send_get(&url, token, "application/vnd.github.full+json").await?;

    let status = response.status().as_u16();
    if status == 404 {
        return Ok(None);
    }
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let item: PullDetailApiItem = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(Some(GitHubPullDetail {
        number: item.number,
        title: item.title,
        body: item.body,
        body_html: item.body_html,
        state: item.state,
        draft: item.draft,
        merged: item.merged,
        mergeable: item.mergeable,
        mergeable_state: item.mergeable_state,
        html_url: item.html_url,
        user_login: item
            .user
            .map(|user| user.login)
            .unwrap_or_else(|| "ghost".to_string()),
        head_ref: item.head.git_ref,
        head_sha: item.head.sha,
        base_ref: item.base.git_ref,
        base_sha: item.base.sha,
        additions: item.additions,
        deletions: item.deletions,
        changed_files: item.changed_files,
        updated_at: item.updated_at,
    }))
}

pub async fn list_pull_files(
    token: Option<&str>,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<Vec<GitHubPullFile>, GitHubApiError> {
    let url = format!("{base}/pulls/{number}/files?per_page=100", base = repo_url(owner, name)?);
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))
}

fn map_pull_comment(item: PullCommentApiItem) -> GitHubPullComment {
    let (author, author_avatar_url) = match item.user {
        Some(user) => (user.login, user.avatar_url),
        None => ("ghost".to_string(), None),
    };
    GitHubPullComment {
        id: item.id,
        path: item.path,
        line: item.line.or(item.original_line),
        side: item.side.unwrap_or_else(|| "RIGHT".to_string()),
        body: item.body,
        author,
        author_avatar_url,
        created_at: item.created_at,
        in_reply_to_id: item.in_reply_to_id,
        html_url: item.html_url,
    }
}

pub async fn list_pull_comments(
    token: Option<&str>,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<Vec<GitHubPullComment>, GitHubApiError> {
    let url = format!("{base}/pulls/{number}/comments?per_page=100", base = repo_url(owner, name)?);
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let items: Vec<PullCommentApiItem> = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(items.into_iter().map(map_pull_comment).collect())
}

#[allow(clippy::too_many_arguments)]
pub async fn create_pull_comment(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    commit_id: &str,
    path: &str,
    line: u64,
    side: &str,
    body: &str,
    in_reply_to: Option<u64>,
) -> Result<GitHubPullComment, GitHubApiError> {
    let (url, payload) = if let Some(reply_id) = in_reply_to {
        (
            format!("{base}/pulls/{number}/comments/{reply_id}/replies", base = repo_url(owner, name)?),
            serde_json::json!({ "body": body }),
        )
    } else {
        (
            format!("{base}/pulls/{number}/comments", base = repo_url(owner, name)?),
            serde_json::json!({
                "body": body,
                "commit_id": commit_id,
                "path": path,
                "line": line,
                "side": side,
            }),
        )
    };

    let response = client::post(&url)
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github+json")
        .json(&payload)
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let item: PullCommentApiItem = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(map_pull_comment(item))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PullMergeOutcome {
    Merged { sha: String },
    Rejected { status: u16, message: String },
}

#[derive(Deserialize)]
struct PullMergeApiResponse {
    sha: String,
}

#[derive(Deserialize)]
struct GitHubErrorBody {
    message: Option<String>,
}

const REST_API_VERSION: &str = "2022-11-28";
/// The API version that carries GitHub's native stacked pull requests (stacks API, async merges).
const STACKS_API_VERSION: &str = "2026-03-10";

/// A write GitHub answered, with the `message` of its error body (empty on success).
struct WriteResponse {
    status: u16,
    message: String,
    response: client::Response,
}

impl WriteResponse {
    fn successful(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

async fn send_write(
    request: client::PendingRequest,
    token: &str,
    api_version: &str,
    body: Option<serde_json::Value>,
) -> Result<WriteResponse, GitHubApiError> {
    let request = request
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", api_version);
    let request = match body {
        Some(body) => request.json(body),
        None => request,
    };
    let response = request
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let status = response.status().as_u16();
    if status == 401 {
        return Err(GitHubApiError::Status(status));
    }
    let message = if response.successful() {
        String::new()
    } else {
        response
            .json::<GitHubErrorBody>()
            .ok()
            .and_then(|body| body.message)
            .unwrap_or_default()
    };
    Ok(WriteResponse {
        status,
        message,
        response,
    })
}

pub async fn merge_pull(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    merge_method: &str,
    expected_head_sha: &str,
) -> Result<PullMergeOutcome, GitHubApiError> {
    let url = format!("{base}/pulls/{number}/merge", base = repo_url(owner, name)?);
    let sent = send_write(
        client::put(&url),
        token,
        REST_API_VERSION,
        Some(serde_json::json!({ "merge_method": merge_method, "sha": expected_head_sha })),
    )
    .await?;

    if !sent.successful() {
        return Ok(PullMergeOutcome::Rejected {
            status: sent.status,
            message: sent.message,
        });
    }

    let merged: PullMergeApiResponse = sent
        .response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(PullMergeOutcome::Merged { sha: merged.sha })
}

/// GitHub refuses its synchronous merge endpoint for pull requests in a native stack
/// ("Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead.").
pub fn requires_async_merge(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    message.contains("stacked") || message.contains("asynchronous merge")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsyncMergeStatus {
    Pending,
    Merged,
    Enqueued,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AsyncMerge {
    pub status: AsyncMergeStatus,
    pub uuid: Option<String>,
    pub sha: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AsyncMergeOutcome {
    Accepted(AsyncMerge),
    Rejected { status: u16, message: String },
}

#[derive(Deserialize)]
struct AsyncMergeApiResponse {
    status: String,
    #[serde(default)]
    details: AsyncMergeApiDetails,
}

#[derive(Deserialize, Default)]
struct AsyncMergeApiDetails {
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    uuid: Option<String>,
    #[serde(default)]
    sha: Option<String>,
}

fn parse_async_merge(response: &client::Response) -> Result<AsyncMerge, GitHubApiError> {
    let body: AsyncMergeApiResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;
    let status = match body.status.as_str() {
        "merged" => AsyncMergeStatus::Merged,
        "enqueued" => AsyncMergeStatus::Enqueued,
        "failed" => AsyncMergeStatus::Failed,
        _ => AsyncMergeStatus::Pending,
    };
    Ok(AsyncMerge {
        status,
        uuid: body.details.uuid,
        sha: body.details.sha,
        message: body.details.message.unwrap_or_default(),
    })
}

/// Requests a merge through GitHub's asynchronous endpoint, the only one that can merge a native
/// stack. Merging a stacked pull request lands every unmerged pull request beneath it as well.
pub async fn merge_pull_async(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    merge_method: &str,
    expected_head_sha: &str,
) -> Result<AsyncMergeOutcome, GitHubApiError> {
    let url = format!("{base}/pulls/{number}/merge-async", base = repo_url(owner, name)?);
    let sent = send_write(
        client::put(&url),
        token,
        STACKS_API_VERSION,
        Some(serde_json::json!({ "merge_method": merge_method, "sha": expected_head_sha })),
    )
    .await?;

    if !sent.successful() {
        return Ok(AsyncMergeOutcome::Rejected {
            status: sent.status,
            message: sent.message,
        });
    }
    Ok(AsyncMergeOutcome::Accepted(parse_async_merge(&sent.response)?))
}

pub async fn get_async_merge(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    uuid: &str,
) -> Result<AsyncMerge, GitHubApiError> {
    let url = format!("{base}/pulls/{number}/merge-async/{uuid}", base = repo_url(owner, name)?);
    let sent = send_write(client::get(&url), token, STACKS_API_VERSION, None).await?;
    if !sent.successful() {
        return Err(GitHubApiError::Status(sent.status));
    }
    parse_async_merge(&sent.response)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeStackPull {
    pub number: u64,
    pub merged: bool,
    pub open: bool,
}

/// A stack GitHub tracks natively, as opposed to one inferred from base/head branches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeStack {
    pub number: u64,
    pub base_ref: String,
    /// Bottom to top.
    pub pulls: Vec<NativeStackPull>,
}

impl NativeStack {
    /// Open, unmerged pull requests beneath `number`, bottom first.
    pub fn unmerged_below(&self, number: u64) -> Vec<u64> {
        self.pulls
            .iter()
            .take_while(|pull| pull.number != number)
            .filter(|pull| pull.open && !pull.merged)
            .map(|pull| pull.number)
            .collect()
    }
}

#[derive(Deserialize)]
struct NativeStackApiItem {
    number: u64,
    #[serde(default)]
    base: Option<NativeStackApiBase>,
    #[serde(default)]
    pull_requests: Vec<NativeStackApiPull>,
}

#[derive(Deserialize)]
struct NativeStackApiBase {
    #[serde(rename = "ref")]
    git_ref: String,
}

#[derive(Deserialize)]
struct NativeStackApiPull {
    number: u64,
    #[serde(default)]
    state: String,
    #[serde(default)]
    merged_at: Option<String>,
}

/// The native GitHub stack containing `number`, if any. Hosts or repositories without stacked
/// pull requests answer 404, which means "not stacked".
pub async fn get_pull_stack(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<Option<NativeStack>, GitHubApiError> {
    let url = format!("{base}/stacks?pull_request={number}", base = repo_url(owner, name)?);
    let sent = send_write(client::get(&url), token, STACKS_API_VERSION, None).await?;
    if matches!(sent.status, 404 | 410 | 422) {
        return Ok(None);
    }
    if !sent.successful() {
        return Err(GitHubApiError::Status(sent.status));
    }

    let body: serde_json::Value = sent
        .response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;
    let items = match body {
        serde_json::Value::Array(items) => items,
        serde_json::Value::Object(mut object) => match object.remove("stacks") {
            Some(serde_json::Value::Array(items)) => items,
            _ => Vec::new(),
        },
        _ => Vec::new(),
    };

    Ok(items
        .into_iter()
        .filter_map(|item| serde_json::from_value::<NativeStackApiItem>(item).ok())
        .find(|stack| stack.pull_requests.iter().any(|pull| pull.number == number))
        .map(|stack| NativeStack {
            number: stack.number,
            base_ref: stack.base.map(|base| base.git_ref).unwrap_or_default(),
            pulls: stack
                .pull_requests
                .into_iter()
                .map(|pull| NativeStackPull {
                    number: pull.number,
                    merged: pull.merged_at.is_some(),
                    open: pull.state == "open",
                })
                .collect(),
        }))
}

/// Outcome of a write GitHub may refuse for a reason worth showing the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteOutcome {
    Done,
    Rejected { status: u16, message: String },
}

impl From<WriteResponse> for WriteOutcome {
    fn from(sent: WriteResponse) -> Self {
        if sent.successful() {
            Self::Done
        } else {
            Self::Rejected {
                status: sent.status,
                message: sent.message,
            }
        }
    }
}

pub async fn update_pull_base(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    base: &str,
) -> Result<WriteOutcome, GitHubApiError> {
    let url = format!("{base}/pulls/{number}", base = repo_url(owner, name)?);
    let body = serde_json::json!({ "base": base });
    Ok(send_write(client::patch(&url), token, REST_API_VERSION, Some(body)).await?.into())
}

/// Closes or reopens a pull request (`state` is `closed` or `open`).
pub async fn update_pull_state(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    state: &str,
) -> Result<WriteOutcome, GitHubApiError> {
    let url = format!("{base}/pulls/{number}", base = repo_url(owner, name)?);
    let body = serde_json::json!({ "state": state });
    Ok(send_write(client::patch(&url), token, REST_API_VERSION, Some(body)).await?.into())
}

/// Merges the base branch into the pull request's head branch (GitHub's "Update branch").
pub async fn update_pull_branch(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    expected_head_sha: &str,
) -> Result<WriteOutcome, GitHubApiError> {
    let url = format!("{base}/pulls/{number}/update-branch", base = repo_url(owner, name)?);
    let body = serde_json::json!({ "expected_head_sha": expected_head_sha });
    Ok(send_write(client::put(&url), token, REST_API_VERSION, Some(body)).await?.into())
}

pub async fn delete_branch(
    token: &str,
    owner: &str,
    name: &str,
    branch: &str,
) -> Result<WriteOutcome, GitHubApiError> {
    let url = format!("{base}/git/refs/heads/{branch}", base = repo_url(owner, name)?, branch = segments(branch)?);
    Ok(send_write(client::delete(&url), token, REST_API_VERSION, None).await?.into())
}

async fn send_graphql(
    token: &str,
    query: &str,
    variables: serde_json::Value,
) -> Result<serde_json::Value, GitHubApiError> {
    let url = format!("{GITHUB_API}/graphql");
    let response = client::post(&url)
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github+json")
        .json(&serde_json::json!({ "query": query, "variables": variables }))
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))
}

/// GitHub's viewed state for a pull, read at `head_sha`. A push dismisses the viewed state of the
/// files it changed, so a list read at an older head is stale.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PullViewedFiles {
    pub node_id: Option<String>,
    pub head_sha: Option<String>,
    pub viewed: Vec<String>,
}

pub async fn get_pull_viewed_files(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<PullViewedFiles, GitHubApiError> {
    const QUERY: &str = r#"
        query($owner: String!, $name: String!, $number: Int!) {
            repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                    id
                    headRefOid
                    files(first: 100) {
                        nodes {
                            path
                            viewerViewedState
                        }
                    }
                }
            }
        }
    "#;

    let body = send_graphql(
        token,
        QUERY,
        serde_json::json!({ "owner": owner, "name": name, "number": number }),
    )
    .await?;

    let pr = &body["data"]["repository"]["pullRequest"];
    let node_id = pr["id"].as_str().map(str::to_string);
    let head_sha = pr["headRefOid"].as_str().map(str::to_string);
    let viewed = pr["files"]["nodes"]
        .as_array()
        .map(|nodes| {
            nodes
                .iter()
                .filter(|node| node["viewerViewedState"].as_str() == Some("VIEWED"))
                .filter_map(|node| node["path"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    Ok(PullViewedFiles { node_id, head_sha, viewed })
}

pub async fn set_pull_file_viewed(
    token: &str,
    pull_node_id: &str,
    path: &str,
    viewed: bool,
) -> Result<(), GitHubApiError> {
    let mutation = if viewed {
        r#"
            mutation($pullRequestId: ID!, $path: String!) {
                markFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
                    pullRequest { id }
                }
            }
        "#
    } else {
        r#"
            mutation($pullRequestId: ID!, $path: String!) {
                unmarkFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
                    pullRequest { id }
                }
            }
        "#
    };

    send_graphql(
        token,
        mutation,
        serde_json::json!({ "pullRequestId": pull_node_id, "path": path }),
    )
    .await?;

    Ok(())
}

pub async fn list_user_repositories(
    token: &str,
) -> Result<Vec<GitHubUserRepository>, GitHubApiError> {
    let url = format!(
        "{GITHUB_API}/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member"
    );
    let response = send_get(&url, Some(token), "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let items: Vec<UserRepoApiItem> = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(items
        .into_iter()
        .map(|item| GitHubUserRepository {
            owner: item.owner.login,
            name: item.name,
            full_name: item.full_name,
            default_branch: item.default_branch,
            description: item.description,
            private: item.private,
            updated_at: item.updated_at,
        })
        .collect())
}

pub fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}
