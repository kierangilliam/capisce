use std::collections::VecDeque;
use std::io::Read;
use std::sync::{Arc, LazyLock, Mutex};

use globset::{Glob, GlobSet, GlobSetBuilder};
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use tokio::sync::OnceCell;

use crate::services::github_cache::{self, CacheScope};
use crate::services::github_client::{self, GitHubApiError};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_SNAPSHOT_BYTES: usize = 128 * 1024 * 1024;
const CACHED_SNAPSHOTS: usize = 4;
const MAX_PREVIEW_CHARS: usize = 240;
const PREVIEW_LEAD_CHARS: usize = 60;
pub const MAX_MATCHES: usize = 2000;

/// The searchable text files of one commit, decoded from its tarball.
#[derive(Debug, Default)]
pub struct RepoSnapshot {
    pub files: Vec<SnapshotFile>,
    pub truncated: bool,
}

#[derive(Debug)]
pub struct SnapshotFile {
    pub path: String,
    pub text: String,
}

#[derive(Debug, Clone, Default)]
pub struct SearchOptions {
    pub query: String,
    pub case_sensitive: bool,
    pub regex: bool,
    pub include: Vec<String>,
    pub exclude: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SearchResults {
    pub files: Vec<FileMatches>,
    pub match_count: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FileMatches {
    pub path: String,
    pub matches: Vec<LineMatch>,
}

/// One matching line. `ranges` are UTF-16 offsets into `preview` so the browser can slice them directly.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LineMatch {
    pub line: usize,
    pub preview: String,
    pub ranges: Vec<(usize, usize)>,
}

#[derive(Debug, thiserror::Error)]
#[error("invalid search pattern: {0}")]
pub struct InvalidPattern(pub String);

type SnapshotSlot = Arc<OnceCell<Arc<RepoSnapshot>>>;

static SNAPSHOTS: LazyLock<Mutex<VecDeque<(String, SnapshotSlot)>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

fn snapshot_slot(key: &str) -> SnapshotSlot {
    let mut slots = SNAPSHOTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(index) = slots.iter().position(|(slot_key, _)| slot_key == key) {
        let entry = slots.remove(index).expect("index is in bounds");
        let slot = entry.1.clone();
        slots.push_back(entry);
        return slot;
    }
    let slot = SnapshotSlot::default();
    slots.push_back((key.to_string(), slot.clone()));
    while slots.len() > CACHED_SNAPSHOTS {
        slots.pop_front();
    }
    slot
}

/// Loads a commit's text files, sharing one in-flight download between concurrent searches of the same commit.
pub async fn load_snapshot(
    scope: CacheScope,
    token: Option<&str>,
    owner: &str,
    name: &str,
    sha: &str,
) -> Result<Arc<RepoSnapshot>, GitHubApiError> {
    let key = github_cache::key_for_tree(scope, owner, name, sha);
    let slot = snapshot_slot(&key);
    slot.get_or_try_init(|| async {
        let tarball = github_client::download_tarball(token, owner, name, sha).await?;
        tokio::task::spawn_blocking(move || snapshot_from_tarball(&tarball))
            .await
            .map_err(|error| GitHubApiError::Request(error.to_string()))?
            .map(Arc::new)
    })
    .await
    .cloned()
}

pub fn snapshot_from_tarball(tarball: &[u8]) -> Result<RepoSnapshot, GitHubApiError> {
    let invalid = |error: std::io::Error| GitHubApiError::Request(format!("invalid tarball: {error}"));
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(tarball));
    let mut snapshot = RepoSnapshot::default();
    let mut total_bytes = 0usize;

    for entry in archive.entries().map_err(invalid)? {
        let mut entry = entry.map_err(invalid)?;
        if !entry.header().entry_type().is_file() || entry.size() > MAX_FILE_BYTES {
            continue;
        }
        // GitHub nests everything under a single `{owner}-{repo}-{sha}/` directory.
        let path = entry.path().map_err(invalid)?.to_string_lossy().into_owned();
        let Some((_, path)) = path.split_once('/') else {
            continue;
        };
        let path = path.to_string();

        let mut bytes = Vec::with_capacity(entry.size() as usize);
        entry.read_to_end(&mut bytes).map_err(invalid)?;
        if bytes.contains(&0) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        if total_bytes + text.len() > MAX_SNAPSHOT_BYTES {
            snapshot.truncated = true;
            break;
        }
        total_bytes += text.len();
        snapshot.files.push(SnapshotFile { path, text });
    }

