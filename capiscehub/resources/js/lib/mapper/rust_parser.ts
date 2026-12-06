import { Language, Parser, type Node } from 'web-tree-sitter';
import treeSitterWasm from 'web-tree-sitter/web-tree-sitter.wasm?url';
import rustWasm from 'tree-sitter-rust/tree-sitter-rust.wasm?url';

let rust_parser: Parser | undefined;
let loading: Promise<void> | null = null;

export async function load_rust_parser(): Promise<void> {
    if (rust_parser) return;
    if (!loading) {
        loading = (async () => {
            await Parser.init({ locateFile: () => treeSitterWasm });
            const parser = new Parser();
            parser.setLanguage(await Language.load(rustWasm));
            rust_parser = parser;
        })();
    }
    await loading;
}

export function parse_rust(source: string): Node {
    if (!rust_parser) throw new Error('Call load_rust_parser() before parsing Rust');
    const tree = rust_parser.parse(source);
    if (!tree) throw new Error('tree-sitter could not parse the Rust source');
    return tree.rootNode;
}
