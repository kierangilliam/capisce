export const PR_FILTER_IDS = ['all', 'unviewed', 'viewed', 'flagged'] as const;
export type PrFilter = (typeof PR_FILTER_IDS)[number];

// Global across PRs: a reviewer who works through "Unviewed" wants it everywhere.
export const PR_FILTER_STORAGE_KEY = 'capisce:pr:filter';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function default_storage(): StorageLike | undefined {
    try {
        return typeof localStorage === 'undefined' ? undefined : localStorage;
    } catch {
        return undefined;
    }
}

export function parse_pr_filter(raw: unknown): PrFilter {
    return PR_FILTER_IDS.find((id) => id === raw) ?? 'all';
}

export function load_pr_filter(storage: StorageLike | undefined = default_storage()): PrFilter {
    try {
        return parse_pr_filter(storage?.getItem(PR_FILTER_STORAGE_KEY));
    } catch {
        return 'all';
    }
}

export function save_pr_filter(filter: PrFilter, storage: StorageLike | undefined = default_storage()): void {
    try {
        storage?.setItem(PR_FILTER_STORAGE_KEY, filter);
    } catch {
        // ignore storage errors
    }
}

/** Why the file list is empty under this filter, or null when there is nothing to explain. */
export function empty_filter_message(filter: PrFilter, search: string, total: number): string | null {
    if (total === 0) return null;
    const query = search.trim();
    if (query) return `No files match “${query}”.`;
    switch (filter) {
        case 'unviewed':
            return `Nothing left to review: all ${total} ${total === 1 ? 'file is' : 'files are'} viewed.`;
        case 'viewed':
            return 'No files viewed yet.';
        case 'flagged':
            return 'No flagged files.';
        default:
            return null;
    }
}
