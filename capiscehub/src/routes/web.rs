use laravel::http::middleware::PreventRequestForgery;
use laravel::prelude::*;

use crate::http::handlers::{
    branch_reads, comments, github_auth, home_pages, oauth_authorizations, oauth_metadata, onboarding, pull_merges, pull_previews, pull_review_progresses, pull_stack_merges, pull_states,
    repositories, repository_blobs, repository_trees, resolved_comments, welcome,
};

pub fn routes(route: &mut Router) {
    route.get("/", welcome::show);

    route.get("/auth/github/redirect", github_auth::redirect);
    route.get("/auth/github/callback", github_auth::callback);

    route.post("/logout", github_auth::destroy);

    // MCP clients look for the metadata at the root and, per RFC 9728, under the resource's own path.
    route.get("/.well-known/oauth-protected-resource", oauth_metadata::protected_resource);
    route.get("/.well-known/oauth-protected-resource/api/mcp", oauth_metadata::protected_resource);
    route.get("/.well-known/oauth-authorization-server", oauth_metadata::authorization_server);
    route.get("/oauth/authorize", oauth_authorizations::show);
    route.post("/oauth/authorize", oauth_authorizations::store);
    route.get("/repositories", repositories::index);
    route.get("/onboarding", onboarding::show);
    route.post("/onboarding", onboarding::store);

    route.prefix("/api").group(|route| {
        route.post("/repositories", repositories::store);
        route.put("/repositories/{repository}/settings", repositories::update_settings);
        route.put("/user/pseudocode-flavor", onboarding::update);
        route.put("/user/home-page", home_pages::update);
        route.delete("/repositories/{repository}", repositories::destroy);
        route.get("/github/{owner}/{name}/blob", repository_blobs::show_by_slug);
        route.get("/github/{owner}/{name}/raw", repository_blobs::raw_by_slug);
        route.get("/github/{owner}/{name}/tree", repository_trees::show_by_slug);
        route.post("/github/{owner}/{name}/pull/{number}/viewed", repositories::pull_mark_viewed);
        route.get("/github/{owner}/{name}/pull/{number}/preview", pull_previews::show);
        route.get("/github/{owner}/{name}/pull/{number}/review-progress", pull_review_progresses::show);
        route.get("/github/{owner}/{name}/pull/{number}/merge", pull_merges::show);
        route.post("/github/{owner}/{name}/pull/{number}/merge", pull_merges::store);
        route.post("/github/{owner}/{name}/pull/{number}/stack-merge", pull_stack_merges::store);
        route.patch("/github/{owner}/{name}/pull/{number}/state", pull_states::update);
        route.get("/stack-merges/{stack_merge}", pull_stack_merges::show);
        route.get("/github/{owner}/{name}/pull/{number}/comments", repositories::pull_comments_index);
        route.post("/github/{owner}/{name}/pull/{number}/comments", repositories::pull_comments_store);
        route.get("/repositories/{repository}/blob", repository_blobs::show);
        route.post("/repositories/{repository}/reads", branch_reads::store);
        route.delete("/repositories/{repository}/reads", branch_reads::destroy);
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
