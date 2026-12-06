use app::models::{AgentToken, Comment, Repository, User};
use app::services::git_repository::content_hash;
use laravel::model::{create, update};
use laravel::testing::prelude::*;

#[laravel::test]
async fn private_comments_are_scoped_to_user_and_accessible_via_mcp(app: Application) {
    let alice = User::factory().create().await.unwrap();
    let bob = User::factory().create().await.unwrap();
    let repo = create!(Repository {
        owner: "acme",
        name: "demo-app",
        default_branch: "main",
    })
    .await
    .unwrap();

    let created = app
        .post(&format!("/api/repositories/{}/comments", repo.id))
        .acting_as(&alice)
        .json(&json!({
            "pull_number": 883,
            "branch": "t3/laravel-port",
            "path": "host/src/main.rs",
            "item_key": "fn main",
            "line": 12,
            "commit_sha": "abc1234",
            "body": "refactor this helper after merge"
        }))
        .await
        .assert_ok()
        .json();

    let comment_id = created["id"].as_u64().unwrap();
    assert_eq!(created["user_id"].as_u64().unwrap(), alice.id);
    assert_eq!(created["author_kind"].as_str().unwrap(), "user");

    let bob_comments = app
        .get(&format!("/api/repositories/{}/comments?pull_number=883", repo.id))
        .acting_as(&bob)
        .await
        .assert_ok()
        .json();
    assert_eq!(bob_comments.as_array().unwrap().len(), 0);

    let mut carried = Comment::find(comment_id).await.unwrap().unwrap();
    update!(carried { carried_to_main: true }).await.unwrap();

    let on_main = app
        .get(&format!("/api/repositories/{}/comments?branch=main", repo.id))
        .acting_as(&alice)
        .await
        .assert_ok()
        .json();
    assert_eq!(on_main.as_array().unwrap().len(), 1);
    assert_eq!(on_main[0]["id"].as_u64().unwrap(), comment_id);

    let raw_token = "capisce-secret-token";
    create!(AgentToken {
        user_id: alice.id,
        name: "Local agent",
        token_hash: content_hash(raw_token),
    })
    .await
    .unwrap();

    app.post("/api/mcp")
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
        .await
        .assert_unauthorized();

    let listed = app
        .post("/api/mcp")
        .header("authorization", format!("Bearer {raw_token}"))
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "list_comments",
                "arguments": { "owner": "acme", "name": "demo-app" }
            }
        }))
        .await
        .assert_ok()
        .json();
    let text = listed["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("refactor this helper after merge"));

    app.post("/api/mcp")
        .header("authorization", format!("Bearer {raw_token}"))
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "resolve_comment",
                "arguments": {
                    "comment_id": comment_id,
                    "summary": "Extracted helper in follow-up commit."
                }
            }
        }))
        .await
        .assert_ok();

    let remaining = app
        .get(&format!("/api/repositories/{}/comments?branch=main&unresolved_only=true", repo.id))
        .acting_as(&alice)
        .await
        .assert_ok()
        .json();
    assert_eq!(remaining.as_array().unwrap().len(), 0);
}
