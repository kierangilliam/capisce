use app::models::User;
use laravel::model::update;
use laravel::testing::prelude::*;
use serde_json::json;

#[laravel::test]
async fn a_new_user_picks_a_flavor_before_anything_else(app: Application) -> laravel::Result<()> {
    let user = User::factory().not_onboarded().create().await?;

    app.get("/repositories?tab=starred")
        .acting_as(&user)
        .await
        .assert_redirect_to("/onboarding")
        .assert_session_has("onboarding.return_to", "/repositories?tab=starred");

    Ok(())
}

#[laravel::test]
async fn onboarding_shows_one_function_in_every_flavor(app: Application) -> laravel::Result<()> {
    let user = User::factory().not_onboarded().create().await?;

    let response = app.get("/onboarding").acting_as(&user).await;
    response.assert_ok();
    let page = response.assert_inertia();
    page.component("Onboarding")
        .has_count("samples", 3)
        .equals("samples.0.flavor", "python")
        .equals("samples.1.flavor", "typescript")
        .equals("samples.2.flavor", "php");
    let pseudocode = |index: usize| {
        page.prop(&format!("samples.{index}.pseudocode"))
            .and_then(|value| value.as_str())
            .unwrap_or_default()
            .to_string()
    };
    assert!(
        pseudocode(0).contains("if order.shipped and not user.is_staff:"),
        "{}",
        pseudocode(0)
    );
    assert!(
        pseudocode(1).contains("if (order.shipped && !user.is_staff) {"),
        "{}",
        pseudocode(1)
    );
    assert!(
        pseudocode(2).contains("if ($order->shipped && !$user->is_staff) {"),
        "{}",
        pseudocode(2)
    );
    Ok(())
}

#[laravel::test]
async fn choosing_a_flavor_saves_it_and_returns_to_the_page(app: Application) -> laravel::Result<()> {
    let user = User::factory().not_onboarded().create().await?;

    app.post("/onboarding")
        .acting_as(&user)
        .with_session(json!({ "onboarding.return_to": "/acme/demo/pull/3" }))
        .json(json!({ "flavor": "typescript" }))
        .await
        .assert_redirect_to("/acme/demo/pull/3");

    let reloaded = User::find_or_fail(user.id).await?;
    assert_eq!(reloaded.pseudocode_flavor.as_deref(), Some("typescript"));
    Ok(())
}

#[laravel::test]
async fn an_unknown_flavor_is_rejected(app: Application) -> laravel::Result<()> {
    let user = User::factory().not_onboarded().create().await?;

    app.post("/onboarding")
        .acting_as(&user)
        .json(json!({ "flavor": "cobol" }))
        .await
        .assert_status(422);

    assert_eq!(User::find_or_fail(user.id).await?.pseudocode_flavor, None);
    Ok(())
}

#[laravel::test]
async fn the_flavor_can_be_changed_later(app: Application) -> laravel::Result<()> {
    let mut user = User::factory().create().await?;
    update!(user {
        pseudocode_flavor: Some("python".to_string())
    })
    .await?;

    app.put("/api/user/pseudocode-flavor")
        .acting_as(&user)
        .json(json!({ "flavor": "php" }))
        .await
        .assert_ok()
        .assert_json_path("flavor", "php");

    assert_eq!(
        User::find_or_fail(user.id).await?.pseudocode_flavor.as_deref(),
        Some("php")
    );
    Ok(())
}

#[laravel::test]
async fn pages_share_the_users_flavor(app: Application) -> laravel::Result<()> {
    let mut user = User::factory().create().await?;
    update!(user {
        pseudocode_flavor: Some("php".to_string())
    })
    .await?;

    app.get("/repositories")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .equals("pseudocode_flavor", "php");
    Ok(())
}
