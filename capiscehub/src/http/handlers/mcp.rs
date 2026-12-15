use laravel::model::{create, update};
use laravel::prelude::*;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::http::handlers::{home_pages, repository_blobs};
use crate::models::{Comment, Repository, User};
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client::GitHubApiError;
use crate::services::oauth;
use crate::services::transforms::syntax::SyntaxLanguage;
use crate::services::transforms::{self, Flavor, Transform, TransformResult};

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

const PROTOCOL_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

pub async fn handle(request: Request) -> laravel::Result<Response> {
    let user_id = match request.bearer_token() {
        Some(token) => oauth::token_user(token).await?,
        None => None,
    };
    let Some(user_id) = user_id else {
        return Ok(unauthorized(&request));
    };

    let raw: Value = request.json()?;
    let rpc: JsonRpcRequest = serde_json::from_value(raw).map_err(|_| laravel::abort(400))?;
    // Notifications (no id) and responses to server requests expect no reply.
    let Some(id) = rpc.id.clone() else {
        return Ok(StatusCode::ACCEPTED.into_response());
    };

    let result = match rpc.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": negotiated_version(&rpc.params),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "capiscehub", "version": env!("CARGO_PKG_VERSION") }
        })),
        "ping" => Ok(json!({})),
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

    Ok(Json(response).into_response())
}

/// The endpoint never pushes messages over a standing stream, so it has no GET side.
pub async fn show() -> Response {
    StatusCode::METHOD_NOT_ALLOWED.with_header("allow", "POST")
}

/// Points the client at the discovery document so it can sign the user in (RFC 9728).
fn unauthorized(request: &Request) -> Response {
    let metadata = format!("{}/.well-known/oauth-protected-resource/api/mcp", request.origin());
    Json(json!({ "error": "unauthorized", "error_description": "Sign in to Capisce Hub to use its MCP tools." }))
        .with_status(StatusCode::UNAUTHORIZED)
        .with_header("www-authenticate", format!("Bearer resource_metadata=\"{metadata}\""))
}

