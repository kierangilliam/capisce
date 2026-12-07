const KEYWORDS = new Set([
    'fn',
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

const LITERALS = new Set(['True', 'False', 'None', 'true', 'false', 'self', 'Self']);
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

        if (ch === '#' || (ch === '/' && text[index + 1] === '/')) {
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

        if (/[A-Za-z_]/.test(ch)) {
            let end = index + 1;
            while (end < text.length && /[A-Za-z0-9_]/.test(text[end] as string)) end++;
            const word = text.slice(index, end);
            const after_dot = prev_char === '.';
            const before_assign = text[end] === '=' && text[end + 1] !== '=';
            if (!after_dot && prev_keyword === 'fn') {
                out.push(span('tok-fn', word));
                prev_keyword = '';
            } else if (
                !after_dot &&
                (prev_keyword === 'class' ||
                    prev_keyword === 'enum' ||
                    prev_keyword === 'trait' ||
                    prev_keyword === 'struct')
            ) {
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

function span(class_name: string, text: string): string {
    return `<span class="${class_name}">${escape_html(text)}</span>`;
}

export function escape_html(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
