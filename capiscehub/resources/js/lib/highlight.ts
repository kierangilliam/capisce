// Covers every pseudocode flavor (Python-, TypeScript- and PHP-like) plus the Rust it is read beside.
const KEYWORDS = new Set([
    'fn',
    'def',
    'function',
    'func',
    'package',
    'import',
    'from',
    'range',
    'select',
    'chan',
    'yield',
    'elseif',
    'implements',
    'abstract',
    'final',
    'do',
    'var',
    'void',
    'with',
    'lambda',
    'foreach',
    'throw',
    'new',
    'switch',
    'default',
    'try',
    'catch',
    'finally',
    'except',
    'export',
    'interface',
    'namespace',
    'extends',
    'static',
    'public',
    'private',
    'protected',
    'readonly',
    'instanceof',
    'typeof',
    'of',
    'echo',
    'defer',
    'go',
    'async',
    'await',
    'class',
    'enum',
    'trait',
    'impl',
    'pub',
    'mod',
    'for',
    'in',
    'if',
    'elif',
    'else',
    'match',
    'case',
    'while',
    'return',
    'raise',
    'pass',
    'break',
    'continue',
    'let',
    'const',
    'mut',
    'use',
    'struct',
    'type',
    'and',
    'or',
    'not',
    'is',
    'as',
    'assert',
    'where',
]);

const LITERALS = new Set([
    'True',
    'False',
    'None',
    'true',
    'false',
    'self',
    'Self',
    'null',
    'nil',
    'undefined',
    'this',
    '$this',
]);
const FUNCTION_KEYWORDS = new Set(['fn', 'def', 'function', 'func']);
const TYPE_KEYWORDS = new Set(['class', 'enum', 'trait', 'struct', 'interface']);
const BUILTIN_TYPES = new Set([
    'str',
    'int',
    'float',
    'bool',
    'list',
    'dict',
    'set',
    'tuple',
    'String',
    'Option',
    'Result',
    'Vec',
]);

