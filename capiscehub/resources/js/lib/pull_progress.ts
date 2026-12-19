import { has_conflicts, type Mergeability } from './merge_state';

/** What the pull request list shows on a row: how much of it the reader has viewed, and whether it conflicts. */
export type PullReviewProgress = Mergeability & {
    head_sha: string;
    changed_files: number;
    /** Files that start viewed on the pull request page: auto-viewed ones and, signed in, the reader's own. */
    viewed_paths: string[];
};

export type PullRowStatus = { viewed: number; total: number; conflicts: boolean };

/** The localStorage key the pull request page keeps a signed-out reader's viewed files under. */
export function viewed_storage_key(owner: string, name: string, number: number, head_sha: string): string {
    return `capisce:pr-viewed:${owner}/${name}#${number}:${head_sha}`;
}

/**
 * Combines the server's viewed files with the ones a signed-out reader marked in this browser, the
 * way the pull request page does when it opens (`stored` is what it saves: path -> viewed).
 */
export function row_status(progress: PullReviewProgress, stored: Record<string, boolean> = {}): PullRowStatus {
    const viewed = new Set(progress.viewed_paths);
    for (const [path, is_viewed] of Object.entries(stored)) if (is_viewed) viewed.add(path);
    const total = progress.changed_files;
    return { viewed: Math.min(viewed.size, total), total, conflicts: has_conflicts(progress) };
}
