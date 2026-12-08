import type { MergeMethod } from './types';

const METHOD_STORAGE_KEY = 'capisce:merge_method';

export const METHOD_LABELS: Record<MergeMethod, string> = {
    merge: 'Merge commit',
    squash: 'Squash and merge',
    rebase: 'Rebase and merge',
};

/** The merge method last chosen on any pull request, when this repository allows it. */
export function remembered_merge_method(allowed: MergeMethod[]): MergeMethod {
    let stored: string | null = null;
    try {
        stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(METHOD_STORAGE_KEY);
    } catch {
        stored = null;
    }
    return allowed.find((method) => method === stored) ?? allowed[0] ?? 'merge';
}

export function remember_merge_method(method: MergeMethod): void {
    try {
        localStorage.setItem(METHOD_STORAGE_KEY, method);
    } catch {
        // Storage can be unavailable (private mode); the choice still applies to this page.
    }
}
