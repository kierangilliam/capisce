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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubPullRequest {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub draft: bool,
    pub html_url: String,
    pub user_login: String,
    pub head_ref: String,
    pub base_ref: String,
    pub updated_at: String,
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
struct PullBranchRef {
    #[serde(rename = "ref")]
    git_ref: String,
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
) -> Result<Vec<TreeEntry>, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/git/trees/{sha}?recursive=1");
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let parsed: GitTreeResponse = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(parsed
        .tree
        .into_iter()
        .filter(|item| item.kind == "blob")
        .map(|item| TreeEntry {
            path: item.path,
            sha: item.sha,
        })
        .collect())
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

pub async fn list_pulls(
    token: Option<&str>,
    owner: &str,
    name: &str,
) -> Result<Vec<GitHubPullRequest>, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/pulls?state=open&per_page=50");
    let response = send_get(&url, token, "application/vnd.github+json").await?;

    let status = response.status().as_u16();
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    let items: Vec<PullRequestApiItem> = response
        .json()
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    Ok(items
        .into_iter()
        .map(|item| GitHubPullRequest {
            number: item.number,
            title: item.title,
            state: item.state,
            draft: item.draft,
            html_url: item.html_url,
            user_login: item
                .user
                .map(|user| user.login)
                .unwrap_or_else(|| "ghost".to_string()),
            head_ref: item.head.git_ref,
            base_ref: item.base.git_ref,
            updated_at: item.updated_at,
        })
        .collect())
}

pub fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}
