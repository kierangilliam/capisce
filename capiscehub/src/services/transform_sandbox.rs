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
