use laravel::http::client;
use serde::Deserialize;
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

#[derive(Debug, Clone)]
pub struct TreeEntry {
    pub path: String,
    pub sha: String,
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

pub async fn resolve_branch_sha(
    token: &str,
    owner: &str,
    name: &str,
    branch: &str,
) -> Result<String, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/git/ref/heads/{branch}");
    let response = client::get(&url)
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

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
    token: &str,
    owner: &str,
    name: &str,
    sha: &str,
) -> Result<Vec<TreeEntry>, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/git/trees/{sha}?recursive=1");
    let response = client::get(&url)
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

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
    token: &str,
    owner: &str,
    name: &str,
    git_ref: &str,
    path: &str,
) -> Result<Option<String>, GitHubApiError> {
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/contents/{path}?ref={git_ref}");
    let response = client::get(&url)
        .token(token)
        .header("user-agent", "capiscehub")
        .header("accept", "application/vnd.github.raw+json")
        .header("x-github-api-version", "2022-11-28")
        .await
        .map_err(|error| GitHubApiError::Request(error.to_string()))?;

    let status = response.status().as_u16();
    if status == 404 {
        return Ok(None);
    }
    if !response.successful() {
        return Err(GitHubApiError::Status(status));
    }

    Ok(Some(response.text().to_string()))
}

pub fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}