    snapshot.files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(snapshot)
}

fn build_matcher(options: &SearchOptions) -> Result<Regex, InvalidPattern> {
    let pattern = if options.regex {
        options.query.clone()
    } else {
        regex::escape(&options.query)
    };
    RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .multi_line(true)
        .size_limit(1 << 20)
        .build()
        .map_err(|error| InvalidPattern(error.to_string()))
}

fn build_globs(patterns: &[String]) -> Result<Option<GlobSet>, InvalidPattern> {
    let patterns: Vec<&str> = patterns
        .iter()
        .map(|pattern| pattern.trim())
        .filter(|pattern| !pattern.is_empty())
        .collect();
    if patterns.is_empty() {
        return Ok(None);
    }
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns {
        let pattern = pattern.trim_start_matches("./").trim_end_matches('/');
        let glob = |text: &str| Glob::new(text).map_err(|error| InvalidPattern(error.to_string()));
        // Bare names like `*.rs` or `tests` match at any depth, and directories match their contents.
        let rooted = if pattern.starts_with("**/") || pattern.starts_with('/') {
            pattern.trim_start_matches('/').to_string()
        } else {
            format!("**/{pattern}")
        };
        builder.add(glob(&rooted)?);
        builder.add(glob(&format!("{rooted}/**"))?);
        builder.add(glob(pattern.trim_start_matches('/'))?);
    }
    builder
        .build()
        .map(Some)
        .map_err(|error| InvalidPattern(error.to_string()))
}

pub fn search(snapshot: &RepoSnapshot, options: &SearchOptions) -> Result<SearchResults, InvalidPattern> {
    let matcher = build_matcher(options)?;
    let include = build_globs(&options.include)?;
    let exclude = build_globs(&options.exclude)?;
    let mut results = SearchResults {
        files: Vec::new(),
        match_count: 0,
        truncated: snapshot.truncated,
    };

    'files: for file in &snapshot.files {
        if include.as_ref().is_some_and(|globs| !globs.is_match(&file.path))
            || exclude.as_ref().is_some_and(|globs| globs.is_match(&file.path))
        {
            continue;
        }
        if !matcher.is_match(&file.text) {
            continue;
        }

        let mut file_matches = FileMatches {
            path: file.path.clone(),
            matches: Vec::new(),
        };
        for (index, line) in file.text.lines().enumerate() {
            let spans: Vec<(usize, usize)> = matcher
                .find_iter(line)
                .filter(|found| !found.is_empty())
                .map(|found| (found.start(), found.end()))
                .collect();
            if spans.is_empty() {
                continue;
            }
            if results.match_count >= MAX_MATCHES {
                results.truncated = true;
                if !file_matches.matches.is_empty() {
                    results.files.push(file_matches);
                }
                break 'files;
            }
            results.match_count += 1;
            file_matches.matches.push(line_match(index + 1, line, &spans));
        }
        if !file_matches.matches.is_empty() {
            results.files.push(file_matches);
        }
    }

    Ok(results)
}

fn line_match(line_number: usize, line: &str, spans: &[(usize, usize)]) -> LineMatch {
    let first = spans[0].0;
    let indent = line.len() - line.trim_start().len();
    let start = line[..first]
        .char_indices()
        .rev()
        .nth(PREVIEW_LEAD_CHARS - 1)
        .map_or(0, |(offset, _)| offset)
        .max(indent.min(first));
    let end = line[start..]
        .char_indices()
        .nth(MAX_PREVIEW_CHARS)
        .map_or(line.len(), |(offset, _)| start + offset);
    let preview = line[start..end].trim_end();
    let preview_end = start + preview.len();
    let utf16 = |byte: usize| line[start..byte].encode_utf16().count();

    let ranges = spans
        .iter()
        .filter(|(span_start, _)| *span_start >= start && *span_start < preview_end)
        .map(|&(span_start, span_end)| (utf16(span_start), utf16(span_end.min(preview_end))))
        .collect();

    LineMatch {
        line: line_number,
        preview: preview.to_string(),
        ranges,
    }
}
