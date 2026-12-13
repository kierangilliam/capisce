use std::cell::RefCell;

use tree_sitter::{Language, Parser, TreeCursor};

/// Int32 slots per node; keep in sync with `resources/transforms/tree.ts`.
pub const STRIDE: usize = 11;
const NAMED: i32 = 1;
const HAS_ERROR: i32 = 2;
const MISSING: i32 = 4;
const EXTRA: i32 = 8;
const SUBTREE_END: usize = 9;

/// A grammar the server can parse. Adding a language means adding its grammar crate here
/// and a matching preset under `resources/transforms/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SyntaxLanguage {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Go,
}

impl SyntaxLanguage {
    pub const ALL: [SyntaxLanguage; 5] = [
        SyntaxLanguage::Rust,
        SyntaxLanguage::TypeScript,
        SyntaxLanguage::Tsx,
        SyntaxLanguage::JavaScript,
        SyntaxLanguage::Go,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Rust => "rust",
            Self::TypeScript => "typescript",
            Self::Tsx => "tsx",
            Self::JavaScript => "javascript",
            Self::Go => "go",
        }
    }

    /// The built-in preset (in `resources/transforms/`) files of this language get by default.
    /// A grammar without one is still available to repository scripts.
    pub fn default_preset(self) -> Option<&'static str> {
        match self {
            Self::Rust => Some("rust"),
            Self::TypeScript | Self::Tsx | Self::JavaScript => Some("typescript"),
            Self::Go => Some("go"),
        }
    }

    /// File extensions parsed with this grammar; the first is the canonical one.
    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Rust => &["rs"],
            Self::TypeScript => &["ts", "mts", "cts"],
            // JSX parses with the TSX grammar: it is a superset, and the JavaScript grammar's JSX
            // node names differ from TSX's, so one preset can handle both.
            Self::Tsx => &["tsx", "jsx"],
            Self::JavaScript => &["js", "mjs", "cjs"],
            Self::Go => &["go"],
        }
    }

    /// Accepts the language name or one of its file extensions (`"rust"` or `"rs"`).
    pub fn from_name(name: &str) -> Option<Self> {
        let name = name.trim().to_ascii_lowercase();
        Self::ALL
            .into_iter()
            .find(|language| language.name() == name || language.extensions().contains(&name.as_str()))
    }

    pub fn for_path(path: &str) -> Option<Self> {
        let extension = path.rsplit_once('.').map(|(_, extension)| extension)?;
        let extension = extension.to_ascii_lowercase();
        Self::ALL
            .into_iter()
            .find(|language| language.extensions().contains(&extension.as_str()))
    }

    pub fn grammar(self) -> Language {
        match self {
            Self::Rust => tree_sitter_rust::LANGUAGE.into(),
            Self::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Self::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Self::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
            Self::Go => tree_sitter_go::LANGUAGE.into(),
        }
    }

    pub fn kind_names(self) -> Vec<String> {
        let grammar = self.grammar();
        (0..grammar.node_kind_count() as u16)
            .map(|id| grammar.node_kind_for_id(id).unwrap_or("").to_string())
            .collect()
    }

    pub fn field_names(self) -> Vec<String> {
        let grammar = self.grammar();
        (0..=grammar.field_count() as u16)
            .map(|id| grammar.field_name_for_id(id).unwrap_or("").to_string())
            .collect()
    }
}

thread_local! {
    static PARSERS: RefCell<[Option<Parser>; SyntaxLanguage::ALL.len()]> =
        const { RefCell::new([const { None }; SyntaxLanguage::ALL.len()]) };
}

fn language_index(language: SyntaxLanguage) -> usize {
    match language {
        SyntaxLanguage::Rust => 0,
        SyntaxLanguage::TypeScript => 1,
        SyntaxLanguage::Tsx => 2,
        SyntaxLanguage::JavaScript => 3,
        SyntaxLanguage::Go => 4,
    }
}

/// Parses `source` and flattens the tree into the pre-order node table that
/// `resources/transforms/tree.ts` reads. Offsets and columns are converted to UTF-16
/// code units so they index directly into the JavaScript source string.
pub fn parse_flat(language: SyntaxLanguage, source: &str) -> Vec<i32> {
    let tree = PARSERS.with(|parsers| {
        let mut parsers = parsers.borrow_mut();
        let parser = parsers[language_index(language)].get_or_insert_with(|| {
            let mut parser = Parser::new();
            parser
                .set_language(&language.grammar())
                .expect("bundled grammar matches the tree-sitter ABI");
            parser
        });
        parser.parse(source, None)
    });
    let Some(tree) = tree else {
        return Vec::new();
    };

    let offsets = Utf16Offsets::new(source);
    let mut nodes = Vec::with_capacity(source.len().saturating_mul(4).max(256));
    let mut cursor = tree.walk();
    // Iterative pre-order walk: deeply nested sources must not overflow the stack.
    let mut open: Vec<usize> = Vec::with_capacity(64);
    loop {
        let parent = open.last().map_or(-1, |&index| index as i32);
        let index = nodes.len() / STRIDE;
        push_node(&cursor, parent, &offsets, &mut nodes);
        if cursor.goto_first_child() {
            open.push(index);
            continue;
        }
        close(&mut nodes, index);
        loop {
            if cursor.goto_next_sibling() {
                break;
            }
            if !cursor.goto_parent() {
                return nodes;
            }
            if let Some(parent) = open.pop() {
                close(&mut nodes, parent);
            }
        }
    }
}

fn close(nodes: &mut [i32], index: usize) {
    nodes[index * STRIDE + SUBTREE_END] = (nodes.len() / STRIDE) as i32;
}

fn push_node(cursor: &TreeCursor, parent: i32, offsets: &Utf16Offsets, nodes: &mut Vec<i32>) {
    let node = cursor.node();
    let start = node.start_position();
    let end = node.end_position();
    let mut flags = 0;
    if node.is_named() {
        flags |= NAMED;
    }
    if node.has_error() {
        flags |= HAS_ERROR;
    }
    if node.is_missing() {
        flags |= MISSING;
    }
    if node.is_extra() {
        flags |= EXTRA;
    }
    let field = cursor.field_id().map_or(0, |id| i32::from(id.get()));
    nodes.extend_from_slice(&[
        i32::from(node.kind_id()),
        flags,
        offsets.index(node.start_byte()),
        offsets.index(node.end_byte()),
        start.row as i32,
        offsets.column(node.start_byte(), start.column),
        end.row as i32,
        offsets.column(node.end_byte(), end.column),
        parent,
        0,
        field,
    ]);
}

/// Maps UTF-8 byte offsets to UTF-16 code-unit offsets; free for ASCII sources.
struct Utf16Offsets<'a> {
    source: &'a str,
    table: Option<Vec<i32>>,
}

impl<'a> Utf16Offsets<'a> {
    fn new(source: &'a str) -> Self {
        let table = (!source.is_ascii()).then(|| {
            let mut table = vec![0; source.len() + 1];
            let mut units = 0;
            for (byte, character) in source.char_indices() {
                for offset in 0..character.len_utf8() {
                    table[byte + offset] = units;
                }
                units += character.len_utf16() as i32;
            }
            table[source.len()] = units;
            table
        });
        Self { source, table }
    }

    fn index(&self, byte: usize) -> i32 {
        match &self.table {
            Some(table) => table[byte.min(self.source.len())],
            None => byte as i32,
        }
    }

    fn column(&self, byte: usize, byte_column: usize) -> i32 {
        match &self.table {
            Some(_) => self.index(byte) - self.index(byte.saturating_sub(byte_column)),
            None => byte_column as i32,
        }
    }
}
