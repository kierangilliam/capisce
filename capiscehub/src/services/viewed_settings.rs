use globset::Glob;
use laravel::validation::InvalidInput;
use serde::Serialize;

use crate::models::{Repository, RepositoryViewedGlob};
use crate::services::capisce_config::{CapisceConfig, CompiledCapisceConfig, ViewedByDefault};
use crate::services::github_client::GitHubPullFile;

/// Applied until someone saves the repository's review settings for the first time.
pub const DEFAULT_VIEWED_GLOBS: &[&str] = &["*.lock", "package-lock.json", "pnpm-lock.yaml", "Cargo.lock"];

const MAX_GLOBS: usize = 100;
const MAX_GLOB_LENGTH: usize = 255;

/// A repository's "viewed by default" review settings, as the frontend sees them.
#[derive(Debug, Clone, Serialize)]
pub struct ViewedSettings {
    /// The globs in effect: the saved ones, or the built-in defaults while unconfigured.
    pub viewed_globs: Vec<String>,
    pub auto_view_removed_files: bool,
    /// Hunks that only touch Svelte `<style>` blocks start reviewed (the frontend decides which hunks those are).
    pub auto_view_style_blocks: bool,
    /// Whether anyone has saved these settings yet (drives the "review faster" prompt).
    pub configured: bool,
}

impl ViewedSettings {
    pub fn unconfigured() -> Self {
        Self {
            viewed_globs: DEFAULT_VIEWED_GLOBS.iter().map(|glob| (*glob).to_string()).collect(),
            auto_view_removed_files: false,
            auto_view_style_blocks: false,
            configured: false,
        }
    }

    pub async fn load(repository_id: Option<u64>) -> laravel::Result<Self> {
        let Some(repository_id) = repository_id else {
            return Ok(Self::unconfigured());
        };
        let Some(repository) = Repository::find(repository_id).await? else {
            return Ok(Self::unconfigured());
        };
        let globs: Vec<String> = RepositoryViewedGlob::query()
            .filter(RepositoryViewedGlob::repository_id.eq(repository_id))
            .order_by(RepositoryViewedGlob::pattern.asc())
            .get()
            .await?
            .into_iter()
            .map(|row| row.pattern)
            .collect();

        // Older repositories were seeded with the defaults on tracking; only a real edit counts as set up.
        let configured = repository.viewed_settings_configured || (!globs.is_empty() && !is_default_set(&globs));
        if !configured {
            return Ok(Self::unconfigured());
        }
        Ok(Self {
            viewed_globs: globs,
            auto_view_removed_files: repository.auto_view_removed_files,
            auto_view_style_blocks: repository.auto_view_style_blocks,
            configured,
        })
    }

    pub fn compile(&self) -> CompiledCapisceConfig {
        CompiledCapisceConfig::compile(CapisceConfig {
            default_branch: None,
            viewed_by_default: ViewedByDefault {
                globs: self.viewed_globs.clone(),
            },
            transforms: Default::default(),
        })
    }

    /// The PR files a reviewer should see as already viewed: glob matches, plus deletions when enabled.
    pub fn auto_viewed_paths(&self, files: &[GitHubPullFile]) -> Vec<String> {
        let config = self.compile();
        files
            .iter()
            .filter(|file| {
                (self.auto_view_removed_files && file.status == "removed")
                    || config.is_viewed_by_default(&file.filename)
            })
            .map(|file| file.filename.clone())
            .collect()
    }
}

fn is_default_set(globs: &[String]) -> bool {
    globs.len() == DEFAULT_VIEWED_GLOBS.len() && DEFAULT_VIEWED_GLOBS.iter().all(|glob| globs.iter().any(|g| g == glob))
}

/// Trims, de-duplicates and checks submitted globs, reporting problems per list item.
pub fn normalize_globs(raw: &[String]) -> Result<Vec<String>, InvalidInput> {
    let mut errors = InvalidInput::new();
    let mut patterns: Vec<String> = Vec::new();

    if raw.len() > MAX_GLOBS {
        errors.add("viewed_globs", format!("Use at most {MAX_GLOBS} patterns."));
        return Err(errors);
    }

    for (index, entry) in raw.iter().enumerate() {
        let pattern = entry.trim();
        if pattern.is_empty() || patterns.iter().any(|existing| existing == pattern) {
            continue;
        }
        if pattern.len() > MAX_GLOB_LENGTH {
            errors.add(
                format!("viewed_globs.{index}"),
                format!("Patterns can be at most {MAX_GLOB_LENGTH} characters."),
            );
            continue;
        }
        if let Err(err) = Glob::new(pattern) {
            errors.add(
                format!("viewed_globs.{index}"),
                format!("`{pattern}` is not a valid glob: {}.", err.kind()),
            );
            continue;
        }
        patterns.push(pattern.to_string());
    }

    if errors.is_empty() { Ok(patterns) } else { Err(errors) }
}
