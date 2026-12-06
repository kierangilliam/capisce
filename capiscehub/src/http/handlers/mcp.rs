use laravel::model::{create, update};
use laravel::prelude::*;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::models::{AgentToken, Comment, Repository};
use crate::services::git_repository::content_hash;

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

pub async fn handle(request: Request) -> laravel::Result<Json<Value>> {
    let user_id = authenticate_token(&request).await?;
    let raw: Value = request.json()?;
    let rpc: JsonRpcRequest = serde_json::from_value(raw).map_err(|_| laravel::abort(400))?;
    let id = rpc.id.clone().unwrap_or(Value::Null);

    let result = match rpc.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": "2025-03-26",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "capiscehub", "version": env!("CARGO_PKG_VERSION") }
        })),
        "tools/list" => Ok(json!({ "tools": tool_definitions() })),
        "tools/call" => call_tool(user_id, &rpc.params).await,
        other => Err(format!("unknown method: {other}")),
    };

    let response = match result {
        Ok(value) => json!({ "jsonrpc": "2.0", "id": id, "result": value }),
        Err(message) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32602, "message": message }
        }),
    };

    Ok(Json(response))
}

async fn authenticate_token(request: &Request) -> laravel::Result<u64> {
    let header = request
        .header("authorization")
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or_else(|| laravel::abort(401))?;

    let hash = content_hash(header.trim());
    let Some(mut token) = AgentToken::query()
        .filter(AgentToken::token_hash.eq(hash))
        .first()
        .await?
    else {
        return Err(laravel::abort(401));
    };

    let user_id = token.user_id;
    let _ = update!(token {
        last_used_at: Some(laravel::now()),
    })
    .await;

    Ok(user_id)
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_comments",
            "description": "List the user's private review comments for a repository, including unresolved comments carried over onto main from merged PRs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "owner": { "type": "string" },
                    "name": { "type": "string" },
                    "pull_number": { "type": "integer" },
                    "path": { "type": "string" },
                    "unresolved_only": { "type": "boolean", "default": true }
                },
                "required": ["owner", "name"]
            }
        },
        {
            "name": "reply_to_comment",
            "description": "Post an agent reply to one of the user's private comments.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "comment_id": { "type": "integer" },
                    "body": { "type": "string" }
                },
                "required": ["comment_id", "body"]
            }
        },
        {
            "name": "resolve_comment",
            "description": "Mark a private comment resolved, optionally posting a short agent summary reply.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "comment_id": { "type": "integer" },
                    "summary": { "type": "string" }
                },
                "required": ["comment_id"]
            }
        }
    ])
}

async fn call_tool(user_id: u64, params: &Value) -> Result<Value, String> {
    let tool_name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing tool name".to_string())?;
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    let payload = match tool_name {
        "list_comments" => tool_list_comments(user_id, &args).await?,
        "reply_to_comment" => tool_reply_to_comment(user_id, &args).await?,
        "resolve_comment" => tool_resolve_comment(user_id, &args).await?,
        other => return Err(format!("unknown tool: {other}")),
    };

    Ok(json!({
        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() }]
    }))
}

async fn tool_list_comments(user_id: u64, args: &Value) -> Result<Value, String> {
    let owner = args.get("owner").and_then(Value::as_str).ok_or("missing owner")?;
    let name = args.get("name").and_then(Value::as_str).ok_or("missing name")?;
    let unresolved_only = args.get("unresolved_only").and_then(Value::as_bool).unwrap_or(true);

    let repository = Repository::query()
        .filter(Repository::owner.eq(owner) & Repository::name.eq(name))
        .first()
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("repository {owner}/{name} not found"))?;

    let mut builder = Comment::query()
        .filter(Comment::repository_id.eq(repository.id) & Comment::user_id.eq(user_id))
        .order_by(Comment::created_at.asc());

    if let Some(pull_number) = args.get("pull_number").and_then(Value::as_i64) {
        builder = builder.filter(Comment::pull_number.eq(pull_number));
    }
    if let Some(path) = args.get("path").and_then(Value::as_str) {
        builder = builder.filter(Comment::path.eq(path));
    }
    if unresolved_only {
        builder = builder.filter(Comment::resolved_at.is_null());
    }

    let comments = builder.get().await.map_err(|error| error.to_string())?;
    Ok(json!({ "repository": repository.full_name(), "comments": comments }))
}

async fn tool_reply_to_comment(user_id: u64, args: &Value) -> Result<Value, String> {
    let comment_id = args.get("comment_id").and_then(Value::as_u64).ok_or("missing comment_id")?;
    let body = args.get("body").and_then(Value::as_str).ok_or("missing body")?;

    let parent = Comment::query()
        .filter(Comment::id.eq(comment_id) & Comment::user_id.eq(user_id))
        .first()
        .await
        .map_err(|error| error.to_string())?
        .ok_or("comment not found")?;

    let reply = create!(Comment {
        repository_id: parent.repository_id,
        user_id,
        pull_number: parent.pull_number,
        branch: parent.branch,
        path: parent.path,
        item_key: parent.item_key,
        line: parent.line,
        commit_sha: parent.commit_sha,
        code_snippet: parent.code_snippet,
        parent_id: Some(parent.id as i64),
        author_kind: "agent",
        body: body.to_string(),
        carried_to_main: parent.carried_to_main,
    })
    .await
    .map_err(|error| error.to_string())?;

    Ok(json!({ "reply": reply }))
}

async fn tool_resolve_comment(user_id: u64, args: &Value) -> Result<Value, String> {
    let comment_id = args.get("comment_id").and_then(Value::as_u64).ok_or("missing comment_id")?;
    let summary = args.get("summary").and_then(Value::as_str);

    let mut comment = Comment::query()
        .filter(Comment::id.eq(comment_id) & Comment::user_id.eq(user_id))
        .first()
        .await
        .map_err(|error| error.to_string())?
        .ok_or("comment not found")?;

    if let Some(text) = summary
        && !text.trim().is_empty()
    {
        let _ = create!(Comment {
            repository_id: comment.repository_id,
            user_id,
            pull_number: comment.pull_number,
            branch: comment.branch.clone(),
            path: comment.path.clone(),
            item_key: comment.item_key.clone(),
            line: comment.line,
            commit_sha: comment.commit_sha.clone(),
            code_snippet: comment.code_snippet.clone(),
            parent_id: Some(comment.id as i64),
            author_kind: "agent",
            body: text.trim().to_string(),
            carried_to_main: comment.carried_to_main,
            resolved_at: Some(laravel::now()),
        })
        .await;
    }

    update!(comment {
        resolved_at: Some(laravel::now()),
    })
    .await
    .map_err(|error| error.to_string())?;

    Ok(json!({ "resolved": comment }))
}
