use std::collections::HashMap;
use std::path::Path;

use laravel::inertia::{self, Page, props};
use laravel::prelude::*;

use crate::models::{BranchRead, Repository};
use crate::services::capisce_config::CompiledCapisceConfig;
use crate::services::comprehension::{ReadMark, summarize_comprehension};
use crate::services::git_repository::{content_hash, list_tree, read_blob, resolve_ref};

pub async fn index() -> laravel::Result<Page> {
    let repositories = Repository::query().order_by(Repository::name.asc()).get().await?;

    Ok(inertia::render("Repositories/Index", props! { repositories }))
}

pub async fn show(Params((owner, name)): Params<(String, String)>) -> laravel::Result<Page> {
    let Some(repository) = Repository::query()
        .filter(Repository::owner.eq(&owner) & Repository::name.eq(&name))
        .first()
        .await?
    else {
        return Err(laravel::abort(404));
    };

    let branch = repository.default_branch.clone();
    let mut head_sha: Option<String> = None;
    let mut paths: Vec<String> = Vec::new();
    let mut hashes: HashMap<String, String> = HashMap::new();
    let mut config = CompiledCapisceConfig::default();

    if let Some(local_path) = &repository.local_path {
        let dir = Path::new(local_path);
        if let Ok(sha) = resolve_ref(dir, &branch).await {
            head_sha = Some(sha.clone());
            if let Ok(Some(toml_text)) = read_blob(dir, &sha, ".capisce/config.toml").await
                && let Ok(parsed) = CompiledCapisceConfig::parse(&toml_text)
            {
                config = parsed;
            }
            if let Ok(tree) = list_tree(dir, &sha).await {
                for path in &tree {
                    if let Ok(Some(text)) = read_blob(dir, &sha, path).await {
                        hashes.insert(path.clone(), content_hash(&text));
                    }
                }
                paths = tree;
            }
        }
    }

    let reads = BranchRead::query()
        .filter(BranchRead::repository_id.eq(repository.id) & BranchRead::branch.eq(&branch))
        .get()
        .await?;

    let marks: Vec<ReadMark> = reads.iter().map(ReadMark::from).collect();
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
