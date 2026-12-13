//! Source-to-pseudocode transforms. Files are parsed natively with tree-sitter and rendered by
//! JavaScript plugins (built-in presets or repository scripts) in a QuickJS sandbox.
//! See `docs/transforms.md`.

pub mod rendered;
pub mod sandbox;
pub mod syntax;

use std::sync::OnceLock;
use std::time::Duration;

use laravel::cache;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::services::github_client::sha256_hex;
use rendered::RenderedFile;
use sandbox::{RUNTIME_BUNDLE, TransformSpec, run_transform};
use syntax::SyntaxLanguage;

const RESULT_TTL: Duration = Duration::from_secs(60 * 60 * 24 * 7);
const ERROR_TTL: Duration = Duration::from_secs(30);

/// The syntax pseudocode is written in. Every built-in preset renders every flavor; the reader
/// picks one, so it is applied on top of whatever the repository configured.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Flavor {
    #[default]
    Python,
    TypeScript,
    Php,
}

impl Flavor {
    pub const ALL: [Flavor; 3] = [Flavor::Python, Flavor::TypeScript, Flavor::Php];

    pub fn name(self) -> &'static str {
        match self {
            Self::Python => "python",
            Self::TypeScript => "typescript",
            Self::Php => "php",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        let name = name.trim().to_ascii_lowercase();
        Self::ALL.into_iter().find(|flavor| flavor.name() == name)
    }

    /// The user's saved choice, or the default for someone who has not chosen yet.
    pub fn for_user(user: Option<&crate::models::User>) -> Self {
        user.and_then(|user| user.pseudocode_flavor.as_deref())
            .and_then(Self::from_name)
            .unwrap_or_default()
    }
}

/// Presets for files that have no grammar of their own: a Svelte component's preset parses
/// its `<script>` blocks with the TypeScript grammar.
pub fn preset_without_grammar(path: &str) -> Option<&'static str> {
    path.to_ascii_lowercase().ends_with(".svelte").then_some("svelte")
}

/// The transform that applies to one file after `.capisce/config.toml` lookup.
#[derive(Debug, Clone, PartialEq)]
pub enum Transform {
    /// Show the file as-is.
    None,
    Preset {
        name: String,
        options: Map<String, Value>,
    },
    /// A repository script; it may extend a preset, override handlers, or render everything itself.
    Script {
        path: String,
        source: String,
        options: Map<String, Value>,
    },
}

impl Transform {
    /// Files without a configured rule get the built-in preset for their language, if any.
    pub fn default_for_path(path: &str) -> Self {
        let preset = SyntaxLanguage::for_path(path)
            .and_then(SyntaxLanguage::default_preset)
            .or_else(|| preset_without_grammar(path));
        match preset {
            Some(preset) => Self::Preset {
                name: preset.to_string(),
                options: Map::new(),
            },
            None => Self::None,
        }
    }

    pub fn preset(name: &str, options: Map<String, Value>) -> Self {
        match name {
            "none" => Self::None,
            // The Rust preset's name before server-side transforms; repositories still configure it.
            "rust-pseudocode" => Self::Preset {
                name: "rust".to_string(),
                options,
            },
            _ => Self::Preset {
                name: name.to_string(),
                options,
            },
        }
    }

    /// Renders with `flavor`. The reader's choice wins over a `flavor` the repository configured.
    pub fn with_flavor(self, flavor: Flavor) -> Self {
        let set = |mut options: Map<String, Value>| {
            options.insert("flavor".to_string(), Value::String(flavor.name().to_string()));
            options
        };
        match self {
            Self::None => Self::None,
            Self::Preset { name, options } => Self::Preset {
                name,
                options: set(options),
            },
            Self::Script { path, source, options } => Self::Script {
                path,
                source,
                options: set(options),
            },
        }
    }

    /// Identifies everything that affects the output besides the source itself.
    fn fingerprint(&self, path: &str, snippet: bool) -> String {
        let described = match self {
            Self::None => return "none".to_string(),
            Self::Preset { name, options } => format!("preset\0{name}\0{}", Value::Object(options.clone())),
            Self::Script { path, source, options } => {
                format!("script\0{path}\0{source}\0{}", Value::Object(options.clone()))
            }
        };
        sha256_hex(&format!("{}\0{path}\0{snippet}\0{described}", runtime_version()))[..32].to_string()
    }

    fn spec(&self, snippet: bool) -> Option<TransformSpec<'_>> {
        match self {
            Self::None => None,
            Self::Preset { name, options } => Some(TransformSpec {
                preset: Some(name),
                options: options.clone(),
                script: None,
                snippet,
            }),
            Self::Script { source, options, .. } => Some(TransformSpec {
                preset: None,
                options: options.clone(),
                script: Some(source),
                snippet,
            }),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TransformResult {
    pub rendered: Option<RenderedFile>,
    /// Output of text-only transforms.
    pub text: Option<String>,
    pub error: Option<String>,
}

/// Renders `source` with `transform`, caching by content hash and transform fingerprint so
/// unchanged files are rendered once no matter which ref, branch, or pull request asks.
pub async fn render_cached(source: &str, path: &str, transform: &Transform) -> TransformResult {
    render_cached_as(source, path, transform, false).await
}

/// Like [`render_cached`] but for fragments (a function, a few statements) rather than whole files.
pub async fn render_snippet(source: &str, path: &str, transform: &Transform) -> TransformResult {
    render_cached_as(source, path, transform, true).await
}

async fn render_cached_as(source: &str, path: &str, transform: &Transform, snippet: bool) -> TransformResult {
    if *transform == Transform::None {
        return TransformResult::default();
    }
    let key = key_for_result(source, path, transform, snippet);
    if let Ok(Some(cached)) = cache::get::<TransformResult>(&key).await {
        return cached;
    }

    let result = render(source.to_string(), path.to_string(), transform.clone(), snippet).await;
    let ttl = if result.error.is_some() { ERROR_TTL } else { RESULT_TTL };
    let _ = cache::put(&key, &result, ttl).await;
    result
}

/// Content-addressed: the same bytes rendered by the same transform always give the same result.
pub fn key_for_result(source: &str, path: &str, transform: &Transform, snippet: bool) -> String {
    format!(
        "v1:transform:{}:{}",
        &sha256_hex(source)[..32],
        transform.fingerprint(path, snippet)
    )
}

async fn render(source: String, path: String, transform: Transform, snippet: bool) -> TransformResult {
    // Rendering is CPU-bound (tens of milliseconds for a large file), so keep it off the async workers.
    let joined = tokio::task::spawn_blocking(move || {
        let Some(spec) = transform.spec(snippet) else {
            return TransformResult::default();
        };
        match run_transform(&source, &path, &spec) {
            Ok(output) => TransformResult {
                rendered: output.rendered,
                text: output.text,
                error: None,
            },
            Err(error) => TransformResult {
                error: Some(error.to_string()),
                ..TransformResult::default()
            },
        }
    })
    .await;
    joined.unwrap_or_else(|error| TransformResult {
        error: Some(format!("transform task failed: {error}")),
        ..TransformResult::default()
    })
}

/// Changes whenever the built-in transforms do, so anything cached from their output can key on it.
pub fn runtime_version() -> &'static str {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION.get_or_init(|| sha256_hex(RUNTIME_BUNDLE)[..16].to_string())
}
