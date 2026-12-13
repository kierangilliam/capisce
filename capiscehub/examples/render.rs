//! Renders a file with the built-in transforms, for working on the presets:
//! `cargo run --example render -- <path> [flavor] [preset]`.
//! The runtime bundle is read from disk when `CAPISCE_TRANSFORM_BUNDLE` is set, so
//! `npm run build:transforms` is enough to see a change without rebuilding.

use app::services::transforms::Transform;
use app::services::transforms::sandbox::{TransformSpec, run_transform};
use serde_json::{Map, Value};

fn main() {
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("usage: render <path> [flavor] [preset]");
    let flavor = args.next();
    let preset = args.next();
    let source = std::fs::read_to_string(&path).expect("readable file");
    let name = match (preset, Transform::default_for_path(&path)) {
        (Some(preset), _) => preset,
        (None, Transform::Preset { name, .. }) => name,
        _ => panic!("no preset for {path}"),
    };
    let mut options = Map::new();
    if let Some(flavor) = flavor {
        options.insert("flavor".to_string(), Value::String(flavor));
    }
    let spec = TransformSpec {
        preset: Some(&name),
        options,
        ..TransformSpec::default()
    };
    match run_transform(&source, &path, &spec) {
        Ok(output) => match (output.rendered, output.text) {
            (Some(rendered), _) => {
                for line in rendered.lines {
                    println!("{:>4} | {}", line.source_line, line.text);
                }
            }
            (None, Some(text)) => println!("{text}"),
            _ => println!("(nothing)"),
        },
        Err(error) => eprintln!("error: {error}"),
    }
}
