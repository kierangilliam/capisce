use laravel::prelude::*;
use serde_json::json;

use crate::http::handlers::{branch_reads, comments, mcp, repositories, repository_blobs, resolved_comments};

pub fn routes(route: &mut Router) {
    route.get("/version", async || Json(json!({ "laravel": laravel::VERSION })));
    route.post("/repositories", repositories::store);
    route.get("/github/{owner}/{name}/blob", repository_blobs::show_by_slug);
    route.get("/repositories/{repository}/blob", repository_blobs::show);
    route.post("/repositories/{repository}/reads", branch_reads::store);
    route.get("/repositories/{repository}/comments", comments::index);
    route.post("/repositories/{repository}/comments", comments::store);
    route.post("/comments/{comment}/resolve", resolved_comments::store);
    route.delete("/comments/{comment}/resolve", resolved_comments::destroy);
    route.post("/mcp", mcp::handle);

    route.fallback(async || laravel::abort(404));
}