export function highlight_line(text: string): string {
    const out: string[] = [];
    let index = 0;
    let prev_keyword = '';
    let prev_char = '';

    while (index < text.length) {
        const ch = text[index] as string;

        // `# note` and Rust's `#[attr]` are comments; `#field` (a private field) is not.
        if ((ch === '#' && /^[\s[!]?$/.test(text[index + 1] ?? '')) || (ch === '/' && text[index + 1] === '/')) {
            out.push(span('tok-comment', text.slice(index)));
            break;
        }

        if (ch === '@' && /[A-Za-z_]/.test(text[index + 1] ?? '')) {
            let end = index + 1;
            while (end < text.length && /[A-Za-z0-9_.]/.test(text[end] as string)) end++;
            out.push(span('tok-meta', text.slice(index, end)));
            index = end;
            prev_keyword = '';
            prev_char = '';
            continue;
        }

        if (ch === '`') {
            const end = template_end(text, index);
            out.push(highlight_template(text.slice(index, end)));
            index = end;
            prev_keyword = '';
            prev_char = ch;
            continue;
        }

        if (ch === '"' || ch === "'") {
            let end = index + 1;
            while (end < text.length) {
                if (text[end] === '\\' && end + 1 < text.length) {
                    end += 2;
                    continue;
                }
                if (text[end] === ch) {
                    end++;
                    break;
                }
                end++;
            }
            out.push(span('tok-string', text.slice(index, end)));
            index = end;
            prev_keyword = '';
            prev_char = ch;
            continue;
        }

        if (/[0-9]/.test(ch)) {
            let end = index + 1;
            while (end < text.length && /[0-9a-fA-FxXoObB._]/.test(text[end] as string)) end++;
            out.push(span('tok-number', text.slice(index, end)));
            index = end;
            prev_keyword = '';
            prev_char = '0';
            continue;
        }

        if (/[A-Za-z_]/.test(ch) || (ch === '$' && /[A-Za-z_]/.test(text[index + 1] ?? ''))) {
            let end = index + 1;
            while (end < text.length && /[A-Za-z0-9_]/.test(text[end] as string)) end++;
            const word = text.slice(index, end);
            if (word.startsWith('$') && word !== '$this') {
                out.push(span('tok-variable', word));
                index = end;
                prev_keyword = '';
                prev_char = 'a';
                continue;
            }
            const after_dot = prev_char === '.';
            const before_assign = text[end] === '=' && text[end + 1] !== '=';
            if (!after_dot && FUNCTION_KEYWORDS.has(prev_keyword)) {
                out.push(span('tok-fn', word));
                prev_keyword = '';
            } else if (!after_dot && TYPE_KEYWORDS.has(prev_keyword)) {
                out.push(span('tok-class', word));
                prev_keyword = '';
            } else if (!after_dot && !before_assign && KEYWORDS.has(word)) {
                out.push(span('tok-keyword', word));
                prev_keyword = word;
            } else if (!after_dot && !before_assign && LITERALS.has(word)) {
                out.push(span('tok-literal', word));
                prev_keyword = '';
            } else if (!after_dot && !before_assign && BUILTIN_TYPES.has(word)) {
                out.push(span('tok-type', word));
                prev_keyword = '';
            } else {
                out.push(escape_html(word));
                prev_keyword = '';
            }
            index = end;
            prev_char = 'a';
            continue;
        }

        if (ch === ':' && text[index + 1] === ':') {
            out.push(span('tok-path-sep', '::'));
            index += 2;
            prev_keyword = '';
            prev_char = ':';
            continue;
        }

        if ((ch === '=' && text[index + 1] === '>') || (ch === '-' && text[index + 1] === '>')) {
            out.push(span('tok-operator', text.slice(index, index + 2)));
            index += 2;
            prev_keyword = '';
            prev_char = '>';
            continue;
        }

        out.push(escape_html(ch));
        if (!/\s/.test(ch)) {
            prev_keyword = '';
            prev_char = ch;
        }
        index++;
    }

    return out.join('');
}

/** Where a template literal starting at `start` ends, skipping over `${...}` (which may hold strings). */
function template_end(text: string, start: number): number {
    let index = start + 1;
    while (index < text.length) {
        const ch = text[index];
        if (ch === '\\') index += 2;
        else if (ch === '`') return index + 1;
        else if (ch === '$' && text[index + 1] === '{') index = interpolation_end(text, index + 2);
        else index++;
    }
    return text.length;
}

/** The index just past the `}` closing an interpolation whose body starts at `start`. */
function interpolation_end(text: string, start: number): number {
    let depth = 1;
    let index = start;
    while (index < text.length) {
        const ch = text[index];
        if (ch === '`') {
            index = template_end(text, index);
            continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) return index + 1;
        index++;
    }
    return text.length;
}

/** A template literal: the text reads as a string, `${...}` as code. */
function highlight_template(literal: string): string {
    const out: string[] = [];
    let chunk_start = 0;
    let index = 1;
    while (index < literal.length) {
        const ch = literal[index];
        if (ch === '\\') {
            index += 2;
        } else if (ch === '$' && literal[index + 1] === '{') {
            if (index > chunk_start) out.push(span('tok-string', literal.slice(chunk_start, index)));
            const end = interpolation_end(literal, index + 2);
            const closed = literal[end - 1] === '}';
            out.push(span('tok-operator', '${'));
            out.push(highlight_line(literal.slice(index + 2, closed ? end - 1 : end)));
            if (closed) out.push(span('tok-operator', '}'));
            index = chunk_start = end;
        } else {
            index++;
        }
    }
    if (chunk_start < literal.length) out.push(span('tok-string', literal.slice(chunk_start)));
    return out.join('');
}

function span(class_name: string, text: string): string {
    return `<span class="${class_name}">${escape_html(text)}</span>`;
}

export function escape_html(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
