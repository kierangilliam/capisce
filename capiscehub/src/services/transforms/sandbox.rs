use std::cell::RefCell;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use rquickjs::{Context, Ctx, Exception, Function, Object, Runtime, TypedArray};
use serde::Serialize;
use thiserror::Error;

use crate::services::transforms::rendered::RenderedFile;
use crate::services::transforms::syntax::{SyntaxLanguage, parse_flat};

/// Built-in presets plus the plugin runtime, bundled from `resources/transforms/`.
pub const RUNTIME_BUNDLE: &str = include_str!("runtime.bundle.js");

/// Debug builds read the bundle from `CAPISCE_TRANSFORM_BUNDLE` when it is set, so working on the
/// presets needs only `npm run build:transforms`, not a rebuild.
fn runtime_bundle_override() -> Option<String> {
    if cfg!(debug_assertions)
        && let Ok(path) = std::env::var("CAPISCE_TRANSFORM_BUNDLE")
        && let Ok(bundle) = std::fs::read_to_string(path)
    {
        return Some(bundle);
    }
    None
}

fn runtime_bundle() -> std::borrow::Cow<'static, str> {
    match runtime_bundle_override() {
        Some(bundle) => std::borrow::Cow::Owned(bundle),
        None => std::borrow::Cow::Borrowed(RUNTIME_BUNDLE),
    }
}

fn monotonic_nanos() -> u64 {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_nanos() as u64
}

/// Reusable QuickJS sandbox for built-in presets (no untrusted repository script).
/// `context` is declared before `runtime` so it drops first.
struct PresetSandbox {
    context: Context,
    #[allow(dead_code)]
    runtime: Runtime,
    deadline_nanos: Arc<AtomicU64>,
    bundle_override: Option<String>,
}

impl PresetSandbox {
    fn new(bundle_override: Option<String>) -> Result<Self, TransformError> {
        let runtime = Runtime::new().map_err(|error| TransformError::Runtime(error.to_string()))?;
        runtime.set_memory_limit(MAX_MEMORY_BYTES);
        runtime.set_max_stack_size(MAX_STACK_BYTES);
        runtime.set_gc_threshold(GC_THRESHOLD_BYTES);
        let deadline_nanos = Arc::new(AtomicU64::new(0));
        let check_deadline = Arc::clone(&deadline_nanos);
        runtime.set_interrupt_handler(Some(Box::new(move || {
            let limit = check_deadline.load(Ordering::Relaxed);
            limit != 0 && monotonic_nanos() > limit
        })));

        let context = Context::full(&runtime).map_err(|error| TransformError::Runtime(error.to_string()))?;
        let bundle = bundle_override.as_deref().unwrap_or(RUNTIME_BUNDLE);
        context.with(|ctx| {
            install_host(&ctx).map_err(|error| TransformError::Runtime(error.to_string()))?;
            ctx.eval::<(), _>(bundle)
                .map_err(|error| TransformError::Runtime(describe(&ctx, error)))?;
            Ok::<_, TransformError>(())
        })?;
        Ok(Self {
            context,
            runtime,
            deadline_nanos,
            bundle_override,
        })
    }
}

struct DeadlineGuard<'a>(&'a AtomicU64);

impl Drop for DeadlineGuard<'_> {
    fn drop(&mut self) {
        self.0.store(0, Ordering::Relaxed);
    }
}

thread_local! {
    static PRESET_SANDBOX: RefCell<Option<PresetSandbox>> = const { RefCell::new(None) };
}

const MAX_MEMORY_BYTES: usize = 64 * 1024 * 1024;
const MAX_STACK_BYTES: usize = 4 * 1024 * 1024;
const GC_THRESHOLD_BYTES: usize = 16 * 1024 * 1024;
const MAX_EXECUTION_TIME: Duration = Duration::from_secs(2);
/// Larger sources are shown raw; QuickJS renders roughly 20 lines per millisecond.
pub const MAX_SOURCE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Error)]
pub enum TransformError {
    #[error("could not start the transform sandbox: {0}")]
    Runtime(String),
    #[error("transform script failed: {0}")]
    Execution(String),
    #[error("file is too large to transform ({0} bytes)")]
    TooLarge(usize),
}

/// What to run: a built-in preset, a repository script, or both (a script extending a preset).
#[derive(Debug, Clone, Default, Serialize)]
pub struct TransformSpec<'a> {
    pub preset: Option<&'a str>,
    pub options: serde_json::Map<String, serde_json::Value>,
    #[serde(skip)]
    pub script: Option<&'a str>,
    pub snippet: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TransformOutput {
    /// Structured rendering with line mapping and symbols, when the transform produced one.
    pub rendered: Option<RenderedFile>,
    /// Plain text output from text-only transforms.
    pub text: Option<String>,
}

#[derive(Serialize)]
struct Request<'a> {
    source: &'a str,
    path: &'a str,
    language: Option<&'static str>,
    preset: Option<&'a str>,
    options: &'a serde_json::Map<String, serde_json::Value>,
    has_script: bool,
    snippet: bool,
}

#[derive(serde::Deserialize)]
struct Response {
    rendered: Option<RenderedFile>,
    text: Option<String>,
}

/// Runs a legacy text-only script (`transform(source, path) -> string`) or any plugin script.
pub fn run_js_transform(script: &str, source: &str, path: &str) -> Result<TransformOutput, TransformError> {
    run_transform(
        source,
        path,
        &TransformSpec {
            script: Some(script),
            ..TransformSpec::default()
        },
    )
}

