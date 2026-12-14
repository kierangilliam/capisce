use laravel::model::update;
use laravel::prelude::*;

use crate::models::User;

#[laravel::input]
#[validate(authenticated)]
pub struct ChooseHomePage {
    /// None (or empty) goes back to the default home page.
    pub path: Option<String>,
}

/// The paths `/` may send someone to: `/repositories`, or a repository's code or pull requests.
pub fn normalize_home_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let segments: Vec<&str> = trimmed.strip_prefix('/')?.split('/').collect();
    let valid_segment = |segment: &&str| {
        !segment.is_empty()
            && !segment.chars().all(|c| c == '.')
            && segment
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    if !segments.iter().all(valid_segment) {
        return None;
    }
    match segments.as_slice() {
        ["repositories"] | [_, _] | [_, _, "pulls"] => Some(format!("/{}", segments.join("/"))),
        _ => None,
    }
}

pub async fn update(
    Authenticated(mut user): Authenticated<User>,
    Valid(input): Valid<ChooseHomePage>,
) -> laravel::Result<Json<serde_json::Value>> {
    let home_path = match input.path.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(raw) => Some(normalize_home_path(raw).ok_or_else(|| laravel::abort(422))?),
    };
    update!(user {
        home_path: home_path.clone()
    })
    .await?;
    Ok(Json(serde_json::json!({ "path": home_path })))
}
