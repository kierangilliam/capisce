use laravel::http::middleware::PreventRequestForgery;
use laravel::prelude::*;

use crate::http::handlers::{
    branch_reads, comments, github_auth, pull_merges, pull_stack_merges, repositories, repository_blobs,
    repository_searches, resolved_comments, welcome,
};

pub fn routes(route: &mut Router) {
    route.get("/", welcome::show);

    route.get("/auth/github/redirect", github_auth::redirect);
    route.get("/auth/github/callback", github_auth::callback);

    route.post("/logout", github_auth::destroy);
    route.get("/repositories", repositories::index);

    route.prefix("/api").group(|route| {
        route.post("/repositories", repositories::store);
        route.put("/repositories/{repository}/settings", repositories::update_settings);
        route.delete("/repositories/{repository}", repositories::destroy);
        route.get("/github/{owner}/{name}/blob", repository_blobs::show_by_slug);
        route.get("/github/{owner}/{name}/raw", repository_blobs::raw_by_slug);
        route.get("/github/{owner}/{name}/search", repository_searches::index);
        route.post("/github/{owner}/{name}/pull/{number}/viewed", repositories::pull_mark_viewed);
        route.get("/github/{owner}/{name}/pull/{number}/merge", pull_merges::show);
        route.post("/github/{owner}/{name}/pull/{number}/merge", pull_merges::store);
        route.post("/github/{owner}/{name}/pull/{number}/stack-merge", pull_stack_merges::store);
        route.get("/stack-merges/{stack_merge}", pull_stack_merges::show);
        route.get("/github/{owner}/{name}/pull/{number}/comments", repositories::pull_comments_index);
        route.post("/github/{owner}/{name}/pull/{number}/comments", repositories::pull_comments_store);
        route.get("/repositories/{repository}/blob", repository_blobs::show);
        route.post("/repositories/{repository}/reads", branch_reads::store);
        route.get("/repositories/{repository}/comments", comments::index);
        route.post("/repositories/{repository}/comments", comments::store);
        route.post("/comments/{comment}/resolve", resolved_comments::store);
        route.delete("/comments/{comment}/resolve", resolved_comments::destroy);
    });

    route.get("/{owner}/{name}/blob/{*ref_and_path}", repositories::blob_show);
    route.get("/{owner}/{name}/pull/{number}", repositories::pull_show);
    route.get("/{owner}/{name}/pulls", repositories::pulls);
    route.get("/{owner}/{name}", repositories::show);

    route
        .fallback(async || laravel::abort(404))
        .without_middleware::<PreventRequestForgery>();
}
