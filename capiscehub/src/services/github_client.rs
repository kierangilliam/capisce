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
    pub base_ref: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubPullDetail {
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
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
    truncated: Option<bool>,
}

pub struct GitHubTree {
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

pub fn public_token() -> Option<String> {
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

    match token {
        Some(access) => request.token(access).await,
        None => request.await,
    }
    .map_err(|error| GitHubApiError::Request(error.to_string()))
}

pub async fn get_repository(
    token: Option<&str>,
    owner: &str,
    name: &str,
) -> Result<Option<GitHubRepository>, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}");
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

pub async fn resolve_branch_sha(
    token: Option<&str>,
    owner: &str,
    name: &str,
    branch: &str,
) -> Result<String, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/git/ref/heads/{branch}");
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

pub async fn list_tree(
    token: Option<&str>,
    owner: &str,
    name: &str,
    sha: &str,
) -> Result<GitHubTree, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/git/trees/{sha}?recursive=1");
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let parsed: GitTreeResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let entries = parsed
        .tree
        .into_iter()
        .filter(|item| item.kind == "blob")
        .map(|item| TreeEntry {
            path: item.path,
            sha: item.sha,
        })
        .collect();

    Ok(GitHubTree { entries, truncated: parsed.truncated.unwrap_or(true) })
}

pub async fn read_file(
    token: Option<&str>,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
) -> Result<Option<String>, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/contents/{path}?ref={git_ref}");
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
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/contents/{path}?ref={git_ref}");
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
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/pulls?state={api_state}&per_page=50");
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
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/pulls/{number}");
    let response = send_get(&url, token, "application/vnd.github+json").await?;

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
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/pulls/{number}/files?per_page=100");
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
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/pulls/{number}/comments?per_page=100");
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
            format!("{GITHUB_API}/repos/{owner}/{name}/pulls/{number}/comments/{reply_id}/replies"),
            serde_json::json!({ "body": body }),
        )
    } else {
        (
            format!("{GITHUB_API}/repos/{owner}/{name}/pulls/{number}/comments"),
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

pub async fn merge_pull(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
    merge_method: &str,
    expected_head_sha: &str,
) -> Result<PullMergeOutcome, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/pulls/{number}/merge");
    let response = client::put(&url)
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .json(serde_json::json!({ "merge_method": merge_method, "sha": expected_head_sha }))
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let status = response.status().as_u16();
    if status == 401 {
        return Err(GitHubApiError::Status(status));
    }
    if !response.successful() {
        let message = response
            .json::<GitHubErrorBody>()
            .ok()
            .and_then(|body| body.message)
            .unwrap_or_default();
        return Ok(PullMergeOutcome::Rejected { status, message });
    }

    let merged: PullMergeApiResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(PullMergeOutcome::Merged { sha: merged.sha })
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

pub async fn get_pull_viewed_files(
    token: &str,
    owner: &str,
    name: &str,
    number: u64,
) -> Result<(Option<String>, Vec<String>), GitHubApiError> {
    const QUERY: &str = r#"
        query($owner: String!, $name: String!, $number: Int!) {
            repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                    id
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

    Ok((node_id, viewed))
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