pub fn run_transform(source: &str, path: &str, spec: &TransformSpec) -> Result<TransformOutput, TransformError> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err(TransformError::TooLarge(source.len()));
    }
    let request = serde_json::to_string(&Request {
        source,
        path,
        language: SyntaxLanguage::for_path(path).map(SyntaxLanguage::name),
        preset: spec.preset,
        options: &spec.options,
        has_script: spec.script.is_some(),
        snippet: spec.snippet,
    })
    .map_err(|error| TransformError::Runtime(error.to_string()))?;

    if spec.script.is_none() {
        return run_preset(&request);
    }

    let runtime = Runtime::new().map_err(|error| TransformError::Runtime(error.to_string()))?;
    runtime.set_memory_limit(MAX_MEMORY_BYTES);
    runtime.set_max_stack_size(MAX_STACK_BYTES);
    runtime.set_gc_threshold(GC_THRESHOLD_BYTES);
    let started = Instant::now();
    runtime.set_interrupt_handler(Some(Box::new(move || started.elapsed() > MAX_EXECUTION_TIME)));

    let context = Context::full(&runtime).map_err(|error| TransformError::Runtime(error.to_string()))?;
    context.with(|ctx| {
        install_host(&ctx).map_err(|error| TransformError::Runtime(error.to_string()))?;
        ctx.eval::<(), _>(runtime_bundle().as_ref())
            .map_err(|error| TransformError::Runtime(describe(&ctx, error)))?;
        if let Some(script) = spec.script {
            ctx.eval::<(), _>(script)
                .map_err(|error| TransformError::Execution(describe(&ctx, error)))?;
        }
        invoke_run(&ctx, request)
    })
}

fn run_preset(request: &str) -> Result<TransformOutput, TransformError> {
    let bundle_override = runtime_bundle_override();
    PRESET_SANDBOX.with(|slot| {
        let mut slot = slot.borrow_mut();
        let needs_init = slot
            .as_ref()
            .is_none_or(|sandbox| sandbox.bundle_override != bundle_override);
        if needs_init {
            *slot = Some(PresetSandbox::new(bundle_override)?);
        }
        let sandbox = slot.as_ref().expect("sandbox just initialized");
        let limit = monotonic_nanos().saturating_add(MAX_EXECUTION_TIME.as_nanos() as u64);
        sandbox.deadline_nanos.store(limit, Ordering::Relaxed);
        let _guard = DeadlineGuard(&sandbox.deadline_nanos);

        let result = sandbox.context.with(|ctx| invoke_run(&ctx, request.to_string()));
        if result.is_err() {
            // Discard a sandbox that hit an error, OOM, or timeout so later calls start clean.
            drop(_guard);
            *slot = None;
        }
        result
    })
}

fn invoke_run(ctx: &Ctx, request: String) -> Result<TransformOutput, TransformError> {
    let run: Function = ctx
        .globals()
        .get::<_, Object>("capisce")
        .and_then(|capisce| capisce.get("run"))
        .map_err(|error| TransformError::Runtime(describe(ctx, error)))?;
    let response: String = run
        .call((request,))
        .map_err(|error| TransformError::Execution(describe(ctx, error)))?;
    let response: Response = serde_json::from_str(&response)
        .map_err(|error| TransformError::Execution(format!("transform returned an invalid result: {error}")))?;
    Ok(TransformOutput {
        rendered: response.rendered,
        text: response.text,
    })
}

fn install_host<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<()> {
    let host = Object::new(ctx.clone())?;
    let languages = Object::new(ctx.clone())?;
    for language in SyntaxLanguage::ALL {
        let (kinds, fields) = grammar_names(language);
        let entry = Object::new(ctx.clone())?;
        entry.set("kinds", kinds.clone())?;
        entry.set("fields", fields.clone())?;
        languages.set(language.name(), entry)?;
    }
    host.set("languages", languages)?;
    host.set("parse", Function::new(ctx.clone(), host_parse)?)?;
    ctx.globals().set("__host", host)
}

fn host_parse<'js>(ctx: Ctx<'js>, language: String, source: String) -> rquickjs::Result<TypedArray<'js, i32>> {
    let Some(language) = SyntaxLanguage::from_name(&language) else {
        return Err(Exception::throw_message(
            &ctx,
            &format!("no grammar for language \"{language}\""),
        ));
    };
    if source.len() > MAX_SOURCE_BYTES {
        return Err(Exception::throw_message(&ctx, "source is too large to parse"));
    }
    TypedArray::new(ctx, parse_flat(language, &source))
}

fn grammar_names(language: SyntaxLanguage) -> &'static (Vec<String>, Vec<String>) {
    static NAMES: [OnceLock<(Vec<String>, Vec<String>)>; SyntaxLanguage::ALL.len()] =
        [const { OnceLock::new() }; SyntaxLanguage::ALL.len()];
    let index = SyntaxLanguage::ALL
        .iter()
        .position(|candidate| *candidate == language)
        .expect("every language is in ALL");
    NAMES[index].get_or_init(|| (language.kind_names(), language.field_names()))
}

/// Turns a pending JS exception into a readable message (QuickJS errors otherwise read "Exception generated by QuickJS").
fn describe(ctx: &Ctx, error: rquickjs::Error) -> String {
    if !matches!(error, rquickjs::Error::Exception) {
        return error.to_string();
    }
    let caught = ctx.catch();
    if let Some(exception) = caught.as_exception() {
        let message = exception.message().unwrap_or_default();
        return match exception.stack() {
            Some(stack) if !stack.trim().is_empty() => format!("{message}\n{}", stack.trim_end()),
            _ => message,
        };
    }
    caught
        .as_string()
        .and_then(|text| text.to_string().ok())
        .unwrap_or_else(|| "uncaught exception".to_string())
}
