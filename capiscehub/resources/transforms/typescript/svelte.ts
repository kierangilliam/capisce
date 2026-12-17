// Svelte components have no grammar of their own. Each <script> is parsed as TypeScript and
// rendered like a .ts file between its own tags; the markup and <style> stay as written, except
// that template tags (`{#if}`, `{#each}`, `{@const}`, `{expr}`) have their expressions written in
// the flavor and `class` attributes and `class:` directives are left out as styling noise.

import { F, use_flavor } from '../flavor';
import type { Node } from '../tree';
import type { PrintedLine, RenderedFile, RenderedItem } from '../types';
import {
    type Names,
    names_in,
    render_expression_statement,
    render_expression_text,
    render_pattern_text,
    render_typescript,
    type TypeScriptSettings,
} from './render_typescript';

type Parse = (source: string) => Node;
/** What template expressions are rendered with; `scope` holds the names the scripts declare. */
type Template = {
    settings: TypeScriptSettings;
    parse: Parse;
    scope: Names;
    expr_cache: Map<string, string | null>;
    pattern_cache: Map<string, string>;
};
type Block = {
    kind: 'script' | 'style';
    start: number;
    end: number;
    content_start: number;
    content_end: number;
    attributes: string;
};

const BLOCK = /<(script|style)(\s[^>]*)?>([\s\S]*?)<\/\1\s*>/g;

