use std::time::{Duration, Instant};

use laravel::db::Json;
use laravel::model::update;
use laravel::queue::{Queueable, job};
use laravel::task;

use crate::models::{StackMerge, StackMergeStatus, StackMergeStep, StackMergeStepStatus, User};
use crate::services::github_auth::GitHubSession;
use crate::services::github_cache;
use crate::services::github_client::{self, GitHubApiError, GitHubPullDetail, WriteOutcome};
use crate::services::pull_merging::{self, MergeResult, PullMergeRequest};

/// How long GitHub may take to finish a native stack merge before we stop waiting.
const NATIVE_MERGE_WAIT: Duration = Duration::from_secs(10 * 60);
/// How long one pull request's merge (or its mergeability check) may take in a sequential merge.
const STEP_WAIT: Duration = Duration::from_secs(3 * 60);

/// Runs a "Merge stack up to here": lands every pull request in the run, bottom first, into the
/// stack's base branch and records progress on the `StackMerge` row so the page can follow along.
#[derive(Queueable)]
pub struct MergePullStack {
    pub stack_merge_id: u64,
}

#[job(name = "stack_merges.merge", timeout = 30.minutes())]
impl MergePullStack {
    async fn handle(self) -> laravel::Result<()> {
        let Some(run) = StackMerge::find(self.stack_merge_id).await? else {
            return Ok(());
        };
        if run.status.finished() {
            return Ok(());
        }
        let Some(user) = User::find(run.user_id).await? else {
            return Ok(());
        };
        let session = GitHubSession::from_user(Some(user)).await;
        let token = session
            .token()
            .filter(|_| session.using_user_token())
            .map(str::to_string);

        let mut merger = StackMerger {
            run,
            token: token.unwrap_or_default(),
        };
        if merger.token.is_empty() {
            return merger.fail(None, "Connect GitHub to merge pull requests.").await;
        }
        merger.run().await
    }

    async fn failed(self, error: &laravel::Error) -> laravel::Result<()> {
        if let Some(mut run) = StackMerge::find(self.stack_merge_id).await?
            && !run.status.finished()
        {
            let message = format!("The stack merge stopped unexpectedly: {error}");
            update!(run {
                status: StackMergeStatus::Failed,
                message: Some(message)
            })
            .await?;
        }
        Ok(())
    }
}

/// Why a step stopped the run, as shown to the user.
struct Stop {
    number: u64,
    message: String,
}

impl Stop {
    fn new(number: u64, message: impl Into<String>) -> Self {
        Self {
            number,
            message: message.into(),
        }
    }
}

struct StackMerger {
    run: StackMerge,
    token: String,
}

impl StackMerger {
    async fn run(&mut self) -> laravel::Result<()> {
        self.set_status(StackMergeStatus::Running, None).await?;

        let fresh = match self.verify_heads().await? {
            Ok(fresh) => fresh,
            Err(stop) => return self.fail(Some(stop.number), &stop.message).await,
        };
        if fresh.iter().all(|pull| pull.merged) {
            return self.set_status(StackMergeStatus::Merged, None).await;
        }

        let target = self.run.pull_number as u64;
        let native = github_client::get_pull_stack(&self.token, &self.run.owner, &self.run.name, target)
            .await
            .ok()
            .flatten()
            .filter(|stack| {
                fresh
                    .iter()
                    .filter(|pull| !pull.merged)
                    .all(|pull| stack.pulls.iter().any(|member| member.number == pull.number))
            });

        let mode = if native.is_some() { "native" } else { "sequential" };
        let run = &mut self.run;
        update!(run { mode }).await?;
        let outcome = if native.is_some() {
            self.merge_native().await?
        } else {
            self.merge_sequentially().await?
        };

        match outcome {
            Ok(status) => {
                if self.run.delete_branches && status == StackMergeStatus::Merged {
                    self.delete_merged_branches().await;
                }
                self.set_status(status, None).await
            }
            Err(stop) => self.fail(Some(stop.number), &stop.message).await,
        }
    }

