#[allow(dead_code)]
mod support;

use app::models::{AgentToken, Repository, User};
use app::services::github_client::sha256_hex;
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::Value;
use support::fake_github::{FakeGitHub, user_with_github_token};

const TOKEN: &str = "capisce-preferences-token";

async fn agent_token_for(user: &User) {
    create!(AgentToken {
        user_id: user.id,
        name: "Setup agent",
        token_hash: sha256_hex(TOKEN),
    })
    .await
    .unwrap();
}

/// Calls one MCP tool and returns its JSON payload, or the JSON-RPC error message.
async fn call(app: &Application, tool: &str, arguments: Value) -> Result<Value, String> {
    let response = app
        .post("/api/mcp")
        .header("authorization", format!("Bearer {TOKEN}"))
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": tool, "arguments": arguments }
        }))
        .await
        .assert_ok()
        .json();
    if let Some(error) = response.get("error") {
        return Err(error["message"].as_str().unwrap_or_default().to_string());
    }
    let text = response["result"]["content"][0]["text"].as_str().unwrap();
    Ok(serde_json::from_str(text).unwrap())
}

#[laravel::test]
async fn an_agent_reads_and_changes_the_users_preferences(app: Application) {
    let user = User::factory().create().await.unwrap();
    agent_token_for(&user).await;

    let listed = app
        .post("/api/mcp")
        .header("authorization", format!("Bearer {TOKEN}"))
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
        .await
        .assert_ok()
        .json();
    let names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    for name in ["get_preferences", "set_preferences", "pin_repository"] {
        assert!(names.contains(&name), "{name} is listed");
    }

    let before = call(&app, "get_preferences", json!({})).await.unwrap();
    assert_eq!(before["flavor"], json!("python"));
    assert_eq!(before["home_path"], json!(null));

    let after = call(
        &app,
        "set_preferences",
        json!({ "flavor": "php", "home_path": "/acme/merging/pulls/" }),
    )
    .await
    .unwrap();
    assert_eq!(after["flavor"], json!("php"));
    assert_eq!(after["home_path"], json!("/acme/merging/pulls"));
    let stored = User::find(user.id).await.unwrap().unwrap();
    assert_eq!(stored.pseudocode_flavor.as_deref(), Some("php"));
    assert_eq!(stored.home_path.as_deref(), Some("/acme/merging/pulls"));

    // Only what is passed changes; an empty home_path goes back to the default.
    let reset = call(&app, "set_preferences", json!({ "home_path": "" })).await.unwrap();
    assert_eq!(reset["flavor"], json!("php"));
    assert_eq!(reset["home_path"], json!(null));

    assert!(
        call(&app, "set_preferences", json!({ "flavor": "cobol" }))
            .await
            .unwrap_err()
            .contains("unknown flavor")
    );
    assert!(
        call(&app, "set_preferences", json!({ "home_path": "/settings/admin/x" }))
            .await
            .unwrap_err()
            .contains("home_path")
    );
}

#[laravel::test]
async fn an_agent_pins_a_repository_the_user_can_see(app: Application) {
    let user = user_with_github_token().await;
    agent_token_for(&user).await;
    let _http = FakeGitHub::new(vec![]).install();

    let pinned = call(&app, "pin_repository", json!({ "repository": "acme/merging" }))
        .await
        .unwrap();
    assert_eq!(pinned["pinned"], json!("acme/merging"));
    assert_eq!(pinned["already_pinned"], json!(false));
    assert_eq!(pinned["pinned_repositories"], json!(["acme/merging"]));
    let repository = Repository::query().first().await.unwrap().unwrap();
    assert_eq!(repository.default_branch, "main");

    let again = call(&app, "pin_repository", json!({ "repository": "acme/merging" }))
        .await
        .unwrap();
    assert_eq!(again["already_pinned"], json!(true));
    assert_eq!(Repository::query().get().await.unwrap().len(), 1);

    let missing = call(&app, "pin_repository", json!({ "repository": "acme/nowhere" }))
        .await
        .unwrap_err();
    assert!(missing.contains("not found"), "{missing}");
    assert!(
        call(&app, "pin_repository", json!({ "repository": "acme" }))
            .await
            .unwrap_err()
            .contains("owner/name")
    );
}
