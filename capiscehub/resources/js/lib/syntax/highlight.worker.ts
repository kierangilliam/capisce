import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguages } from 'shiki/langs';
import { bundledThemes } from 'shiki/themes';
import type { Token, TokenLine } from './tokens';

export type HighlightRequest = { id: number; lang: string; code: string };
export type HighlightResponse = { id: number; lines: TokenLine[] | null };

// Matches the Primer light palette used by the app's own token colors.
const THEME = 'github-light-default';

let highlighter: Promise<HighlighterCore> | null = null;
const loaded_langs = new Map<string, Promise<boolean>>();

function get_highlighter(): Promise<HighlighterCore> {
    highlighter ??= createHighlighterCore({
        themes: [bundledThemes[THEME]],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
    return highlighter;
}

function ensure_language(core: HighlighterCore, lang: string): Promise<boolean> {
    let pending = loaded_langs.get(lang);
    if (!pending) {
        const loader = bundledLanguages[lang as keyof typeof bundledLanguages];
        pending = loader
            ? core.loadLanguage(loader).then(
                  () => true,
                  () => false,
              )
            : Promise.resolve(false);
        loaded_langs.set(lang, pending);
    }
    return pending;
}

async function highlight({ lang, code }: HighlightRequest): Promise<TokenLine[] | null> {
    const core = await get_highlighter();
    if (!(await ensure_language(core, lang))) return null;
    const { tokens, fg } = core.codeToTokens(code, {
        lang,
        theme: THEME,
        tokenizeMaxLineLength: 2_000,
        tokenizeTimeLimit: 200,
    });
    const default_color = fg?.toLowerCase();
    return tokens.map((line) =>
        line.map((token): Token => {
            const color = token.color?.toLowerCase() ?? '';
            return [token.content, color === default_color ? '' : color, Math.max(0, token.fontStyle ?? 0)];
        }),
    );
}

self.addEventListener('message', (event: MessageEvent<HighlightRequest>) => {
    const request = event.data;
    void highlight(request)
        .catch(() => null)
        .then((lines) => {
            const response: HighlightResponse = { id: request.id, lines };
            self.postMessage(response);
        });
});