fn negotiated_version(params: &Value) -> &'static str {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    PROTOCOL_VERSIONS
        .into_iter()
        .find(|version| Some(*version) == requested)
        .unwrap_or(PROTOCOL_VERSIONS[0])
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "get_preferences",
            "description": "Read the user's Capisce Hub preferences: `flavor` (the syntax pseudocode is written in: python, typescript or php), `home_path` (the page Capisce Hub opens at `/`; null is the default start page), and `pinned_repositories` (the repositories listed on /repositories, which Alt/Cmd+1–9 open; this list is shared by everyone on this Capisce Hub). Also returns the signed-in GitHub `login`.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "set_preferences",
            "description": "Change the user's Capisce Hub preferences. Pass only what should change. `flavor` is python, typescript or php. `home_path` is `/repositories`, `/<owner>/<name>` (code) or `/<owner>/<name>/pulls` (pull requests); an empty string goes back to the default start page. Returns the preferences after the change.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "flavor": { "type": "string", "enum": ["python", "typescript", "php"] },
                    "home_path": { "type": "string", "description": "`/repositories`, `/<owner>/<name>`, `/<owner>/<name>/pulls`, or \"\" for the default." }
                }
            }
        },
        {
            "name": "pin_repository",
            "description": "Pin a GitHub repository to /repositories so it is one keystroke away (the first nine open with Alt/Cmd+1–9). The user's GitHub account must be able to see it. Pinning one that is already pinned does nothing. Pinned repositories are shared by everyone on this Capisce Hub.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repository": { "type": "string", "description": "owner/name" }
                },
                "required": ["repository"]
            }
        },
        {
            "name": "list_comments",
            "description": "List the user's private review comments for a repository, including unresolved comments carried over onto main from merged PRs. Each comment has `path` and `line` in the file as of `commit_sha` (`file_url` links to it). Comments left on a pull request carry `pull_number`, `pull_url`, and the PR head `branch`; their `side` is `RIGHT` for a line in the PR's head commit, or `LEFT` for a line the PR deletes (then `commit_sha` is the PR base commit and `path` the file's path there). Replies have `parent_id` set to the comment they answer; `author_kind` is `user` or `agent`.",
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
        },
        {
            "name": "transform_snippet",
            "description": "Render a piece of source code as readable pseudocode (Rust, Go, TypeScript, JavaScript, TSX/JSX and Svelte become short pseudocode with boilerplate such as borrows, clones, unwraps and error plumbing stripped), written in the user's chosen flavor (Python-, TypeScript- or PHP-like) unless `flavor` is given. Use it when showing or explaining code to the user and a readable version would help more than the raw source: a single function, a few statements, an impl block, or a whole file all work. Pass `repository` (and optionally `ref`) to apply that repository's `.capisce/config.toml` transform rules and options; otherwise the built-in preset for the language is used. The result's `line_map` gives, for each pseudocode line, the 1-based line of `code` it came from (0 = none), so you can cite original lines.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": { "type": "string", "description": "Source code to render; fragments are fine." },
                    "language": { "type": "string", "description": "Language of the code: rust, go, typescript, tsx, javascript or svelte. Optional when `path` is given." },
                    "flavor": { "type": "string", "enum": ["python", "typescript", "php"], "description": "Syntax of the pseudocode. Defaults to the flavor the user picked in Capisce Hub." },
                    "path": { "type": "string", "description": "File path the code comes from; picks the language and the repository's transform rule." },
                    "repository": { "type": "string", "description": "owner/name whose `.capisce` transform configuration should apply." },
                    "ref": { "type": "string", "description": "Branch, tag, or commit for the repository configuration (defaults to the default branch)." }
                },
                "required": ["code"]
            }
        },
        {
            "name": "transform_file",
            "description": "Fetch a repository file rendered as pseudocode with the repository's transform configuration (the same rendering Capisce Hub shows). Use it to read or show a file in readable form; results for a commit are cached. Returns the pseudocode, a `line_map` from pseudocode lines to source lines, and the declared items (functions, types, impls) with their source line ranges.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repository": { "type": "string", "description": "owner/name" },
                    "ref": { "type": "string", "description": "Branch, tag, or commit (defaults to the default branch)." },
                    "path": { "type": "string", "description": "File path within the repository." },
                    "flavor": { "type": "string", "enum": ["python", "typescript", "php"], "description": "Syntax of the pseudocode. Defaults to the flavor the user picked in Capisce Hub." }
                },
                "required": ["repository", "path"]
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
        "get_preferences" => tool_get_preferences(user_id).await?,
        "set_preferences" => tool_set_preferences(user_id, &args).await?,
        "pin_repository" => tool_pin_repository(user_id, &args).await?,
        "list_comments" => tool_list_comments(user_id, &args).await?,
        "reply_to_comment" => tool_reply_to_comment(user_id, &args).await?,
        "resolve_comment" => tool_resolve_comment(user_id, &args).await?,
        "transform_snippet" => tool_transform_snippet(user_id, &args).await?,
        "transform_file" => tool_transform_file(user_id, &args).await?,
        other => return Err(format!("unknown tool: {other}")),
    };

    Ok(json!({
        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() }]
    }))
}

async fn token_user(user_id: u64) -> Result<User, String> {
    User::find(user_id)
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "the signed-in user no longer exists".to_string())
}

async fn preferences_of(user: &User) -> Result<Value, String> {
    let pinned: Vec<String> = Repository::query()
        .order_by(Repository::name.asc())
        .get()
        .await
        .map_err(|error| error.to_string())?
        .iter()
        .map(Repository::full_name)
        .collect();
    Ok(json!({
        "login": user.github_login,
        "flavor": Flavor::for_user(Some(user)),
        "flavor_chosen": user.pseudocode_flavor.is_some(),
        "home_path": user.home_path,
        "pinned_repositories": pinned,
    }))
}

async fn tool_get_preferences(user_id: u64) -> Result<Value, String> {
    preferences_of(&token_user(user_id).await?).await
}

