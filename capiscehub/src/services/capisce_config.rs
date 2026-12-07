use std::collections::BTreeMap;

use globset::{Glob, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct CapisceConfig {
    /// Overrides the repository's primary branch tracked for main-branch comprehension (defaults to "main").
    pub default_branch: Option<String>,
    /// File and folder globs automatically marked as viewed by default in PRs and excluded from unread comprehension counts.
    #[serde(default)]
    pub viewed_by_default: ViewedByDefault,
    /// Maps file path globs (e.g. `"*.rs"`) to a built-in transform preset or a repo-local QuickJS script under `.capisce/`.
    /// Files matching no rule use the built-in preset for their language (see `docs/transforms.md`).
    #[serde(default)]
    pub transforms: BTreeMap<String, TransformRule>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct ViewedByDefault {
    #[serde(default)]
    pub globs: Vec<String>,
}

/// `options` are passed to the preset (or to the script's plugin) and override its defaults.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum TransformRule {
    Preset {
        preset: String,
        #[serde(default)]
        options: serde_json::Map<String, serde_json::Value>,
    },
    Script {
        script: String,
        #[serde(default)]
        options: serde_json::Map<String, serde_json::Value>,
    },
}

pub struct CompiledCapisceConfig {
    pub config: CapisceConfig,
    viewed_matcher: GlobSet,
    transform_matchers: Vec<(GlobSet, TransformRule)>,
}

impl CompiledCapisceConfig {
    pub fn parse(toml_text: &str) -> Result<Self, toml::de::Error> {
        let config: CapisceConfig = toml::from_str(toml_text)?;
        Ok(Self::compile(config))
    }

    pub fn compile(config: CapisceConfig) -> Self {
        let mut viewed_builder = GlobSetBuilder::new();
        for pattern in &config.viewed_by_default.globs {
            if let Ok(glob) = Glob::new(pattern) {
                viewed_builder.add(glob);
            }
        }
        let viewed_matcher = viewed_builder.build().unwrap_or_else(|_| GlobSet::empty());

        let mut transform_matchers = Vec::new();
        for (pattern, rule) in &config.transforms {
            if let Ok(glob) = Glob::new(pattern) {
                let mut builder = GlobSetBuilder::new();
                builder.add(glob);
                if let Ok(set) = builder.build() {
                    transform_matchers.push((set, rule.clone()));
                }
            }
        }

        Self {
            config,
            viewed_matcher,
            transform_matchers,
        }
    }

    pub fn is_viewed_by_default(&self, path: &str) -> bool {
        self.viewed_matcher.is_match(path)
    }

    pub fn transform_for(&self, path: &str) -> Option<&TransformRule> {
        self.transform_matchers
            .iter()
            .find(|(matcher, _)| matcher.is_match(path))
            .map(|(_, rule)| rule)
    }
}

impl Default for CompiledCapisceConfig {
    fn default() -> Self {
        Self::compile(CapisceConfig::default())
    }
}
