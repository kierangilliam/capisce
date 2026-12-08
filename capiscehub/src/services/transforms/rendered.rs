use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Structured transform output; mirrors `RenderedFile` in `resources/transforms/types.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenderedFile {
    pub lines: Vec<PrintedLine>,
    #[serde(default)]
    pub uses: Uses,
    #[serde(default)]
    pub items: Vec<RenderedItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrintedLine {
    pub text: String,
    /// 1-based source line this output line came from; 0 when unknown.
    #[serde(default)]
    pub source_line: u32,
    #[serde(default)]
    pub refs: Vec<TypeRef>,
    #[serde(default)]
    pub item: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TypeRef {
    pub start: u32,
    pub end: u32,
    pub name: String,
    pub written_path: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenderedItem {
    pub id: u32,
    pub kind: String,
    pub name: String,
    pub start_line: u32,
    pub end_line: u32,
    pub parent: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Uses {
    #[serde(default)]
    pub names: BTreeMap<String, String>,
    #[serde(default)]
    pub globs: Vec<String>,
}

impl RenderedFile {
    pub fn text(&self) -> String {
        let lines: Vec<&str> = self.lines.iter().map(|line| line.text.as_str()).collect();
        lines.join("\n")
    }
}
