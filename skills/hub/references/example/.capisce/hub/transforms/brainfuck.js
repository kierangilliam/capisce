// An example Capisce Hub transform: Brainfuck read as Python-like pseudocode.
//
// Capisce Hub runs this script on the server for every file the rule in
// ../config.toml matches. Brainfuck has no tree-sitter grammar, so `tree` is
// null and the script reads `source` itself. Each output line names the source
// line it came from (`source_line`), which is what lets Capisce Hub link the
// pseudocode back to the code and line up comments.
//
// Copy this to start your own transform. A script for a language Capisce Hub
// already parses (Rust, Go, TypeScript...) usually extends a preset instead and
// overrides a few node handlers: see "Writing a script" in the Capisce Hub docs.

const COMMANDS = '+-<>[].,';

// The reader picks a flavor in Capisce Hub; write the few lines that differ in each.
const FLAVORS = {
    python: {
        setup: ['tape = [0] * 30000', 'p = 0'],
        add: (n) => (n > 0 ? `tape[p] += ${n}` : `tape[p] -= ${-n}`),
        move: (n) => (n > 0 ? `p += ${n}` : `p -= ${-n}`),
        clear: 'tape[p] = 0',
        loop: 'while tape[p]:',
        end: null,
        print: 'print(chr(tape[p]), end="")',
        read: 'tape[p] = ord(read_char())',
        comment: (text) => `# ${text}`,
        pass: 'pass',
    },
    typescript: {
        setup: ['const tape = new Array(30000).fill(0)', 'let p = 0'],
        add: (n) => (n > 0 ? `tape[p] += ${n}` : `tape[p] -= ${-n}`),
        move: (n) => (n > 0 ? `p += ${n}` : `p -= ${-n}`),
        clear: 'tape[p] = 0',
        loop: 'while (tape[p]) {',
        end: '}',
        print: 'print(String.fromCharCode(tape[p]))',
        read: 'tape[p] = read_char().charCodeAt(0)',
        comment: (text) => `// ${text}`,
        pass: null,
    },
    php: {
        setup: ['$tape = array_fill(0, 30000, 0);', '$p = 0;'],
        add: (n) => (n > 0 ? `$tape[$p] += ${n};` : `$tape[$p] -= ${-n};`),
        move: (n) => (n > 0 ? `$p += ${n};` : `$p -= ${-n};`),
        clear: '$tape[$p] = 0;',
        loop: 'while ($tape[$p]) {',
        end: '}',
        print: 'echo chr($tape[$p]);',
        read: '$tape[$p] = ord(read_char());',
        comment: (text) => `// ${text}`,
        pass: null,
    },
};

/** The commands of the program, with the 1-based line each starts on. */
function tokens(source) {
    const out = [];
    source.split('\n').forEach((text, index) => {
        for (const char of text) if (COMMANDS.includes(char)) out.push({ char, line: index + 1 });
    });
    return out;
}

/** Text on a line that holds no commands: Brainfuck's comments. */
function comment_lines(source) {
    const out = new Map();
    source.split('\n').forEach((text, index) => {
        const trimmed = text.trim();
        if (trimmed && ![...trimmed].some((char) => COMMANDS.includes(char))) out.set(index + 1, trimmed);
    });
    return out;
}

capisce.definePlugin({
    transform(_tree, source, ctx) {
        const F = FLAVORS[ctx.options.flavor] ?? FLAVORS.python;
        const lines = [];
        let depth = 0;
        const emit = (text, source_line) => lines.push({ text: '    '.repeat(depth) + text, source_line });

        F.setup.forEach((text) => emit(text, 0));
        emit('', 0);

        const comments = comment_lines(source);
        const ops = tokens(source);
        let next_comment_line = 1;
        const flush_comments_before = (line) => {
            for (; next_comment_line < line; next_comment_line++) {
                const text = comments.get(next_comment_line);
                if (text) emit(F.comment(text), next_comment_line);
            }
        };
        const loop_bodies = [];

        for (let i = 0; i < ops.length; ) {
            const { char, line } = ops[i];
            flush_comments_before(line);

            // `[-]` (or `[+]`) empties the cell: say so instead of showing a loop.
            if (char === '[' && ops[i + 2]?.char === ']' && '+-'.includes(ops[i + 1]?.char)) {
                emit(F.clear, line);
                i += 3;
                continue;
            }
            // Runs of + - and > < collapse into one addition or move.
            if ('+-<>'.includes(char)) {
                const pointer = '<>'.includes(char);
                let n = 0;
                while (i < ops.length && (pointer ? '<>' : '+-').includes(ops[i].char)) {
                    n += ops[i].char === '+' || ops[i].char === '>' ? 1 : -1;
                    i++;
                }
                if (n !== 0) emit(pointer ? F.move(n) : F.add(n), line);
                continue;
            }
            if (char === '[') {
                emit(F.loop, line);
                loop_bodies.push(lines.length);
                depth++;
            } else if (char === ']') {
                if (F.pass && loop_bodies.pop() === lines.length) emit(F.pass, line);
                depth = Math.max(0, depth - 1);
                if (F.end) emit(F.end, line);
            } else if (char === '.') {
                emit(F.print, line);
            } else if (char === ',') {
                emit(F.read, line);
            }
            i++;
        }
        flush_comments_before(source.split('\n').length + 1);
        return { lines };
    },
});