export function render_svelte(source: string, settings: TypeScriptSettings, parse: Parse): RenderedFile {
    const lines: PrintedLine[] = [];
    const items: RenderedItem[] = [];
    const uses: RenderedFile['uses'] = { names: {}, globs: [] };
    const push_section = (section: PrintedLine[]) => {
        const trimmed = trim_blank(section);
        if (trimmed.length === 0) return;
        if (lines.length > 0) lines.push(blank(trimmed[0]?.source_line ?? 0));
        lines.push(...trimmed);
    };

    use_flavor(settings.options.flavor);
    const found = blocks(source);
    const scripts = new Map<Block, Node>();
    const script_names = new Map<Block, Names>();
    const scope: Names = { values: new Set(), functions: new Set() };
    for (const block of found) {
        if (block.kind !== 'script') continue;
        const root = parse_script(source, block, parse);
        scripts.set(block, root);
        const names = names_in(root);
        script_names.set(block, names);
        for (const name of names.values) scope.values.add(name);
        for (const name of names.functions) scope.functions.add(name);
    }

    // Collect markup segments once so we can batch-parse all unique template expressions in a single tree-sitter call.
    const markup_ranges: [number, number][] = [];
    let scan_cursor = 0;
    for (const block of found) {
        markup_ranges.push([scan_cursor, block.start]);
        scan_cursor = block.end;
    }
    markup_ranges.push([scan_cursor, source.length]);

    const expr_codes = new Set<string>();
    const pattern_codes = new Set<string>();
    for (const [from, to] of markup_ranges) {
        collect_markup_codes(source, from, to, expr_codes, pattern_codes);
    }

    const template: Template = {
        settings,
        parse,
        scope,
        expr_cache: new Map(),
        pattern_cache: new Map(),
    };
    if (expr_codes.size > 0) {
        batch_render_expressions(Array.from(expr_codes), template);
    }
    if (pattern_codes.size > 0) {
        batch_render_patterns(Array.from(pattern_codes), template);
    }
    // Restore flavor in case any fallback touched it.
    use_flavor(settings.options.flavor);

    let cursor = 0;
    for (const block of found) {
        push_section(markup_lines(source, cursor, block.start, template));
        const root = scripts.get(block);
        if (!root) {
            push_section(verbatim_lines(source, block.start, block.end));
        } else {
            const rendered = render_typescript(root, settings, script_names.get(block));
            const offset = items.length;
            items.push(
                ...rendered.items.map((item) => ({
                    ...item,
                    id: item.id + offset,
                    parent: item.parent === null ? null : item.parent + offset,
                })),
            );
            Object.assign(uses.names, rendered.uses.names);
            uses.globs.push(...rendered.uses.globs);
            const script_lines = rendered.lines.map((printed) => ({
                ...printed,
                item: printed.item === null ? null : printed.item + offset,
            }));
            const at = line_of(source, block.start);
            const open_tag = source.slice(block.start, block.content_start).replace(/\s+/g, ' ');
            script_lines.unshift({ text: open_tag, source_line: at, refs: [], item: null });
            script_lines.push({
                text: '</script>',
                source_line: line_of(source, block.content_end),
                refs: [],
                item: null,
            });
            if (/\b(context\s*=\s*["']module["']|module)\b/.test(block.attributes)) {
                script_lines.unshift({
                    text: F.comment('module script: runs once, shared by every instance'),
                    source_line: at,
                    refs: [],
                    item: null,
                });
            }
            push_section(script_lines);
        }
        cursor = block.end;
    }
    push_section(markup_lines(source, cursor, source.length, template));
    return { lines, items, uses };
}

function blocks(source: string): Block[] {
    const found: Block[] = [];
    for (const match of source.matchAll(BLOCK)) {
        const start = match.index ?? 0;
        const open_length = match[0].indexOf('>') + 1;
        const content = match[3] ?? '';
        found.push({
            kind: match[1] === 'style' ? 'style' : 'script',
            start,
            end: start + match[0].length,
            content_start: start + open_length,
            content_end: start + open_length + content.length,
            attributes: match[2] ?? '',
        });
    }
    return found;
}

/**
 * Parses the script with leading newlines and spaces matching `block.content_start`'s row and column,
 * so every node's row and column matches the `.svelte` file without feeding trailing markup/styles to tree-sitter.
 */
function parse_script(source: string, block: Block, parse: Parse): Node {
    let newlines = 0;
    let last_nl = -1;
    for (let i = 0; i < block.content_start; i++) {
        if (source.charCodeAt(i) === 10) {
            newlines++;
            last_nl = i;
        }
    }
    const col = block.content_start - (last_nl + 1);
    const prefix = '\n'.repeat(newlines) + ' '.repeat(col);
    return parse(prefix + source.slice(block.content_start, block.content_end));
}

function line_of(source: string, offset: number): number {
    let line = 1;
    for (let index = 0; index < offset; index++) if (source.charCodeAt(index) === 10) line++;
    return line;
}

function blank(source_line: number): PrintedLine {
    return { text: '', source_line, refs: [], item: null };
}

function trim_blank(lines: PrintedLine[]): PrintedLine[] {
    let start = 0;
    let end = lines.length;
    while (start < end && lines[start]?.text.trim() === '') start++;
    while (end > start && lines[end - 1]?.text.trim() === '') end--;
    const kept: PrintedLine[] = [];
    for (let i = start; i < end; i++) {
        const printed = lines[i] as PrintedLine;
        const is_empty = printed.text.trim() === '';
        if (is_empty && kept.length > 0 && (kept[kept.length - 1] as PrintedLine).text.trim() === '') continue;
        kept.push(is_empty ? { ...printed, text: '' } : printed);
    }
    return kept;
}

function source_lines(source: string, from: number, to: number): { text: string; line: number }[] {
    const first = line_of(source, from);
    return source
        .slice(from, to)
        .split('\n')
        .map((text, index) => ({ text: text.trimEnd(), line: first + index }));
}

function verbatim_lines(source: string, from: number, to: number): PrintedLine[] {
    return source_lines(source, from, to).map(({ text, line }) => ({ text, source_line: line, refs: [], item: null }));
}

function markup_lines(source: string, from: number, to: number, template: Template): PrintedLine[] {
    return source_lines(source, from, to).flatMap(({ text, line }) => {
        const shown = without_classes(text);
        if (shown.trim() === '' && text.trim() !== '') return [];
        return [{ text: template_line(shown, template), source_line: line, refs: [], item: null }];
    });
}

const ATTRIBUTE_VALUE = String.raw`(?:"[^"]*"|'[^']*'|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})`;
/** `class="..."`, `class={...}`, `class:active={...}` and `class:active`, with the space before them. */
const CLASS_ATTRIBUTE = new RegExp(
    String.raw`\s+class(?::[\w-]+(?:=${ATTRIBUTE_VALUE})?|=${ATTRIBUTE_VALUE})(?=[\s/>]|$)`,
    'g',
);

function without_classes(text: string): string {
    return text.indexOf('class') === -1 ? text : text.replace(CLASS_ATTRIBUTE, '');
}

const TAG = /^([#:/@]?)(\w*)(\s*)([\s\S]*)$/;

function collect_markup_codes(
    source: string,
    from: number,
    to: number,
    exprs: Set<string>,
    patterns: Set<string>,
): void {
    const chunk = source.slice(from, to);
    if (chunk.indexOf('{') === -1) return;
    const raw_lines = chunk.split('\n');
    for (let i = 0; i < raw_lines.length; i++) {
        const text = without_classes((raw_lines[i] as string).trimEnd());
        if (text.indexOf('{') === -1) continue;
        for (const [start, end] of brace_groups(text)) {
            collect_tag_codes(text.slice(start + 1, end), exprs, patterns);
        }
    }
}

function collect_tag_codes(inner: string, exprs: Set<string>, patterns: Set<string>): void {
    const [, sigil = '', keyword = '', , rest = ''] = TAG.exec(inner) ?? [];
    if (sigil === '') {
        if (inner.trim() === '' || inner.trimStart().startsWith('...')) return;
        exprs.add(inner);
        return;
    }
    switch (`${sigil}${keyword}`) {
        case '#if':
        case '#key':
        case '#await':
        case '@html':
        case '@render':
            exprs.add(rest);
            return;
        case ':else':
            if (rest.startsWith('if ')) exprs.add(rest.slice(3));
            return;
        case ':then':
        case ':catch':
            if (rest) patterns.add(rest);
            return;
        case '#each':
            collect_each_codes(rest, exprs, patterns);
            return;
        case '@const': {
            const equals = rest.indexOf('=');
            if (equals < 0) return;
            patterns.add(rest.slice(0, equals).trim());
            exprs.add(rest.slice(equals + 1).trim());
            return;
        }
    }
}

function collect_each_codes(rest: string, exprs: Set<string>, patterns: Set<string>): void {
    const as_index = rest.lastIndexOf(' as ');
    if (as_index < 0) {
        exprs.add(rest);
        return;
    }
    exprs.add(rest.slice(0, as_index).trim());
    let binding = rest.slice(as_index + 4).trim();
    const key_match = /\s*\(([\s\S]*)\)$/.exec(binding);
    if (key_match && !/^[[{]/.test(binding.slice(key_match.index).trim()) && key_match.index > 0) {
        exprs.add(key_match[1] ?? '');
        binding = binding.slice(0, key_match.index).trim();
    }
    const comma = top_level_comma(binding);
    const item = comma < 0 ? binding : binding.slice(0, comma).trim();
    patterns.add(item);
}

function batch_render_expressions(codes: string[], template: Template): void {
    if (codes.length === 0) return;
    if (codes.length === 1) {
        const code = codes[0] as string;
        template.expr_cache.set(
            code,
            render_expression_text(template.parse(`(${code});`), template.settings, template.scope),
        );
        return;
    }
    const parts: string[] = [];
    for (let i = 0; i < codes.length; i++) parts.push(`(${codes[i]});`);
    const root = template.parse(parts.join('\n'));
    if (!root.hasError) {
        const children = root.namedChildren;
        if (children.length === codes.length) {
            let all_expr = true;
            for (let i = 0; i < children.length; i++) {
                if ((children[i] as Node).type !== 'expression_statement') {
                    all_expr = false;
                    break;
                }
            }
            if (all_expr) {
                for (let i = 0; i < children.length; i++) {
                    const rendered = render_expression_statement(
                        children[i] as Node,
                        template.settings,
                        template.scope,
                    );
                    template.expr_cache.set(codes[i] as string, rendered);
                }
                return;
            }
        }
    }
    const mid = codes.length >> 1;
    batch_render_expressions(codes.slice(0, mid), template);
    batch_render_expressions(codes.slice(mid), template);
}

function batch_render_patterns(codes: string[], template: Template): void {
    if (codes.length === 0) return;
    if (codes.length === 1) {
        const code = codes[0] as string;
        template.pattern_cache.set(code, render_single_pattern(code, template));
        return;
    }
    const parts: string[] = [];
    for (let i = 0; i < codes.length; i++) parts.push(`for (const ${codes[i]} of __items) {}`);
    const root = template.parse(parts.join('\n'));
    if (!root.hasError) {
        const children = root.namedChildren;
        if (children.length === codes.length) {
            let all_ok = true;
            for (let i = 0; i < children.length; i++) {
                if ((children[i] as Node).type !== 'for_in_statement') {
                    all_ok = false;
                    break;
                }
            }
            if (all_ok) {
                for (let i = 0; i < children.length; i++) {
                    const left = (children[i] as Node).childForFieldName('left');
                    const code = codes[i] as string;
                    template.pattern_cache.set(code, left ? render_pattern_text(left, template.settings) : code);
                }
                return;
            }
        }
    }
    const mid = codes.length >> 1;
    batch_render_patterns(codes.slice(0, mid), template);
    batch_render_patterns(codes.slice(mid), template);
}

function render_single_pattern(code: string, template: Template): string {
    const root = template.parse(`for (const ${code} of __items) {}`);
    const left = root.firstDescendantOfType('for_in_statement')?.childForFieldName('left');
    if (root.hasError || !left) return code;
    return render_pattern_text(left, template.settings);
}

/** Every `{...}` that opens and closes on the line has its expression written in the flavor. */
function template_line(text: string, template: Template): string {
    if (text.indexOf('{') === -1) return text;
    let result = '';
    let cursor = 0;
    for (const [start, end] of brace_groups(text)) {
        result += text.slice(cursor, start) + template_tag(text.slice(start + 1, end), template);
        cursor = end + 1;
    }
    return cursor === 0 ? text : result + text.slice(cursor);
}

function template_tag(inner: string, template: Template): string {
    const original = `{${inner}}`;
    const [, sigil = '', keyword = '', , rest = ''] = TAG.exec(inner) ?? [];
    const expression = (code: string) => expression_text(code, template) ?? code;
    const tag = (body: string) => `{${sigil}${keyword}${body ? ' ' + body : ''}}`;
    if (sigil === '') {
        if (inner.trim() === '' || inner.trimStart().startsWith('...')) return original;
        const rendered = expression_text(inner, template);
        return rendered === null ? original : `{${rendered}}`;
    }
    switch (`${sigil}${keyword}`) {
        case '#if':
        case '#key':
        case '#await':
        case '@html':
        case '@render':
            return tag(expression(rest));
        case ':else':
            return rest.startsWith('if ') ? tag(`if ${expression(rest.slice(3))}`) : original;
        case ':then':
        case ':catch':
            return rest ? tag(pattern(rest, template)) : original;
        case '#each':
            return tag(each_body(rest, template, expression));
        case '@const': {
            const equals = rest.indexOf('=');
            if (equals < 0) return original;
            const name = pattern(rest.slice(0, equals).trim(), template);
            return tag(`${name} = ${expression(rest.slice(equals + 1).trim())}`);
        }
        default:
            return original;
    }
}

/** `[open, close]` offsets of the outermost brace pairs on a line, skipping quoted text inside them. */
function brace_groups(text: string): [number, number][] {
    const groups: [number, number][] = [];
    let depth = 0;
    let start = -1;
    let quote = '';
    for (let index = 0; index < text.length; index++) {
        const char = text[index] as string;
        if (depth > 0 && quote) {
            if (char === '\\') index++;
            else if (char === quote) quote = '';
            continue;
        }
        if (depth > 0 && (char === "'" || char === '"' || char === '`')) quote = char;
        else if (char === '{') {
            if (depth++ === 0) start = index;
        } else if (char === '}' && depth > 0 && --depth === 0) {
            groups.push([start, index]);
        }
    }
    return groups;
}

function expression_text(code: string, template: Template): string | null {
    if (template.expr_cache.has(code)) return template.expr_cache.get(code) ?? null;
    const rendered = render_expression_text(template.parse(`(${code});`), template.settings, template.scope);
    template.expr_cache.set(code, rendered);
    return rendered;
}

function each_body(rest: string, template: Template, expression: (code: string) => string): string {
    const as_index = rest.lastIndexOf(' as ');
    if (as_index < 0) return expression(rest);
    const iterable = expression(rest.slice(0, as_index).trim());
    let binding = rest.slice(as_index + 4).trim();
    let key = '';
    const key_match = /\s*\(([\s\S]*)\)$/.exec(binding);
    if (key_match && !/^[[{]/.test(binding.slice(key_match.index).trim()) && key_match.index > 0) {
        key = ` (${expression(key_match[1] ?? '')})`;
        binding = binding.slice(0, key_match.index).trim();
    }
    const comma = top_level_comma(binding);
    const index = comma < 0 ? '' : `, ${F.variable(binding.slice(comma + 1).trim())}`;
    const item = comma < 0 ? binding : binding.slice(0, comma).trim();
    return `${iterable} as ${pattern(item, template)}${index}${key}`;
}

function pattern(code: string, template: Template): string {
    const cached = template.pattern_cache.get(code);
    if (cached !== undefined) return cached;
    const rendered = render_single_pattern(code, template);
    template.pattern_cache.set(code, rendered);
    return rendered;
}

function top_level_comma(text: string): number {
    let depth = 0;
    for (let index = 0; index < text.length; index++) {
        const char = text[index] as string;
        if ('([{'.includes(char)) depth++;
        else if (')]}'.includes(char)) depth--;
        else if (char === ',' && depth === 0) return index;
    }
    return -1;
}