    /// Reloads every pull request in the run and refuses to merge anything the user hasn't seen.
    async fn verify_heads(&mut self) -> laravel::Result<Result<Vec<GitHubPullDetail>, Stop>> {
        let mut fresh = Vec::new();
        for index in 0..self.run.steps.len() {
            let step = self.run.steps[index].clone();
            let pull = match self.fetch(step.number).await {
                Ok(pull) => pull,
                Err(stop) => return Ok(Err(stop)),
            };
            if pull.merged {
                self.set_step(index, StackMergeStepStatus::Merged, None).await?;
            } else if pull.state != "open" {
                return Ok(Err(Stop::new(
                    step.number,
                    format!("#{} was closed without merging.", step.number),
                )));
            } else if pull.head_sha != step.head_sha {
                return Ok(Err(Stop::new(step.number, stale_head_message(step.number))));
            }
            fresh.push(pull);
        }
        Ok(Ok(fresh))
    }

    /// GitHub's native stacks merge atomically: merging the top pull request lands everything beneath it.
    async fn merge_native(&mut self) -> laravel::Result<Result<StackMergeStatus, Stop>> {
        let pending: Vec<usize> = self.unmerged_steps();
        for &index in &pending {
            self.set_step(index, StackMergeStepStatus::Merging, None).await?;
        }
        let target = self.run.steps.last().cloned().expect("a stack merge has steps");

        let request = PullMergeRequest {
            token: &self.token,
            owner: &self.run.owner,
            name: &self.run.name,
            number: target.number,
            merge_method: &self.run.merge_method,
            head_sha: &target.head_sha,
        };
        let result = pull_merging::merge(&request, true, NATIVE_MERGE_WAIT).await;
        self.forget_cached(&pending).await;

        let (step_status, run_status) = match result {
            Ok(MergeResult::Merged { .. }) => (StackMergeStepStatus::Merged, Ok(StackMergeStatus::Merged)),
            Ok(MergeResult::Enqueued) => (StackMergeStepStatus::Enqueued, Ok(StackMergeStatus::Enqueued)),
            Ok(MergeResult::Pending) => (
                StackMergeStepStatus::Pending,
                Err(Stop::new(
                    target.number,
                    "GitHub is still merging the stack. Check the pull requests on GitHub.",
                )),
            ),
            Ok(MergeResult::Rejected { status, message }) => (
                StackMergeStepStatus::Pending,
                Err(Stop::new(
                    target.number,
                    pull_merging::describe_rejection(status, &message, false),
                )),
            ),
            Err(err) => (
                StackMergeStepStatus::Pending,
                Err(Stop::new(target.number, api_error_message(&err))),
            ),
        };
        for &index in &pending {
            self.set_step(index, step_status, None).await?;
        }
        Ok(run_status)
    }

    /// Merges one pull request at a time: retarget onto the stack's base, bring the branch up to
    /// date when GitHub requires it, wait for mergeability, then merge pinned to the reviewed head.
    async fn merge_sequentially(&mut self) -> laravel::Result<Result<StackMergeStatus, Stop>> {
        for index in self.unmerged_steps() {
            self.set_step(index, StackMergeStepStatus::Merging, None).await?;
            match self.merge_step(index).await {
                Ok(StepMerged::Merged) => {
                    self.set_step(index, StackMergeStepStatus::Merged, None).await?;
                }
                Ok(StepMerged::Enqueued) => {
                    self.set_step(index, StackMergeStepStatus::Enqueued, None).await?;
                    let number = self.run.steps[index].number;
                    if index + 1 < self.run.steps.len() {
                        return Ok(Err(Stop::new(
                            number,
                            format!(
                                "#{number} was added to the merge queue. Merge the rest of the stack once it lands."
                            ),
                        )));
                    }
                    return Ok(Ok(StackMergeStatus::Enqueued));
                }
                Err(stop) => {
                    self.set_step(index, StackMergeStepStatus::Failed, Some(stop.message.clone()))
                        .await?;
                    return Ok(Err(stop));
                }
            }
        }
        Ok(Ok(StackMergeStatus::Merged))
    }

