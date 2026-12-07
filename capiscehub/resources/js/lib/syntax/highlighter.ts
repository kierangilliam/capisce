import type { HighlightRequest, HighlightResponse } from './highlight.worker';
import type { TokenLine } from './tokens';

const MAX_CODE_LENGTH = 1_000_000;
const MAX_CACHE_ENTRIES = 300;

let worker: Worker | null = null;
let worker_failed = false;
let next_id = 0;
const pending = new Map<number, (lines: TokenLine[] | null) => void>();
const cache = new Map<string, Promise<TokenLine[] | null>>();
const resolved = new Map<string, TokenLine[] | null>();

function get_worker(): Worker | null {
    if (worker || worker_failed) return worker;
    if (typeof Worker === 'undefined') {
        worker_failed = true;
        return null;
    }
    try {
        worker = new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' });
    } catch {
        worker_failed = true;
        return null;
    }
    worker.addEventListener('message', (event: MessageEvent<HighlightResponse>) => {
        const resolve = pending.get(event.data.id);
        pending.delete(event.data.id);
        resolve?.(event.data.lines);
    });
    worker.addEventListener('error', () => {
        worker_failed = true;
        worker?.terminate();
        worker = null;
        for (const resolve of pending.values()) resolve(null);
        pending.clear();
    });
    return worker;
}

function cache_key(lang: string, code: string): string {
    return `${lang}\u0000${code}`;
}

function remember(key: string, value: Promise<TokenLine[] | null>) {
    cache.set(key, value);
    if (cache.size > MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
            cache.delete(oldest);
            resolved.delete(oldest);
        }
    }
}

// Synchronous cache lookup so re-renders of already highlighted code don't flash the fallback.
export function peek_highlight(lang: string, code: string): TokenLine[] | null {
    return resolved.get(cache_key(lang, code)) ?? null;
}

export function highlight_code(lang: string, code: string): Promise<TokenLine[] | null> {
    if (!code || code.length > MAX_CODE_LENGTH) return Promise.resolve(null);
    const key = cache_key(lang, code);
    const cached = cache.get(key);
    if (cached) return cached;
    const target = get_worker();
    if (!target) return Promise.resolve(null);
    const id = next_id++;
    const result = new Promise<TokenLine[] | null>((resolve) => {
        pending.set(id, (lines) => {
            if (cache.has(key)) resolved.set(key, lines);
            resolve(lines);
        });
    });
    remember(key, result);
    const request: HighlightRequest = { id, lang, code };
    target.postMessage(request);
    return result;
}
