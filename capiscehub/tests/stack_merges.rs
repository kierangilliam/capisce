mod support;

use app::jobs::MergePullStack;
use app::models::{StackMerge, StackMergeStatus, StackMergeStep, StackMergeStepStatus, User};
use laravel::db::Json;
use laravel::http::Method;
use laravel::http::client::Request;
use laravel::model::create;
use laravel::time::ToSpan;
use laravel::testing::prelude::*;
use support::fake_github::{FakeGitHub, branch, head_seed, path_of, sent, sha, user_with_github_token};

fn expected(numbers: impl IntoIterator<Item = u64>) -> serde_json::Value {
    json!(
        numbers
            .into_iter()
            .map(|number| json!({ "number": number, "head_sha": sha(head_seed(number)) }))
            .collect::<Vec<_>>()
    )
}

async fn start(app: &Application, user: &User, target: u64, method: &str, delete_branches: bool) -> serde_json::Value {
    app.post(format!("/api/github/acme/merging/pull/{target}/stack-merge"))
        .acting_as(user)
        .json(json!({ "merge_method": method, "delete_branches": delete_branches, "pulls": expected(1..=target) }))
        .await
        .assert_ok()
        .json()
}

async fn latest_run() -> StackMerge {
    StackMerge::query().order_by(StackMerge::id.desc()).first().await.unwrap().unwrap()
}

fn step_statuses(run: &StackMerge) -> Vec<StackMergeStepStatus> {
    run.steps.iter().map(|step| step.status).collect()
}

async fn queued_run(user: &User, target: u64) -> StackMerge {
    let steps: Vec<StackMergeStep> = (1..=target)
        .map(|number| StackMergeStep {
            number,
            title: format!("Pull {number}"),
            head_ref: branch(number),
            head_sha: sha(head_seed(number)),
            status: StackMergeStepStatus::Pending,
            message: None,
        })
        .collect();
    let steps = Json(steps);
    create!(StackMerge {
        user_id: user.id,
        owner: "acme",
        name: "merging",
        pull_number: target as i64,
        base_branch: "main",
        merge_method: "merge",
        delete_branches: false,
        status: StackMergeStatus::Queued,
        steps,
    })
    .await
    .unwrap()
}

#[laravel::test]
async fn merges_the_stack_bottom_first_retargeting_each_pull_onto_the_base(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(4);
    let http = github.install();

    let body = start(&app, &user, 3, "squash", false).await;
    assert_eq!(body["steps"].as_array().unwrap().len(), 3);

    let run = latest_run().await;
    assert_eq!(run.status, StackMergeStatus::Merged, "{:?}", run.message);
    assert_eq!(run.mode, "sequential");
    assert_eq!(step_statuses(&run), vec![StackMergeStepStatus::Merged; 3]);
    assert!((1..=3).all(|number| github.pull(number).merged));
    assert!(!github.pull(4).merged);

    let merges: Vec<u64> = http
        .sent()
        .iter()
        .filter(|request| request.method() == Method::PUT && path_of(request).ends_with("/merge"))
        .map(|request| path_of(request).split('/').nth(5).unwrap().parse().unwrap())
        .collect();
    assert_eq!(merges, vec![1, 2, 3]);
    for number in [2, 3] {
        http.assert_sent(|request: &Request| {
            request.method() == Method::PATCH
                && path_of(request).ends_with(&format!("/pulls/{number}"))
                && request.data()["base"] == "main"
        });
    }
    http.assert_sent(|request: &Request| {
        path_of(request).ends_with("/pulls/2/merge")
            && request.data()["sha"] == sha('b')
            && request.data()["merge_method"] == "squash"
    });
    assert!(!sent(&http, Method::DELETE, "/git/refs/heads/feat/1"));

    let shown = app
        .get(format!("/api/stack-merges/{}", run.id))
        .acting_as(&user)
        .await
        .assert_ok()
        .json();
    assert_eq!(shown["status"], json!("merged"));
}

#[laravel::test]
async fn deletes_merged_branches_after_retargeting_the_pull_above(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3);
    let http = github.install();

    start(&app, &user, 2, "merge", true).await;

    assert_eq!(latest_run().await.status, StackMergeStatus::Merged);
    assert!(sent(&http, Method::DELETE, "/git/refs/heads/feat/1"));
    assert!(sent(&http, Method::DELETE, "/git/refs/heads/feat/2"));
    assert_eq!(github.pull(3).base_ref, "main");
}

#[laravel::test]
async fn brings_a_squashed_stacks_next_branch_up_to_date_before_merging(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(2);
    github.edit(2, |pull| {
        pull.mergeable_state = "behind".to_string();
    });
    let http = github.install();

    start(&app, &user, 2, "squash", false).await;

    let run = latest_run().await;
    assert_eq!(run.status, StackMergeStatus::Merged, "{:?}", run.message);
    assert!(sent(&http, Method::PUT, "/pulls/2/update-branch"));
    http.assert_sent(|request: &Request| {
        path_of(request).ends_with("/pulls/2/merge") && request.data()["sha"] != sha('b')
    });
}

#[laravel::test]
async fn stops_at_the_first_conflict_and_reports_which_pull_blocked(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3);
    github.edit(2, |pull| {
        pull.mergeable = Some(false);
        pull.mergeable_state = "dirty".to_string();
        pull.conflicts_on_update = true;
    });
    let http = github.install();

    start(&app, &user, 3, "squash", false).await;

    let run = latest_run().await;
    assert_eq!(run.status, StackMergeStatus::Failed);
    let message = run.message.clone().unwrap();
    assert!(message.contains("#2"), "{message}");
    assert!(message.contains("conflict"), "{message}");
    assert_eq!(
        step_statuses(&run),
        vec![StackMergeStepStatus::Merged, StackMergeStepStatus::Failed, StackMergeStepStatus::Pending]
    );
    assert!(!sent(&http, Method::PUT, "/pulls/2/merge"));
    assert!(!sent(&http, Method::PUT, "/pulls/3/merge"));
}

