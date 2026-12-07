use app::services::code_search::{self, SearchOptions};
use flate2::Compression;
use flate2::write::GzEncoder;
use laravel::http::client;
use laravel::testing::prelude::*;
use serde_json::json;

const SHA: &str = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";

fn tarball(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for (path, contents) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(contents.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, format!("acme-demo-abcdef/{path}"), *contents)
            .unwrap();
    }
    builder.into_inner().unwrap().finish().unwrap()
}

fn demo_tarball() -> Vec<u8> {
    tarball(&[
        ("src/lib.rs", b"pub fn answer() -> u32 {\n    42\n}\n// Answer docs\n"),
        ("src/main.rs", b"fn main() {\n    println!(\"{}\", app::answer());\n}\n"),
        ("README.md", b"# Demo\nThe answer is here.\n"),
        ("assets/logo.png", b"\x89PNG\0\0answer"),
    ])
}

fn fake_github(name: &str) -> client::HttpFake {
    client::fake()
        .with(
            &format!("api.github.com/repos/acme/{name}/tarball/{SHA}"),
            client::response().body(demo_tarball()),
        )
        .with(
            &format!("api.github.com/repos/acme/{name}/git/ref/heads/feature"),
            json!({ "object": { "sha": SHA } }),
        )
        .with(
            &format!("api.github.com/repos/acme/{name}"),
            json!({
                "default_branch": "main",
                "description": null,
                "private": false,
                "html_url": format!("https://github.com/acme/{name}")
            }),
        )
}

#[laravel::test]
async fn searches_every_text_file_of_a_branch_grouped_by_file(app: Application) {
    let _http = fake_github("search-branch");

    let body = app
        .get("/api/github/acme/search-branch/search?git_ref=feature&query=answer")
        .await
        .assert_ok()
        .json();

    assert_eq!(body["sha"], SHA);
    assert_eq!(
        body["results"],
        json!({
            "match_count": 4,
            "truncated": false,
            "files": [
                {
                    "path": "README.md",
                    "matches": [{ "line": 2, "preview": "The answer is here.", "ranges": [[4, 10]] }]
                },
                {
                    "path": "src/lib.rs",
                    "matches": [
                        { "line": 1, "preview": "pub fn answer() -> u32 {", "ranges": [[7, 13]] },
                        { "line": 4, "preview": "// Answer docs", "ranges": [[3, 9]] }
                    ]
                },
                {
                    "path": "src/main.rs",
                    "matches": [{ "line": 2, "preview": "println!(\"{}\", app::answer());", "ranges": [[20, 26]] }]
                }
            ]
        })
    );
}

#[laravel::test]
async fn honours_case_sensitivity_regex_and_globs(app: Application) {
    let _http = fake_github("search-options");
    let base = format!("/api/github/acme/search-options/search?git_ref={SHA}");

    let body = app
        .get(format!("{base}&query=Answer&case_sensitive=true"))
        .await
        .assert_ok()
        .json();
    assert_eq!(body["results"]["match_count"], 1);
    assert_eq!(body["results"]["files"][0]["path"], "src/lib.rs");

    let body = app
        .get(format!("{base}&query=fn%20%5Cw%2B%5C(&regex=true&exclude=main.rs"))
        .await
        .assert_ok()
        .json();
    assert_eq!(body["results"]["match_count"], 1);
    assert_eq!(body["results"]["files"][0]["matches"][0]["ranges"], json!([[4, 14]]));

    let body = app
        .get(format!("{base}&query=answer&include=src"))
        .await
        .assert_ok()
        .json();
    let paths: Vec<&str> = body["results"]["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| file["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, ["src/lib.rs", "src/main.rs"]);

    app.get(format!("{base}&query=fn(&regex=true"))
        .await
        .assert_status(422);
    app.get(format!("{base}&query=")).await.assert_status(400);
}

#[test]
fn previews_long_lines_around_the_match_in_utf16_offsets() {
    let line = format!("{}é needle", "x".repeat(200));
    let snapshot = code_search::snapshot_from_tarball(&tarball(&[("a.txt", line.as_bytes())])).unwrap();
    let results = code_search::search(
        &snapshot,
        &SearchOptions {
            query: "needle".to_string(),
            ..SearchOptions::default()
        },
    )
    .unwrap();

    let found = &results.files[0].matches[0];
    assert_eq!(found.preview, format!("{}é needle", "x".repeat(58)));
    assert_eq!(found.ranges, vec![(60, 66)]);
}

#[test]
fn caps_the_number_of_matches() {
    let text = "hit\n".repeat(code_search::MAX_MATCHES + 10);
    let snapshot = code_search::snapshot_from_tarball(&tarball(&[("a.txt", text.as_bytes())])).unwrap();
    let results = code_search::search(
        &snapshot,
        &SearchOptions {
            query: "hit".to_string(),
            ..SearchOptions::default()
        },
    )
    .unwrap();

    assert_eq!(results.match_count, code_search::MAX_MATCHES);
    assert!(results.truncated);
}
