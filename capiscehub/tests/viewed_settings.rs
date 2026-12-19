use app::models::{Repository, RepositoryViewedGlob, User};
use app::services::github_client::GitHubPullFile;
use app::services::viewed_settings::{DEFAULT_VIEWED_GLOBS, ViewedSettings};
use laravel::auth::social::Token;
use laravel::http::client::{self, HttpFake};
use laravel::model::{create, update};
use laravel::testing::prelude::*;

/// A signed-in user who can push to every repository on GitHub, which changing settings requires.
async fn maintainer() -> (User, HttpFake) {
    let mut user = User::factory().create().await.unwrap();
    update!(user {
        github_token: Some(Token {
            access: "ghu_maintainer".to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await
    .unwrap();
    let github = client::fake().with(
        "api.github.com/repos/*",
        json!({ "default_branch": "main", "private": false, "html_url": "", "permissions": { "push": true } }),
    );
    (user, github)
}

fn pull_file(filename: &str, status: &str) -> GitHubPullFile {
    GitHubPullFile {
        filename: filename.to_string(),
        status: status.to_string(),
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: None,
        previous_filename: None,
    }
}

#[laravel::test]
async fn saves_globs_and_the_deleted_files_option(app: Application) {
    let (user, _github) = maintainer().await;
    let repository = Repository::factory().create().await.unwrap();

    let body = app
        .put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&user)
        .json(json!({
            "default_branch": "main",
            "viewed_globs": ["**/*.test.ts", "  Cargo.lock ", "Cargo.lock"],
            "auto_view_removed_files": true,
        }))
        .await
        .assert_ok()
        .json();

    assert_eq!(body["viewed_globs"], json!(["**/*.test.ts", "Cargo.lock"]));
    assert_eq!(body["auto_view_removed_files"], json!(true));

    let settings = ViewedSettings::load(Some(repository.id)).await.unwrap();
    assert!(settings.configured);
    assert!(settings.auto_view_removed_files);
    assert_eq!(settings.viewed_globs, vec!["**/*.test.ts", "Cargo.lock"]);
}

#[laravel::test]
async fn saves_the_style_blocks_option_and_keeps_it_when_left_out(app: Application) {
    let (user, _github) = maintainer().await;
    let repository = Repository::factory().create().await.unwrap();

    let body = app
        .put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&user)
        .json(json!({ "default_branch": "main", "viewed_globs": [], "auto_view_style_blocks": true }))
        .await
        .assert_ok()
        .json();
    assert_eq!(body["auto_view_style_blocks"], json!(true));
    assert!(
        ViewedSettings::load(Some(repository.id))
            .await
            .unwrap()
            .auto_view_style_blocks
    );

    app.put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&user)
        .json(json!({ "default_branch": "main", "viewed_globs": ["*.lock"] }))
        .await
        .assert_ok();
    assert!(
        ViewedSettings::load(Some(repository.id))
            .await
            .unwrap()
            .auto_view_style_blocks
    );
}

#[laravel::test]
async fn saving_no_globs_turns_the_defaults_off(app: Application) {
    let (user, _github) = maintainer().await;
    let repository = Repository::factory().create().await.unwrap();

    app.put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&user)
        .json(json!({ "default_branch": "main", "viewed_globs": [] }))
        .await
        .assert_ok();

    let settings = ViewedSettings::load(Some(repository.id)).await.unwrap();
    assert!(settings.configured);
    assert!(settings.viewed_globs.is_empty());
    assert!(!settings.auto_view_removed_files);
}

#[laravel::test]
async fn rejects_invalid_globs_without_saving_anything(app: Application) {
    let (user, _github) = maintainer().await;
    let repository = Repository::factory().create().await.unwrap();

    let body = app
        .put(format!("/api/repositories/{}/settings", repository.id))
        .acting_as(&user)
        .json(json!({
            "default_branch": "develop",
            "viewed_globs": ["**/*.snap", "src/[abc"],
            "auto_view_removed_files": true,
        }))
        .await
        .assert_status(422)
        .json();

    let message = body["errors"]["viewed_globs.1"][0].as_str().unwrap();
    assert!(message.contains("`src/[abc` is not a valid glob"), "{message}");

    let fresh = Repository::find(repository.id).await.unwrap().unwrap();
    assert_eq!(fresh.default_branch, "main");
    assert!(!fresh.auto_view_removed_files);
    assert!(!ViewedSettings::load(Some(repository.id)).await.unwrap().configured);
}

#[laravel::test]
async fn guests_cannot_change_settings(app: Application) {
    let repository = Repository::factory().create().await.unwrap();

    app.put(format!("/api/repositories/{}/settings", repository.id))
        .json(json!({ "default_branch": "main", "viewed_globs": ["*.snap"] }))
        .await
        .assert_status(401);
}

#[laravel::test]
async fn repositories_seeded_with_the_old_defaults_still_count_as_unconfigured(_app: Application) {
    let repository = Repository::factory().create().await.unwrap();
    for pattern in DEFAULT_VIEWED_GLOBS {
        create!(RepositoryViewedGlob {
            repository_id: repository.id,
            pattern: (*pattern).to_string(),
        })
        .await
        .unwrap();
    }

    let settings = ViewedSettings::load(Some(repository.id)).await.unwrap();
    assert!(!settings.configured);
    assert_eq!(settings.viewed_globs.len(), DEFAULT_VIEWED_GLOBS.len());
}

#[test]
fn auto_viewed_paths_include_deleted_files_only_when_enabled() {
    let files = vec![
        pull_file("src/app.ts", "modified"),
        pull_file("src/app.test.ts", "modified"),
        pull_file("src/legacy.ts", "removed"),
        pull_file("Cargo.lock", "modified"),
    ];
    let mut settings = ViewedSettings {
        viewed_globs: vec!["**/*.test.ts".to_string(), "*.lock".to_string()],
        auto_view_removed_files: false,
        auto_view_style_blocks: false,
        configured: true,
    };

    assert_eq!(
        settings.auto_viewed_paths(&files),
        vec!["src/app.test.ts", "Cargo.lock"]
    );

    settings.auto_view_removed_files = true;
    assert_eq!(
        settings.auto_viewed_paths(&files),
        vec!["src/app.test.ts", "src/legacy.ts", "Cargo.lock"]
    );
}
