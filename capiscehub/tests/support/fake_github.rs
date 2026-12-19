//! A small in-memory GitHub for merge tests: pull requests with heads and bases, an optional
//! native stack, and the merge / retarget / update-branch behavior those flows depend on.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use app::models::User;
use laravel::auth::social::Token;
use laravel::http::Method;
use laravel::http::client::{self, FakeResponse, HttpFake, Request};
use laravel::model::update;
use laravel::testing::prelude::*;

pub const OWNER: &str = "acme";
pub const REPO: &str = "merging";

pub fn sha(seed: char) -> String {
    seed.to_string().repeat(40)
}

#[derive(Clone, Debug)]
pub struct FakePull {
    pub number: u64,
    pub title: String,
    pub head_ref: String,
    pub head_sha: String,
    pub base_ref: String,
    pub state: String,
    pub merged: bool,
    pub mergeable: Option<bool>,
    pub mergeable_state: String,
    /// Reads that report `mergeable: null` before GitHub "finishes" computing it.
    pub unknown_mergeable_reads: u32,
    /// `update-branch` fails with a conflict.
    pub conflicts_on_update: bool,
    /// The merge endpoint answers with this status and message instead of merging.
    pub merge_rejection: Option<(u16, String)>,
    /// The files it changes, as (path, status).
    pub files: Vec<(String, String)>,
}

impl FakePull {
    pub fn new(number: u64, head_ref: &str, base_ref: &str, head_sha: String) -> Self {
        Self {
            number,
            title: format!("Pull {number}"),
            head_ref: head_ref.to_string(),
            head_sha,
            base_ref: base_ref.to_string(),
            state: "open".to_string(),
            merged: false,
            mergeable: Some(true),
            mergeable_state: "clean".to_string(),
            unknown_mergeable_reads: 0,
            conflicts_on_update: false,
            merge_rejection: None,
            files: vec![("src/lib.rs".to_string(), "modified".to_string())],
        }
    }
}

#[derive(Default)]
pub struct State {
    pub pulls: BTreeMap<u64, FakePull>,
    /// Pull numbers of a native GitHub stack, bottom first.
    pub native_stack: Option<Vec<u64>>,
    /// The stacks API isn't available (older API / GitHub Enterprise).
    pub stacks_api_missing: bool,
    /// Listing pull requests fails (rate limit, outage).
    pub list_pulls_fails: bool,
    /// Async merges report `pending` this many times before finishing.
    pub async_pending_polls: u32,
    pub trunk: String,
    next_sha: u8,
}

#[derive(Clone)]
pub struct FakeGitHub {
    pub state: Arc<Mutex<State>>,
}

impl FakeGitHub {
    pub fn new(pulls: Vec<FakePull>) -> Self {
        let state = State {
            pulls: pulls.into_iter().map(|pull| (pull.number, pull)).collect(),
            trunk: "main".to_string(),
            ..State::default()
        };
        Self {
            state: Arc::new(Mutex::new(state)),
        }
    }

    /// main ← 1 (feat/one) ← 2 (feat/two) ← … with heads `a…`, `b…`, …
    pub fn chain(count: u64) -> Self {
        let pulls = (1..=count)
            .map(|number| {
                let base = if number == 1 { "main".to_string() } else { branch(number - 1) };
                FakePull::new(number, &branch(number), &base, sha(head_seed(number)))
            })
            .collect();
        Self::new(pulls)
    }

    pub fn with_native_stack(self, numbers: Vec<u64>) -> Self {
        self.state.lock().unwrap().native_stack = Some(numbers);
        self
    }

    pub fn edit(&self, number: u64, change: impl FnOnce(&mut FakePull)) {
        change(self.state.lock().unwrap().pulls.get_mut(&number).unwrap());
    }

    pub fn pull(&self, number: u64) -> FakePull {
        self.state.lock().unwrap().pulls[&number].clone()
    }

    pub fn install(&self) -> HttpFake {
        let state = Arc::clone(&self.state);
        client::fake().with("api.github.com/*", move |request: &Request| respond(&state, request))
    }
}

pub fn branch(number: u64) -> String {
    format!("feat/{number}")
}

pub fn head_seed(number: u64) -> char {
    (b'a' + number as u8 - 1) as char
}

pub async fn user_with_github_token() -> User {
    let mut user = User::factory().create().await.unwrap();
    update!(user {
        github_token: Some(Token {
            access: "ghu_valid".to_string(),
            refresh: None,
            expires_at: None,
            scopes: vec!["repo".to_string()],
        })
    })
    .await
    .unwrap();
    user
}