    async fn merge_step(&mut self, index: usize) -> Result<StepMerged, Stop> {
        let step = self.run.steps[index].clone();
        let number = step.number;
        let base = self.run.base_branch.clone();

        let mut pull = self.fetch(number).await?;
        if pull.merged {
            return Ok(StepMerged::Merged);
        }
        if pull.base_ref != base {
            self.retarget(number, &base).await?;
        }
        let mut head = step.head_sha.clone();
        if pull.head_sha != head {
            return Err(Stop::new(number, stale_head_message(number)));
        }

        pull = self.await_mergeable(number).await?;
        let needs_update =
            matches!(pull.mergeable_state.as_deref(), Some("behind" | "dirty")) || pull.mergeable == Some(false);
        if needs_update && index > 0 {
            head = self.update_branch(number, &head).await?;
            pull = self.await_mergeable(number).await?;
        }
        if pull.mergeable == Some(false) || pull.mergeable_state.as_deref() == Some("dirty") {
            return Err(Stop::new(
                number,
                format!(
                    "#{number} has conflicts with {base}. Resolve them (for example, rebase it onto {base}), then merge the rest of the stack."
                ),
            ));
        }

        let request = PullMergeRequest {
            token: &self.token,
            owner: &self.run.owner,
            name: &self.run.name,
            number,
            merge_method: &self.run.merge_method,
            head_sha: &head,
        };
        let result = pull_merging::merge(&request, false, STEP_WAIT).await;
        self.forget_cached(&[index]).await;
        match result {
            Ok(MergeResult::Merged { .. }) => Ok(StepMerged::Merged),
            Ok(MergeResult::Enqueued) => Ok(StepMerged::Enqueued),
            Ok(MergeResult::Pending) => Err(Stop::new(
                number,
                format!("GitHub is still merging #{number}. Check it on GitHub."),
            )),
            Ok(MergeResult::Rejected { status, message }) => Err(Stop::new(
                number,
                pull_merging::describe_rejection(status, &message, pull.mergeable.is_none()),
            )),
            Err(err) => Err(Stop::new(number, api_error_message(&err))),
        }
    }

    async fn retarget(&self, number: u64, base: &str) -> Result<(), Stop> {
        match github_client::update_pull_base(&self.token, &self.run.owner, &self.run.name, number, base).await {
            Ok(WriteOutcome::Done) => Ok(()),
            Ok(WriteOutcome::Rejected { message, .. }) => Err(Stop::new(
                number,
                format!("Couldn't retarget #{number} onto {base}: {message}"),
            )),
            Err(err) => Err(Stop::new(number, api_error_message(&err))),
        }
    }

    /// After a squash or rebase merge the next branch still carries its parent's original commits;
    /// merging the base into it (GitHub's "Update branch") lets GitHub see they're already landed.
    async fn update_branch(&self, number: u64, head: &str) -> Result<String, Stop> {
        match github_client::update_pull_branch(&self.token, &self.run.owner, &self.run.name, number, head).await {
            Ok(WriteOutcome::Done) => {}
            Ok(WriteOutcome::Rejected { message, .. }) => {
                return Err(Stop::new(
                    number,
                    format!(
                        "#{number} conflicts with {} and GitHub couldn't update it: {message}",
                        self.run.base_branch
                    ),
                ));
            }
            Err(err) => return Err(Stop::new(number, api_error_message(&err))),
        }

        let started = Instant::now();
        for attempt in 0.. {
            let pull = self.fetch(number).await?;
            if pull.head_sha != head {
                return Ok(pull.head_sha);
            }
            let delay = pull_merging::poll_delay(attempt);
            if started.elapsed() + delay > STEP_WAIT {
                break;
            }
            task::sleep(delay).await;
        }
        Err(Stop::new(
            number,
            format!("GitHub didn't finish updating #{number}'s branch. Try again."),
        ))
    }