async fn tool_set_preferences(user_id: u64, args: &Value) -> Result<Value, String> {
    let mut user = token_user(user_id).await?;
    let flavor = match args.get("flavor").and_then(Value::as_str) {
        Some(name) => Some(
            Flavor::from_name(name).ok_or_else(|| format!("unknown flavor {name:?}; use python, typescript or php"))?,
        ),
        None => None,
    };
    let home_path = match args.get("home_path") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(raw)) if raw.trim().is_empty() => Some(None),
        Some(Value::String(raw)) => Some(Some(home_pages::normalize_home_path(raw).ok_or_else(|| {
            format!("home_path {raw:?} must be /repositories, /<owner>/<name> or /<owner>/<name>/pulls")
        })?)),
        Some(_) => return Err("home_path must be a string".to_string()),
    };
    if let Some(flavor) = flavor {
        update!(user {
            pseudocode_flavor: Some(flavor.name().to_string())
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    if let Some(home_path) = home_path {
        update!(user { home_path: home_path })
            .await
            .map_err(|error| error.to_string())?;
    }
    preferences_of(&user).await
}

async fn tool_pin_repository(user_id: u64, args: &Value) -> Result<Value, String> {
    let slug = args
        .get("repository")
        .and_then(Value::as_str)
        .ok_or("missing repository")?;
    let (owner, name) = slug
        .trim()
        .split_once('/')
        .filter(|(owner, name)| !owner.is_empty() && !name.is_empty() && !name.contains('/'))
        .ok_or("repository must look like owner/name")?;
    let user = token_user(user_id).await?;
    let mut session = GitHubSession::from_user(Some(user.clone())).await;
    let found = session
        .call(|token| async move { github_cache::get_repository(token.as_deref(), Some(user_id), owner, name).await })
        .await;
    let github = match found {
        Ok(Some(repository)) => repository,
        Ok(None) | Err(GitHubApiError::Status(404)) => {
            return Err(format!(
                "{owner}/{name} was not found on GitHub, or the user's GitHub account can't see it"
            ));
        }
        Err(GitHubApiError::Status(401)) => {
            return Err("the user's GitHub session expired; ask them to sign in to Capisce Hub again".to_string());
        }
        Err(error) => return Err(format!("could not check {owner}/{name} with GitHub: {error}")),
    };
    let existing = Repository::query()
        .filter(Repository::owner.eq(owner) & Repository::name.eq(name))
        .first()
        .await
        .map_err(|error| error.to_string())?;
    let pinned_now = existing.is_none();
    if pinned_now {
        create!(Repository {
            owner: owner.to_string(),
            name: name.to_string(),
            default_branch: github.default_branch,
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    let mut payload = preferences_of(&user).await?;
    payload["pinned"] = json!(format!("{owner}/{name}"));
    payload["already_pinned"] = json!(!pinned_now);
    Ok(payload)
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

    let comments: Vec<Value> = builder
        .get()
        .await
        .map_err(|error| error.to_string())?
        .iter()
        .map(|comment| with_github_links(&repository, comment))
        .collect();
    Ok(json!({ "repository": repository.full_name(), "comments": comments }))
}

/// Adds `file_url` (the commented line at `commit_sha`) and, for PR comments, `pull_url`.
fn with_github_links(repository: &Repository, comment: &Comment) -> Value {
    let mut value = serde_json::to_value(comment).unwrap_or_else(|_| json!({}));
    if let Value::Object(fields) = &mut value {
        let base = format!("https://github.com/{}", repository.full_name());
        fields.insert(
            "file_url".to_string(),
            json!(format!("{base}/blob/{}/{}#L{}", comment.commit_sha, comment.path, comment.line)),
        );
        if let Some(number) = comment.pull_number {
            fields.insert("pull_url".to_string(), json!(format!("{base}/pull/{number}")));
        }
    }
    value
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
        side: parent.side,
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
            side: comment.side.clone(),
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

struct VisibleRepository {
    session: GitHubSession,
    scope: CacheScope,
    owner: String,
    name: String,
    git_ref: String,
}

/// Opens `owner/name` with the token owner's GitHub access, the same check the blob endpoint makes.
async fn visible_repository(user_id: u64, slug: &str, git_ref: Option<&str>) -> Result<VisibleRepository, String> {
    let (owner, name) = slug
        .split_once('/')
        .filter(|(owner, name)| !owner.is_empty() && !name.is_empty())
        .ok_or("repository must look like owner/name")?;
    let user = User::find(user_id).await.map_err(|error| error.to_string())?;
    let mut session = GitHubSession::from_user(user).await;
    let not_visible = || format!("repository {slug} not found or not accessible");
    let scope = repository_blobs::resolve_scope(&mut session, owner, name)
        .await
        .map_err(|_| not_visible())?;
    let git_ref = match git_ref.filter(|value| !value.is_empty()) {
        Some(git_ref) => git_ref.to_string(),
        None => github_cache::get_repository(session.token(), session.user_id(), owner, name)
            .await
            .ok()
            .flatten()
            .map_or_else(|| "main".to_string(), |repo| repo.default_branch),
    };
    Ok(VisibleRepository {
        session,
        scope,
        owner: owner.to_string(),
        name: name.to_string(),
        git_ref,
    })
}

fn rendered_payload(result: &TransformResult) -> Value {
    match (&result.rendered, &result.text) {
        (Some(rendered), _) => json!({
            "pseudocode": rendered.text(),
            "line_map": rendered.lines.iter().map(|line| line.source_line).collect::<Vec<_>>(),
            "items": rendered.items.iter().map(|item| json!({
                "kind": item.kind,
                "name": item.name,
                "start_line": item.start_line,
                "end_line": item.end_line,
            })).collect::<Vec<_>>(),
        }),
        (None, Some(text)) => json!({ "pseudocode": text, "line_map": null }),
        (None, None) => json!({ "pseudocode": null, "line_map": null }),
    }
}

/// The `flavor` argument, or the flavor the user picked in Capisce Hub.
async fn requested_flavor(user_id: u64, args: &Value) -> Result<Flavor, String> {
    if let Some(name) = args.get("flavor").and_then(Value::as_str) {
        return Flavor::from_name(name).ok_or_else(|| format!("unknown flavor {name:?}; use python, typescript or php"));
    }
    let user = User::find(user_id).await.map_err(|error| error.to_string())?;
    Ok(Flavor::for_user(user.as_ref()))
}

async fn tool_transform_snippet(user_id: u64, args: &Value) -> Result<Value, String> {
    let code = args.get("code").and_then(Value::as_str).ok_or("missing code")?;
    let path = match (
        args.get("path").and_then(Value::as_str),
        args.get("language").and_then(Value::as_str),
    ) {
        (Some(path), _) if !path.is_empty() => path.to_string(),
        (_, Some(language)) if language.trim().eq_ignore_ascii_case("svelte") => "snippet.svelte".to_string(),
        (_, Some(language)) => {
            let language = SyntaxLanguage::from_name(language).ok_or_else(|| {
                let mut supported: Vec<&str> = SyntaxLanguage::ALL.iter().map(|language| language.name()).collect();
                supported.push("svelte");
                format!("unsupported language {language:?}; supported: {}", supported.join(", "))
            })?;
            format!("snippet.{}", language.extensions()[0])
        }
        _ => return Err("pass `language` or `path`".to_string()),
    };

    let transform = match args.get("repository").and_then(Value::as_str) {
        Some(slug) => {
            let mut repo = visible_repository(user_id, slug, args.get("ref").and_then(Value::as_str)).await?;
            let mut scope = repo.scope;
            let (owner, name, git_ref, path) = (&repo.owner, &repo.name, &repo.git_ref, &path);
            repo.session
                .call_scoped(&mut scope, |scope, token| async move {
                    Ok::<_, GitHubApiError>(
                        github_cache::load_transform(scope, token.as_deref(), owner, name, git_ref, path).await,
                    )
                })
                .await
                .map_err(|error| error.to_string())?
        }
        None => Transform::default_for_path(&path),
    };
    if transform == Transform::None {
        return Err(format!("no transform applies to {path}"));
    }

    let flavor = requested_flavor(user_id, args).await?;
    let result = transforms::render_snippet(code, &path, &transform.with_flavor(flavor)).await;
    if let Some(error) = result.error {
        return Err(format!("transform failed: {error}"));
    }
    let mut payload = rendered_payload(&result);
    payload["path"] = json!(path);
    Ok(payload)
}

async fn tool_transform_file(user_id: u64, args: &Value) -> Result<Value, String> {
    let slug = args
        .get("repository")
        .and_then(Value::as_str)
        .ok_or("missing repository")?;
    let path = args
        .get("path")
        .and_then(Value::as_str)
        .filter(|path| !path.is_empty())
        .ok_or("missing path")?;
    let flavor = requested_flavor(user_id, args).await?;
    let mut repo = visible_repository(user_id, slug, args.get("ref").and_then(Value::as_str)).await?;
    let blob = repository_blobs::read_visible_blob(&mut repo.session, &repo.owner, &repo.name, &repo.git_ref, path, flavor)
        .await
        .map_err(|_| format!("{path} not found at {} in {slug}", repo.git_ref))?;

    let result = TransformResult {
        rendered: blob.rendered,
        text: blob.transformed,
        error: blob.transform_error.clone(),
    };
    let mut payload = rendered_payload(&result);
    payload["repository"] = json!(slug);
    payload["ref"] = json!(repo.git_ref);
    payload["path"] = json!(path);
    payload["transform_error"] = json!(blob.transform_error);
    Ok(payload)
}