pub fn path_of(request: &Request) -> String {
    let url = request.url();
    let after_host = url.split_once("api.github.com").map(|(_, rest)| rest).unwrap_or(url);
    after_host.to_string()
}

fn pull_json(pull: &FakePull, mergeable: Option<bool>) -> serde_json::Value {
    json!({
        "number": pull.number,
        "title": pull.title,
        "body": null,
        "state": pull.state,
        "draft": false,
        "merged": pull.merged,
        "merged_at": if pull.merged { json!("2026-12-07T12:00:00Z") } else { json!(null) },
        "mergeable": mergeable,
        "mergeable_state": pull.mergeable_state,
        "html_url": format!("https://github.com/{OWNER}/{REPO}/pull/{}", pull.number),
        "updated_at": "2026-12-07T12:00:00Z",
        "additions": 1,
        "deletions": 0,
        "changed_files": pull.files.len(),
        "user": { "login": "alice" },
        "head": { "ref": pull.head_ref, "sha": pull.head_sha },
        "base": { "ref": pull.base_ref, "sha": sha('0') },
    })
}

fn error(status: u16, message: &str) -> FakeResponse {
    client::response().status(status).json(json!({ "message": message }))
}

fn respond(state: &Mutex<State>, request: &Request) -> FakeResponse {
    let mut state = state.lock().unwrap();
    let path = path_of(request);
    let prefix = format!("/repos/{OWNER}/{REPO}");
    let Some(rest) = path.strip_prefix(&prefix) else {
        return error(404, "Not Found");
    };
    let (route, query) = rest.split_once('?').unwrap_or((rest, ""));
    let segments: Vec<&str> = route.trim_start_matches('/').split('/').collect();
    let method = request.method().clone();

    match (method, segments.as_slice()) {
        (Method::GET, [""]) => client::response().json(json!({
            "default_branch": "main",
            "description": null,
            "private": false,
            "html_url": format!("https://github.com/{OWNER}/{REPO}"),
        })),
        (Method::GET, ["pulls"]) if state.list_pulls_fails => error(502, "Bad Gateway"),
        (Method::GET, ["pulls"]) => {
            let open: Vec<_> = state
                .pulls
                .values()
                .filter(|pull| pull.state == "open" && !pull.merged)
                .map(|pull| pull_json(pull, pull.mergeable))
                .collect();
            client::response().json(json!(open))
        }
        (Method::GET, ["stacks"]) => {
            let number: u64 = query.trim_start_matches("pull_request=").parse().unwrap_or(0);
            match &state.native_stack {
                Some(stack) if !state.stacks_api_missing && stack.contains(&number) => {
                    let members: Vec<_> = stack
                        .iter()
                        .map(|n| {
                            let pull = &state.pulls[n];
                            json!({
                                "number": pull.number,
                                "state": if pull.merged { "closed" } else { pull.state.as_str() },
                                "draft": false,
                                "merged_at": if pull.merged { json!("2026-12-07T12:00:00Z") } else { json!(null) },
                                "head": { "ref": pull.head_ref, "sha": pull.head_sha },
                            })
                        })
                        .collect();
                    client::response().json(json!([{
                        "id": 1,
                        "number": 1,
                        "base": { "ref": state.trunk },
                        "open": true,
                        "pull_requests": members,
                    }]))
                }
                _ => error(404, "Not Found"),
            }
        }
        (Method::GET, ["pulls", number]) => {
            let Some(pull) = state.pulls.get_mut(&number.parse().unwrap()) else {
                return error(404, "Not Found");
            };
            let mergeable = if pull.unknown_mergeable_reads > 0 {
                pull.unknown_mergeable_reads -= 1;
                None
            } else {
                pull.mergeable
            };
            client::response().json(pull_json(pull, mergeable))
        }
        (Method::GET, ["pulls", number, "files"]) => {
            let Some(pull) = state.pulls.get(&number.parse().unwrap()) else {
                return error(404, "Not Found");
            };
            let files: Vec<_> = pull
                .files
                .iter()
                .map(|(path, status)| {
                    json!({ "filename": path, "status": status, "additions": 1, "deletions": 1, "changes": 2 })
                })
                .collect();
            client::response().json(json!(files))
        }
        (Method::PATCH, ["pulls", number]) => {
            let pull = state.pulls.get_mut(&number.parse().unwrap()).unwrap();
            if let Some(next) = request.data()["state"].as_str() {
                pull.state = next.to_string();
                return client::response().json(pull_json(pull, None));
            }
            pull.base_ref = request.data()["base"].as_str().unwrap_or_default().to_string();
            pull.unknown_mergeable_reads = 1;
            client::response().json(pull_json(pull, None))
        }
        (Method::PUT, ["pulls", number, "merge"]) => {
            let number: u64 = number.parse().unwrap();
            if state.native_stack.as_ref().is_some_and(|stack| stack.contains(&number)) {
                return error(
                    405,
                    "Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead.",
                );
            }
            let pull = state.pulls.get_mut(&number).unwrap();
            if let Some((status, message)) = &pull.merge_rejection {
                return error(*status, message);
            }
            if request.data()["sha"].as_str() != Some(pull.head_sha.as_str()) {
                return error(409, "Head branch was modified. Review and try the merge again.");
            }
            pull.merged = true;
            pull.state = "closed".to_string();
            client::response().json(json!({ "sha": sha('m'), "merged": true, "message": "Pull Request successfully merged" }))
        }
        (Method::PUT, ["pulls", number, "merge-async"]) => {
            let number: u64 = number.parse().unwrap();
            if let Some((status, message)) = &state.pulls[&number].merge_rejection {
                return error(*status, message);
            }
            if request.data()["sha"].as_str() != Some(state.pulls[&number].head_sha.as_str()) {
                return client::response()
                    .status(202)
                    .json(json!({ "status": "failed", "details": { "message": "Head sha didn't match." } }));
            }
            if state.async_pending_polls > 0 {
                return client::response().status(202).json(json!({
                    "status": "pending",
                    "details": { "message": "Merging", "uuid": "merge-uuid", "merge_method": "merge", "merge_action": "default", "expected_head_sha": state.pulls[&number].head_sha },
                }));
            }
            land_native(&mut state, number);
            client::response()
                .status(202)
                .json(json!({ "status": "merged", "details": { "message": "Merged", "sha": sha('m') } }))
        }
        (Method::GET, ["pulls", number, "merge-async", _uuid]) => {
            let number: u64 = number.parse().unwrap();
            if state.async_pending_polls > 1 {
                state.async_pending_polls -= 1;
                return client::response().json(json!({ "status": "pending", "details": { "message": "Merging" } }));
            }
            state.async_pending_polls = 0;
            land_native(&mut state, number);
            client::response().json(json!({ "status": "merged", "details": { "message": "Merged", "sha": sha('m') } }))
        }
        (Method::PUT, ["pulls", number, "update-branch"]) => {
            let next = next_sha(&mut state);
            let pull = state.pulls.get_mut(&number.parse().unwrap()).unwrap();
            if pull.conflicts_on_update {
                return error(422, "merge conflict between base and head");
            }
            pull.head_sha = next;
            pull.mergeable = Some(true);
            pull.mergeable_state = "clean".to_string();
            client::response()
                .status(202)
                .json(json!({ "message": "Updating pull request branch." }))
        }
        (Method::DELETE, ["git", "refs", "heads", ..]) => client::response().status(204),
        _ => error(404, "Not Found"),
    }
}

/// GitHub lands the stack up to `number`, then rebases and retargets what's above onto the trunk.
fn land_native(state: &mut State, number: u64) {
    let stack = state.native_stack.clone().unwrap_or_else(|| vec![number]);
    let position = stack.iter().position(|n| *n == number).unwrap();
    for n in &stack[..=position] {
        let pull = state.pulls.get_mut(n).unwrap();
        pull.merged = true;
        pull.state = "closed".to_string();
    }
    for &n in &stack[position + 1..] {
        let next = next_sha(state);
        let trunk = state.trunk.clone();
        let pull = state.pulls.get_mut(&n).unwrap();
        pull.head_sha = next;
        if stack.iter().position(|m| *m == n) == Some(position + 1) {
            pull.base_ref = trunk;
        }
    }
}

fn next_sha(state: &mut State) -> String {
    state.next_sha += 1;
    format!("{:0>40}", format!("{:x}", 0xf000 + u32::from(state.next_sha)))
}

pub fn sent(fake: &HttpFake, method: Method, path_suffix: &str) -> bool {
    fake.sent()
        .iter()
        .any(|request| request.method() == method && path_of(request).ends_with(path_suffix))
}