#[laravel::test]
async fn stops_on_a_permission_error(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(2);
    github.edit(1, |pull| pull.merge_rejection = Some((403, "Resource not accessible by integration".to_string())));
    let _http = github.install();

    start(&app, &user, 2, "merge", false).await;

    let run = latest_run().await;
    assert_eq!(run.status, StackMergeStatus::Failed);
    assert!(run.message.clone().unwrap().contains("permission"));
    assert_eq!(step_statuses(&run), vec![StackMergeStepStatus::Failed, StackMergeStepStatus::Pending]);
    assert!(!github.pull(1).merged);
}

#[laravel::test]
async fn refuses_to_start_when_the_stack_changed_since_the_page_loaded(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3);
    github.edit(2, |pull| pull.head_sha = sha('9'));
    let http = github.install();

    let body = app
        .post("/api/github/acme/merging/pull/3/stack-merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "delete_branches": false, "pulls": expected(1..=3) }))
        .await
        .assert_status(409)
        .json();

    assert!(body["message"].as_str().unwrap().contains("stack changed"));
    assert_eq!(StackMerge::query().count().await.unwrap(), 0);
    assert!(!sent(&http, Method::PUT, "/pulls/1/merge"));
}

#[laravel::test]
async fn stops_before_merging_anything_when_a_head_moved_after_queueing(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(2);
    github.edit(2, |pull| pull.head_sha = sha('9'));
    let http = github.install();
    let run = queued_run(&user, 2).await;

    app.job(MergePullStack { stack_merge_id: run.id }).await.assert_succeeded();

    let run = StackMerge::find(run.id).await.unwrap().unwrap();
    assert_eq!(run.status, StackMergeStatus::Failed);
    assert!(run.message.unwrap().contains("#2 changed on GitHub"));
    assert!(!sent(&http, Method::PUT, "/pulls/1/merge"));
}

#[laravel::test]
async fn merges_a_native_stack_with_one_async_merge_of_the_top_pull(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(4).with_native_stack(vec![1, 2, 3, 4]);
    let http = github.install();

    start(&app, &user, 3, "squash", false).await;

    let run = latest_run().await;
    assert_eq!(run.status, StackMergeStatus::Merged, "{:?}", run.message);
    assert_eq!(run.mode, "native");
    assert_eq!(step_statuses(&run), vec![StackMergeStepStatus::Merged; 3]);
    assert!(sent(&http, Method::PUT, "/pulls/3/merge-async"));
    assert!(!sent(&http, Method::PUT, "/pulls/1/merge-async"));
    assert!(!sent(&http, Method::PATCH, "/pulls/2"));
    assert!((1..=3).all(|number| github.pull(number).merged));
    assert_eq!(github.pull(4).base_ref, "main");
}

#[laravel::test]
async fn only_the_owner_can_follow_a_stack_merge(app: Application) {
    let owner = user_with_github_token().await;
    let github = FakeGitHub::chain(2);
    let _http = github.install();
    start(&app, &owner, 2, "merge", false).await;
    let run = latest_run().await;

    let stranger = User::factory().create().await.unwrap();
    app.get(format!("/api/stack-merges/{}", run.id))
        .acting_as(&stranger)
        .await
        .assert_status(404);
}

#[laravel::test]
async fn refuses_a_second_stack_merge_while_one_is_running_and_returns_it(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3);
    let http = github.install();
    let running = queued_run(&user, 2).await;

    let body = app
        .post("/api/github/acme/merging/pull/3/stack-merge")
        .acting_as(&user)
        .json(json!({ "merge_method": "merge", "delete_branches": false, "pulls": expected(1..=3) }))
        .await
        .assert_status(409)
        .json();

    assert!(body["message"].as_str().unwrap().contains("up to #2 is still running"));
    assert_eq!(body["stack_merge"]["id"], json!(running.id));
    assert_eq!(StackMerge::query().count().await.unwrap(), 1);
    assert!(!sent(&http, Method::PUT, "/pulls/1/merge"));
}

#[laravel::test]
async fn a_queued_run_no_worker_picked_up_stops_blocking_new_stack_merges(app: Application) {
    let user = user_with_github_token().await;
    let github = FakeGitHub::chain(3);
    let _http = github.install();
    let stuck = queued_run(&user, 2).await;
    app.travel(6.minutes());

    start(&app, &user, 3, "merge", false).await;

    let stuck = StackMerge::find(stuck.id).await.unwrap().unwrap();
    assert_eq!(stuck.status, StackMergeStatus::Failed);
    assert!(stuck.message.unwrap().contains("never started"));
    let run = latest_run().await;
    assert_eq!(run.status, StackMergeStatus::Merged, "{:?}", run.message);
}

#[laravel::test]
async fn following_an_abandoned_run_reports_it_failed(app: Application) {
    let user = user_with_github_token().await;
    let stuck = queued_run(&user, 2).await;
    app.travel(6.minutes());

    let body = app
        .get(format!("/api/stack-merges/{}", stuck.id))
        .acting_as(&user)
        .await
        .assert_ok()
        .json();

    assert_eq!(body["status"], json!("failed"));
    assert!(body["message"].as_str().unwrap().contains("never started"));
}
