import { describe, expect, it } from 'vite-plus/test';
import {
    PR_FILTER_STORAGE_KEY,
    empty_filter_message,
    load_pr_filter,
    parse_pr_filter,
    save_pr_filter,
} from './pr_filter';

function memory_storage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        data,
    };
}

describe('pr filter persistence', () => {
    it('round-trips the last chosen filter', () => {
        const storage = memory_storage();
        save_pr_filter('unviewed', storage);
        expect(storage.data.get(PR_FILTER_STORAGE_KEY)).toBe('unviewed');
        expect(load_pr_filter(storage)).toBe('unviewed');
    });

    it('falls back to all for missing, unknown or unreadable values', () => {
        expect(load_pr_filter(memory_storage())).toBe('all');
        expect(load_pr_filter(memory_storage({ [PR_FILTER_STORAGE_KEY]: 'changed' }))).toBe('all');
        expect(
            load_pr_filter({
                getItem: () => {
                    throw new Error('blocked');
                },
                setItem: () => undefined,
            }),
        ).toBe('all');
        expect(load_pr_filter(undefined)).toBe('all');
        expect(parse_pr_filter('flagged')).toBe('flagged');
    });
});

describe('empty_filter_message', () => {
    it('explains why a restored filter shows nothing', () => {
        expect(empty_filter_message('unviewed', '', 3)).toBe('Nothing left to review: all 3 files are viewed.');
        expect(empty_filter_message('unviewed', '', 1)).toBe('Nothing left to review: all 1 file is viewed.');
        expect(empty_filter_message('viewed', '', 3)).toBe('No files viewed yet.');
        expect(empty_filter_message('flagged', '', 3)).toBe('No flagged files.');
        expect(empty_filter_message('all', ' api ', 3)).toBe('No files match “api”.');
    });

    it('stays quiet for a PR with no files', () => {
        expect(empty_filter_message('unviewed', '', 0)).toBeNull();
    });
});
