use std::collections::HashMap;

use laravel::inertia::{self, Page, props};
use laravel::model::create;
use laravel::prelude::*;

use crate::models::{BranchRead, Repository, User};
use crate::services::capisce_config::CompiledCapisceConfig;
use crate::services::comprehension::{ReadMark, summarize_comprehension};
use crate::services::github_client;

#[laravel::input]
#[validate(authenticated)]
pub struct NewRepository {
    #[validate(required)]
    pub owner: String,
    #[validate(required)]
    pub name: String,
    pub default_branch: Option<String>,
}

pub async fn index() -> laravel::Result<Page> {
    let repositories = Repository::query().order_by(Repository::name.asc()).get().await?;

    Ok(inertia::render("Repositories/Index", props! { repositories }))
}

pub async fn store(Valid(input): Valid<NewRepository>) -> laravel::Result<Json<Repository>> {
    let existing = Repository::query()
        .filter(Repository::owner.eq(&input.owner) & Repository::name.eq(&input.name))
        .first()
        .await?;

    if let Some(repo) = existing {
        return Ok(Json(repo));
    }

    let repository = create!(Repository {
        owner: input.owner,
        name: input.name,
        default_branch: input.default_branch.unwrap_or_else(|| "main".to_string()),
    })
    .await?;

    Ok(Json(repository))
}

pub async fn show(
    Params((owner, name)): Params<(String, String)>,
    Authenticated(user): Authenticated<User>,
) -> laravel::Result<Page> {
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

    if let Some(token) = &user.github_token
        && let Ok(sha) = github_client::resolve_branch_sha(&token.access, &owner, &name, &branch).await
    {
        head_sha = Some(sha.clone());
        if let Ok(Some(toml_text)) =
            github_client::read_file(&token.access, &owner, &name, &sha, ".capisce/config.toml").await
            && let Ok(parsed) = CompiledCapisceConfig::parse(&toml_text)
        {
            config = parsed;
        }
        if let Ok(tree) = github_client::list_tree(&token.access, &owner, &name, &sha).await {
            for entry in tree {
                hashes.insert(entry.path.clone(), entry.sha);
                paths.push(entry.path);
            }
        }
    }

    let reads = BranchRead::query()
        .filter(
            BranchRead::repository_id.eq(repository.id)
                & BranchRead::user_id.eq(user.id)
                & BranchRead::branch.eq(&branch),
        )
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
