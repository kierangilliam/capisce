use app::models::{BranchRead, Repository, User};
use laravel::http::client::{self, HttpFake};
use laravel::testing::prelude::*;

/// The repositories are public on GitHub, so everyone may review them.
fn public_github() -> HttpFake {
    client::fake().with(
        "api.github.com/repos/*",
        json!({ "default_branch": "main", "private": false, "html_url": "" }),
    )
}

async fn mark_read(app: &Application, user: &User, repository: &Repository, path: &str) {
    app.post(format!("/api/repositories/{}/reads", repository.id))
        .acting_as(user)
        .json(json!({ "branch": "main", "path": path, "content_hash": "abc123" }))
        .await
        .assert_ok();
}

async fn read_paths(repository: &Repository) -> Vec<String> {
    let mut paths: Vec<String> = BranchRead::query()
        .filter(BranchRead::repository_id.eq(repository.id))
        .get()
        .await
        .unwrap()
        .into_iter()
        .map(|read| read.path)
        .collect();
    paths.sort();
    paths
}

#[laravel::test]
async fn unmarks_only_the_given_files(app: Application) {
    let _github = public_github();
    let user = User::factory().create().await.unwrap();
    let repository = Repository::factory().create().await.unwrap();
    for path in ["README.md", "src/lib.rs", "src/main.rs"] {
        mark_read(&app, &user, &repository, path).await;
    }

    let body = app
        .delete(format!("/api/repositories/{}/reads", repository.id))
        .acting_as(&user)
        .json(json!({ "branch": "main", "paths": ["src/lib.rs", "src/main.rs"] }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["unmarked"], json!(2));
    assert_eq!(read_paths(&repository).await, vec!["README.md"]);
}

#[laravel::test]
async fn leaves_other_users_and_branches_alone(app: Application) {
    let _github = public_github();
    let user = User::factory().create().await.unwrap();
    let other = User::factory().create().await.unwrap();
    let repository = Repository::factory().create().await.unwrap();
    mark_read(&app, &other, &repository, "README.md").await;

    app.delete(format!("/api/repositories/{}/reads", repository.id))
        .acting_as(&user)
        .json(json!({ "branch": "main", "paths": ["README.md"] }))
        .await
        .assert_ok();
    app.delete(format!("/api/repositories/{}/reads", repository.id))
        .acting_as(&other)
        .json(json!({ "branch": "dev", "paths": ["README.md"] }))
        .await
        .assert_ok();

    assert_eq!(read_paths(&repository).await, vec!["README.md"]);
}
