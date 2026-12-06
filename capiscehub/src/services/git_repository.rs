use std::path::Path;

use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::process::Command;

#[derive(Debug, Error)]
pub enum GitError {
    #[error("git command failed: {0}")]
    Command(String),
}

async fn run_git(repo_dir: &Path, args: &[&str]) -> Result<String, GitError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo_dir)
        .args(args)
        .output()
        .await
        .map_err(|error| GitError::Command(error.to_string()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(GitError::Command(stderr.trim().to_string()));
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub async fn resolve_ref(repo_dir: &Path, git_ref: &str) -> Result<String, GitError> {
    Ok(run_git(repo_dir, &["rev-parse", git_ref]).await?.trim().to_string())
}

pub async fn list_tree(repo_dir: &Path, git_ref: &str) -> Result<Vec<String>, GitError> {
    let output = run_git(repo_dir, &["ls-tree", "-r", "--name-only", "-z", git_ref]).await?;
    Ok(output.split('\0').filter(|entry| !entry.is_empty()).map(str::to_string).collect())
}

pub async fn read_blob(repo_dir: &Path, git_ref: &str, path: &str) -> Result<Option<String>, GitError> {
    let spec = format!("{git_ref}:{path}");
    match run_git(repo_dir, &["show", &spec]).await {
        Ok(content) => Ok(Some(content)),
        Err(_) => Ok(None),
    }
}

pub fn content_hash(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}