    /// GitHub computes mergeability in the background after a base change; `mergeable` is null until then.
    async fn await_mergeable(&self, number: u64) -> Result<GitHubPullDetail, Stop> {
        let started = Instant::now();
        for attempt in 0.. {
            let pull = self.fetch(number).await?;
            if pull.mergeable.is_some() {
                return Ok(pull);
            }
            let delay = pull_merging::poll_delay(attempt);
            if started.elapsed() + delay > STEP_WAIT {
                return Ok(pull);
            }
            task::sleep(delay).await;
        }
        unreachable!("the poll loop only ends by returning")
    }

    /// Deletes the merged head branches, retargeting any open pull request still based on one first
    /// (deleting a base branch would otherwise close the pull requests on it).
    async fn delete_merged_branches(&mut self) {
        let base = self.run.base_branch.clone();
        let open = github_client::list_pulls(Some(&self.token), &self.run.owner, &self.run.name, "open")
            .await
            .unwrap_or_default();
        let merged: Vec<StackMergeStep> = self
            .run
            .steps
            .iter()
            .filter(|step| step.status == StackMergeStepStatus::Merged)
            .cloned()
            .collect();
        for step in merged {
            for dependent in open.iter().filter(|pull| pull.base_ref == step.head_ref) {
                let _ = self.retarget(dependent.number, &base).await;
            }
            if let Err(err) =
                github_client::delete_branch(&self.token, &self.run.owner, &self.run.name, &step.head_ref).await
            {
                tracing::info!(branch = %step.head_ref, error = %err, "Could not delete merged stack branch");
            }
        }
    }

    async fn fetch(&self, number: u64) -> Result<GitHubPullDetail, Stop> {
        match github_client::get_pull(Some(&self.token), &self.run.owner, &self.run.name, number).await {
            Ok(Some(pull)) => Ok(pull),
            Ok(None) => Err(Stop::new(number, format!("#{number} no longer exists."))),
            Err(err) => Err(Stop::new(number, api_error_message(&err))),
        }
    }

    fn unmerged_steps(&self) -> Vec<usize> {
        (0..self.run.steps.len())
            .filter(|&index| self.run.steps[index].status != StackMergeStepStatus::Merged)
            .collect()
    }

    async fn forget_cached(&self, indexes: &[usize]) {
        for &index in indexes {
            let number = self.run.steps[index].number;
            github_cache::forget_pull(Some(self.run.user_id), &self.run.owner, &self.run.name, number).await;
        }
    }

    async fn set_step(
        &mut self,
        index: usize,
        status: StackMergeStepStatus,
        message: Option<String>,
    ) -> laravel::Result<()> {
        let mut steps = self.run.steps.0.clone();
        steps[index].status = status;
        steps[index].message = message;
        let run = &mut self.run;
        update!(run { steps: Json(steps) }).await?;
        Ok(())
    }

    async fn set_status(&mut self, status: StackMergeStatus, message: Option<String>) -> laravel::Result<()> {
        let run = &mut self.run;
        update!(run { status, message }).await?;
        Ok(())
    }

    async fn fail(&mut self, number: Option<u64>, message: &str) -> laravel::Result<()> {
        let message = match number {
            Some(number) if !message.contains(&format!("#{number}")) => format!("Stopped at #{number}: {message}"),
            _ => message.to_string(),
        };
        self.set_status(StackMergeStatus::Failed, Some(message)).await
    }
}

enum StepMerged {
    Merged,
    Enqueued,
}

fn stale_head_message(number: u64) -> String {
    format!(
        "#{number} changed on GitHub since you started (new commits, or GitHub rebased it). Reload and review it before merging."
    )
}

fn api_error_message(err: &GitHubApiError) -> String {
    match err {
        GitHubApiError::Status(401) => "Your GitHub session expired. Reconnect GitHub and try again.".to_string(),
        GitHubApiError::Status(403) => {
            "You don't have permission to merge pull requests in this repository.".to_string()
        }
        _ => "GitHub could not be reached. Try again.".to_string(),
    }
}
