use std::collections::HashMap;

use serde::Serialize;

use crate::models::BranchRead;
use crate::services::capisce_config::CompiledCapisceConfig;

#[derive(Debug, Clone, Serialize)]
pub struct FileComprehension {
    pub path: String,
    pub content_hash: Option<String>,
    pub auto_viewed: bool,
    pub read: bool,
    pub changed_since_read: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComprehensionSummary {
    pub total_files: usize,
    pub read_files: usize,
    pub auto_viewed_files: usize,
    pub changed_since_read: usize,
    pub percent: u8,
    pub files: Vec<FileComprehension>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReadMark {
    pub path: String,
    pub item_key: String,
    pub content_hash: String,
}

impl From<&BranchRead> for ReadMark {
    fn from(read: &BranchRead) -> Self {
        Self {
            path: read.path.clone(),
            item_key: read.item_key.clone(),
            content_hash: read.content_hash.clone(),
        }
    }
}

pub fn summarize_comprehension(
    paths: &[String],
    hashes: &HashMap<String, String>,
    reads: &[ReadMark],
    config: &CompiledCapisceConfig,
) -> ComprehensionSummary {
    let file_reads: HashMap<&str, &ReadMark> = reads
        .iter()
        .filter(|read| read.item_key.is_empty())
        .map(|read| (read.path.as_str(), read))
        .collect();

    let mut total_files = 0usize;
    let mut read_files = 0usize;
    let mut auto_viewed_files = 0usize;
    let mut changed_since_read = 0usize;
    let mut files = Vec::with_capacity(paths.len());

    for path in paths {
        let current_hash = hashes.get(path);
        let auto_viewed = config.is_viewed_by_default(path);
        if auto_viewed {
            auto_viewed_files += 1;
            files.push(FileComprehension {
                path: path.clone(),
                content_hash: current_hash.cloned(),
                auto_viewed: true,
                read: true,
                changed_since_read: false,
            });
            continue;
        }

        total_files += 1;
        let recorded = file_reads.get(path.as_str());
        let (read, changed) = match (recorded, current_hash) {
            (Some(entry), Some(hash)) if entry.content_hash == *hash => (true, false),
            (Some(_), Some(_)) => (false, true),
            (Some(_), None) => (true, false),
            (None, _) => (false, false),
        };

        if read {
            read_files += 1;
        }
        if changed {
            changed_since_read += 1;
        }

        files.push(FileComprehension {
            path: path.clone(),
            content_hash: current_hash.cloned(),
            auto_viewed: false,
            read,
            changed_since_read: changed,
        });
    }

    let percent = if total_files == 0 {
        100
    } else {
        ((read_files * 100) / total_files) as u8
    };

    ComprehensionSummary {
        total_files,
        read_files,
        auto_viewed_files,
        changed_since_read,
        percent,
        files,
    }
}
