use std::time::{Duration, Instant};

use rquickjs::{Context, Function, Runtime};
use serde::{Deserialize, Serialize};
use thiserror::Error;

const MAX_MEMORY_BYTES: usize = 32 * 1024 * 1024;
const MAX_EXECUTION_TIME: Duration = Duration::from_millis(100);

#[derive(Debug, Error)]
pub enum TransformError {
    #[error("could not start the transform sandbox: {0}")]
    Runtime(String),
    #[error("transform script failed: {0}")]
    Execution(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransformOutput {
    pub text: String,
}

pub fn run_js_transform(script: &str, source: &str, path: &str) -> Result<TransformOutput, TransformError> {
    let runtime = Runtime::new().map_err(|error| TransformError::Runtime(error.to_string()))?;
    runtime.set_memory_limit(MAX_MEMORY_BYTES);
    let started = Instant::now();
    runtime.set_interrupt_handler(Some(Box::new(move || started.elapsed() > MAX_EXECUTION_TIME)));

    let context = Context::full(&runtime).map_err(|error| TransformError::Runtime(error.to_string()))?;
    context.with(|ctx| {
        ctx.eval::<(), _>(script)
            .map_err(|error| TransformError::Execution(error.to_string()))?;

        let transform: Function = ctx
            .globals()
            .get("transform")
            .map_err(|_| TransformError::Execution("script must define a global transform(source, path) function".into()))?;

        let rendered: String = transform
            .call((source, path))
            .map_err(|error| TransformError::Execution(error.to_string()))?;

        Ok(TransformOutput { text: rendered })
    })
}

pub fn run_preset_transform(preset: &str, source: &str) -> Option<TransformOutput> {
    match preset {
        "rust-pseudocode" => Some(TransformOutput {
            text: rust_to_pseudocode(source),
        }),
        _ => None,
    }
}

fn rust_to_pseudocode(source: &str) -> String {
    let mut out: Vec<String> = Vec::new();

    for raw_line in source.lines() {
        let indent_len = raw_line.len() - raw_line.trim_start().len();
        let indent = &raw_line[..indent_len];
        let trimmed = raw_line.trim();

        // Drop standalone closing braces and noisy derives/allows.
        if trimmed == "}" || trimmed == "};" || trimmed == "}," {
            continue;
        }
        if trimmed.starts_with("#[derive(") || trimmed.starts_with("#[allow(") {
            continue;
        }
        if trimmed.is_empty() {
            if out.last().is_some_and(|line| !line.is_empty()) {
                out.push(String::new());
            }
            continue;
        }

        let mut line = trimmed.to_string();

        // Strip leading `pub`, `pub(crate)`, `pub(super)` visibility modifiers.
        for prefix in ["pub(crate) ", "pub(super) ", "pub "] {
            if let Some(rest) = line.strip_prefix(prefix) {
                line = rest.to_string();
                break;
            }
        }

        // Convert Rust declarations and bindings into readable Python-like pseudocode.
        if let Some(rest) = line.strip_prefix("async fn ") {
            line = format!("async def {rest}");
        } else if let Some(rest) = line.strip_prefix("fn ") {
            line = format!("def {rest}");
        } else if let Some(rest) = line.strip_prefix("let mut ") {
            line = rest.to_string();
        } else if let Some(rest) = line.strip_prefix("let ") {
            line = rest.to_string();
        } else if let Some(rest) = line.strip_prefix("} else if ") {
            line = format!("elif {rest}");
        } else if let Some(rest) = line.strip_prefix("} else ") {
            line = format!("else {rest}");
        } else if line == "} else {" {
            line = "else:".to_string();
        }

        // Convert block-opening `{` to `:`, and drop trailing `;`.
        if let Some(without_brace) = line.strip_suffix(" {") {
            line = format!("{without_brace}:");
        } else if let Some(without_brace) = line.strip_suffix('{') {
            if !without_brace.trim().is_empty() {
                line = format!("{}:", without_brace.trim_end());
            }
        } else if let Some(without_semi) = line.strip_suffix(';') {
            line = without_semi.to_string();
        }

        out.push(format!("{indent}{line}"));
    }

    out.join("\n")
}
