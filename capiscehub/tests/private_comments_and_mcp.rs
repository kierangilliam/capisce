use app::models::{AgentToken, Comment, Repository, User};
use app::services::github_client::sha256_hex;
use laravel::model::{create, update};
use laravel::http::client::{self, HttpFake};
use laravel::testing::prelude::*;

/// The repositories are public on GitHub, so everyone may review them.
fn public_github() -> HttpFake {
    client::fake().with(
        "api.github.com/repos/*",
        json!({ "default_branch": "main", "private": false, "html_url": "" }),
    )
}

#[laravel::test]
async fn private_comments_are_scoped_to_user_and_accessible_via_mcp(app: Application) {
    let _github = public_github();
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
        token_hash: sha256_hex(raw_token),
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

#[laravel::test]
async fn pull_request_comments_keep_their_diff_side_and_reach_the_agent_with_pr_context(app: Application) {
    let _github = public_github();
    let alice = User::factory().create().await.unwrap();
    let repo = create!(Repository {
        owner: "acme",
        name: "demo-app",
        default_branch: "main",
    })
    .await
    .unwrap();

    let deleted_line = app
        .post(format!("/api/repositories/{}/comments", repo.id))
        .acting_as(&alice)
        .json(json!({
            "pull_number": 42,
            "branch": "feature/login",
            "path": "src/old_auth.rs",
            "line": 9,
            "side": "LEFT",
            "commit_sha": "base123",
            "code_snippet": "fn legacy_login() {",
            "body": "make sure nothing still calls this"
        }))
        .await
        .assert_ok()
        .json();
    assert_eq!(deleted_line["side"].as_str().unwrap(), "LEFT");

    let added_line = app
        .post(format!("/api/repositories/{}/comments", repo.id))
        .acting_as(&alice)
        .json(json!({
            "pull_number": 42,
            "branch": "feature/login",
            "path": "src/auth.rs",
            "line": 3,
            "commit_sha": "head456",
            "body": "rename to sign_in"
        }))
        .await
        .assert_ok()
        .json();
    assert_eq!(added_line["side"].as_str().unwrap(), "RIGHT");

    app.post(format!("/api/repositories/{}/comments", repo.id))
        .acting_as(&alice)
        .json(json!({
            "branch": "feature/login",
            "path": "src/auth.rs",
            "line": 3,
            "side": "MIDDLE",
            "commit_sha": "head456",
            "body": "invalid side"
        }))
        .await
        .assert_unprocessable();

    let on_pull = app
        .get(format!("/api/repositories/{}/comments?pull_number=42", repo.id))
        .acting_as(&alice)
        .await
        .assert_ok()
        .json();
    assert_eq!(on_pull.as_array().unwrap().len(), 2);

    // The branch view shows head code, so it leaves out comments on lines the PR deletes.
    let on_branch = app
        .get(format!("/api/repositories/{}/comments?branch=feature/login", repo.id))
        .acting_as(&alice)
        .await
        .assert_ok()
        .json();
    assert_eq!(on_branch.as_array().unwrap().len(), 1);
    assert_eq!(on_branch[0]["id"], added_line["id"]);

    let raw_token = "capisce-pr-token";
    create!(AgentToken {
        user_id: alice.id,
        name: "Local agent",
        token_hash: sha256_hex(raw_token),
    })
    .await
    .unwrap();

    let call = |id: u64, name: &str, arguments: serde_json::Value| {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        })
    };

    let listed = app
        .post("/api/mcp")
        .header("authorization", format!("Bearer {raw_token}"))
        .json(call(1, "list_comments", json!({ "owner": "acme", "name": "demo-app", "pull_number": 42 })))
        .await
        .assert_ok()
        .json();
    let text = listed["result"]["content"][0]["text"].as_str().unwrap();
    let payload: serde_json::Value = serde_json::from_str(text).unwrap();
    let left = payload["comments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|comment| comment["id"] == deleted_line["id"])
        .unwrap();
    assert_eq!(left["side"].as_str().unwrap(), "LEFT");
    assert_eq!(left["pull_number"].as_i64().unwrap(), 42);
    assert_eq!(left["branch"].as_str().unwrap(), "feature/login");
    assert_eq!(left["code_snippet"].as_str().unwrap(), "fn legacy_login() {");
    assert_eq!(
        left["file_url"].as_str().unwrap(),
        "https://github.com/acme/demo-app/blob/base123/src/old_auth.rs#L9"
    );
    assert_eq!(left["pull_url"].as_str().unwrap(), "https://github.com/acme/demo-app/pull/42");

    app.post("/api/mcp")
        .header("authorization", format!("Bearer {raw_token}"))
        .json(call(
            2,
            "reply_to_comment",
            json!({ "comment_id": deleted_line["id"], "body": "No callers left." }),
        ))
        .await
        .assert_ok();

    let reply = Comment::query()
        .filter(Comment::parent_id.eq(deleted_line["id"].as_i64().unwrap()))
        .first()
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reply.side, "LEFT");
    assert_eq!(reply.author_kind, "agent");
}
