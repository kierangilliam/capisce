// Svelte components have no grammar of their own. Each <script> is parsed as TypeScript and
// rendered like a .ts file; the markup and <style> stay as written, except that template tags
// (`{#if}`, `{#each}`, `{@const}`, `{expr}`) have their expressions written in the flavor.

import { F, use_flavor } from '../flavor';
import type { Node } from '../tree';
import type { PrintedLine, RenderedFile, RenderedItem } from '../types';
import {
    type Names,
    names_in,
    render_expression_text,
    render_pattern_text,
    render_typescript,
    type TypeScriptSettings,
} from './render_typescript';

type Parse = (source: string) => Node;
/** What template expressions are rendered with; `scope` holds the names the scripts declare. */
type Template = { settings: TypeScriptSettings; parse: Parse; scope: Names };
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
    const scripts = new Map(
        found.filter((block) => block.kind === 'script').map((block) => [block, parse_script(source, block, parse)]),
    );
    const scope: Names = { values: new Set(), functions: new Set() };
    for (const root of scripts.values()) {
        const names = names_in(root);
        for (const name of names.values) scope.values.add(name);
        for (const name of names.functions) scope.functions.add(name);
    }
    const template: Template = { settings, parse, scope };

    let cursor = 0;
    for (const block of found) {
        push_section(markup_lines(source, cursor, block.start, template));
        const root = scripts.get(block);
        if (!root) {
            push_section(verbatim_lines(source, block.start, block.end));
        } else {
            const rendered = render_typescript(root, settings);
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
            if (/\b(context\s*=\s*["']module["']|module)\b/.test(block.attributes)) {
                const at = line_of(source, block.start);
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

/** Parses the script with everything else blanked out, so rows and columns match the .svelte file. */
function parse_script(source: string, block: Block, parse: Parse): Node {
    const blanked =
        blank_out(source.slice(0, block.content_start)) +
        source.slice(block.content_start, block.content_end) +
        blank_out(source.slice(block.content_end));
    return parse(blanked);
}

function blank_out(text: string): string {
    return text.replace(/[^\n]/g, ' ');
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
    for (const printed of lines.slice(start, end)) {
        if (printed.text.trim() === '' && kept.at(-1)?.text.trim() === '') continue;
        kept.push(printed.text.trim() === '' ? { ...printed, text: '' } : printed);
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
    return source_lines(source, from, to).map(({ text, line }) => ({
        text: template_line(text, template),
        source_line: line,
        refs: [],
        item: null,
    }));
}

const TAG = /^([#:/@]?)(\w*)(\s*)([\s\S]*)$/;

/** Every `{...}` that opens and closes on the line has its expression written in the flavor. */
function template_line(text: string, template: Template): string {
    let result = '';
    let cursor = 0;
    for (const [start, end] of brace_groups(text)) {
        result += text.slice(cursor, start) + template_tag(text.slice(start + 1, end), template);
        cursor = end + 1;
    }
    return result + text.slice(cursor);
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
    return render_expression_text(template.parse(`(${code});`), template.settings, template.scope);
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
    const root = template.parse(`for (const ${code} of __items) {}`);
    const left = root.descendantsOfType('for_in_statement')[0]?.childForFieldName('left');
    if (root.hasError || !left) return code;
    return render_pattern_text(left, template.settings);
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
