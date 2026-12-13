// Pure helpers behind PR diff comments: where a comment on a diff line anchors (side + real
// file line), how composers label it, and how private agent comments group into threads.

import type { RichDiffLine } from './diff';
import type { Comment, CommentSide } from './types';

export type CommentAnchor = { side: CommentSide; line: number };

/** Where a new comment goes: a private note for your agent (default) or a public GitHub review comment. */
export type CommentDestination = 'agent' | 'github';

const DESTINATION_KEY = 'capisce:pr:comment-destination';

export function anchor_key(anchor: CommentAnchor): string {
    return `${anchor.side}:${anchor.line}`;
}

/**
 * The GitHub anchor for a comment on a diff line. Deleted lines anchor on the base (LEFT)
 * side; context and added lines on the head (RIGHT) side, whichever split column was
 * clicked: a context line reads the same on both sides, and the head side is what the IDE
 * view and later pushes keep showing. `source_line` maps a pseudocode line back to the
 * real source line, which is what GitHub (and your agent) need.
 */
export function comment_anchor(line: RichDiffLine | null | undefined): CommentAnchor | null {
    if (!line) return null;
    if (line.kind === 'delete') {
        const number = line.source_line ?? line.old_number;
        return number === null ? null : { side: 'LEFT', line: number };
    }
    const number = line.source_line ?? line.new_number;
    return number === null ? null : { side: 'RIGHT', line: number };
}

/**
 * Composer heading. In pseudocode the gutter shows pseudocode numbers, so name the real source line
 * (`source_language` is e.g. "Go"; null when the source itself is shown).
 */
export function composer_label(anchor: CommentAnchor, source_language: string | null): string {
    const what = anchor.side === 'LEFT' ? 'deleted line' : 'line';
    return source_language
        ? `Comment on ${source_language} ${what} ${anchor.line}`
        : `Comment on ${what} ${anchor.line}`;
}

/**
 * Maps each anchor to the first row that carries it. Several pseudocode rows can share one
 * source line, and its threads (and composer) should show once, under the first of them.
 */
export function first_row_by_anchor(rows: { key: string; anchors: CommentAnchor[] }[]): Map<string, string> {
    const owners = new Map<string, string>();
    for (const row of rows) {
        for (const anchor of row.anchors) {
            const key = anchor_key(anchor);
            if (!owners.has(key)) owners.set(key, row.key);
        }
    }
    return owners;
}

export type PrivateThread = { root: Comment; replies: Comment[] };

/** Unresolved private comment threads (root + replies, oldest first) keyed by `anchor_key`. */
export function private_threads_by_anchor(comments: Comment[]): Map<string, PrivateThread[]> {
    const threads = new Map<number, PrivateThread>();
    const ordered: PrivateThread[] = [];
    for (const comment of comments) {
        if (comment.parent_id !== null || comment.resolved_at) continue;
        const thread = { root: comment, replies: [] };
        threads.set(comment.id, thread);
        ordered.push(thread);
    }
    for (const comment of comments) {
        if (comment.parent_id !== null) threads.get(comment.parent_id)?.replies.push(comment);
    }
    const by_anchor = new Map<string, PrivateThread[]>();
    for (const thread of ordered) {
        const key = anchor_key({ side: thread.root.side === 'LEFT' ? 'LEFT' : 'RIGHT', line: thread.root.line });
        by_anchor.set(key, [...(by_anchor.get(key) ?? []), thread]);
    }
    return by_anchor;
}

/** The text of 1-based `line` in `raw`, trimmed of trailing whitespace; null when out of range. */
export function line_snippet(raw: string | undefined, line: number): string | null {
    if (!raw || line < 1) return null;
    const text = raw.split('\n')[line - 1];
    return text === undefined ? null : text.trimEnd();
}

/** The destination a composer starts on: the remembered choice when allowed, else whichever is available. */
export function initial_destination(
    preferred: CommentDestination,
    available: { agent: boolean; github: boolean },
): CommentDestination | null {
    if (available[preferred]) return preferred;
    if (available.agent) return 'agent';
    if (available.github) return 'github';
    return null;
}

export function read_destination(): CommentDestination {
    try {
        return localStorage.getItem(DESTINATION_KEY) === 'github' ? 'github' : 'agent';
    } catch {
        return 'agent';
    }
}

export function write_destination(destination: CommentDestination): void {
    try {
        localStorage.setItem(DESTINATION_KEY, destination);
    } catch {
        // ignore storage failures
    }
}
