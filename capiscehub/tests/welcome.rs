use app::http::handlers::home_pages::normalize_home_path;
use app::models::User;
use laravel::model::update;
use laravel::testing::prelude::*;
use serde_json::json;

#[laravel::test]
async fn the_welcome_page_renders(app: Application) {
    app.get("/").await.assert_ok();
}

#[laravel::test]
async fn the_welcome_page_renders_its_samples_with_the_real_transforms(app: Application) {
    let response = app.get("/").await;
    let page = response.assert_inertia();
    page.component("Welcome")
        .equals("samples.0.language", "Rust")
        .equals("samples.0.flavors.0.flavor", "python")
        .equals("samples.1.flavors.2.flavor", "php")
        .equals("samples.1.flavors.2.lines.0.source_line", 1)
        .equals(
            "custom.before.1.text",
            "    tracing.info(order_id=order.id, \"charging order\")",
        )
        .equals("custom.after.1.text", "    log \"charging order\"");
}

#[laravel::test]
async fn a_signed_in_user_without_a_home_page_sees_the_default_home(app: Application) -> laravel::Result<()> {
    let user = User::factory().create().await?;

    app.get("/").acting_as(&user).await.assert_ok();
    Ok(())
}

#[laravel::test]
async fn the_home_page_opens_the_users_chosen_page(app: Application) -> laravel::Result<()> {
    let mut user = User::factory().create().await?;
    update!(user {
        home_path: Some("/acme/api/pulls".to_string())
    })
    .await?;

    app.get("/")
        .acting_as(&user)
        .await
        .assert_redirect_to("/acme/api/pulls");
    Ok(())
}

#[laravel::test]
async fn choosing_a_home_page_saves_it(app: Application) -> laravel::Result<()> {
    let user = User::factory().create().await?;

    app.put("/api/user/home-page")
        .acting_as(&user)
        .json(json!({ "path": "/acme/api/pulls/" }))
        .await
        .assert_ok()
        .assert_json_path("path", "/acme/api/pulls");

    assert_eq!(
        User::find_or_fail(user.id).await?.home_path.as_deref(),
        Some("/acme/api/pulls")
    );
    Ok(())
}

#[laravel::test]
async fn clearing_the_home_page_restores_the_default(app: Application) -> laravel::Result<()> {
    let mut user = User::factory().create().await?;
    update!(user {
        home_path: Some("/repositories".to_string())
    })
    .await?;

    app.put("/api/user/home-page")
        .acting_as(&user)
        .json(json!({ "path": null }))
        .await
        .assert_ok();

    let reloaded = User::find_or_fail(user.id).await?;
    assert_eq!(reloaded.home_path, None);
    app.get("/").acting_as(&reloaded).await.assert_ok();
    Ok(())
}

#[laravel::test]
async fn a_home_page_outside_the_app_is_rejected(app: Application) -> laravel::Result<()> {
    let user = User::factory().create().await?;

    for path in [
        "https://evil.test",
        "//evil.test",
        "/acme/api/settings/x",
        "/../x/pulls",
    ] {
        app.put("/api/user/home-page")
            .acting_as(&user)
            .json(json!({ "path": path }))
            .await
            .assert_status(422);
    }

    assert_eq!(User::find_or_fail(user.id).await?.home_path, None);
    Ok(())
}

#[laravel::test]
async fn choosing_a_home_page_requires_sign_in(app: Application) {
    let response = app
        .put("/api/user/home-page")
        .json(json!({ "path": "/repositories" }))
        .await;
    assert!(response.status().is_client_error(), "{}", response.status());
}

#[test]
fn home_paths_are_limited_to_repository_pages() {
    assert_eq!(normalize_home_path("/repositories").as_deref(), Some("/repositories"));
    assert_eq!(normalize_home_path("/acme/api").as_deref(), Some("/acme/api"));
    assert_eq!(
        normalize_home_path(" /acme/api.rs/pulls/ ").as_deref(),
        Some("/acme/api.rs/pulls")
    );
    assert_eq!(normalize_home_path("acme/api"), None);
    assert_eq!(normalize_home_path("/"), None);
    assert_eq!(normalize_home_path("//evil.test/x"), None);
    assert_eq!(normalize_home_path("/acme/api/pull/3"), None);
    assert_eq!(normalize_home_path("/acme/a b/pulls"), None);
    assert_eq!(normalize_home_path("/acme/../pulls"), None);
}
