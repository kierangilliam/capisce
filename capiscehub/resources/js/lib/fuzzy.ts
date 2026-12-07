const FILENAME_BONUS = 6;
const CONSECUTIVE_BONUS = 4;
const BOUNDARY_BONUS = 3;
const BOUNDARIES = '/_-. ';

export type FuzzyMatch = {
    path: string;
    score: number;
    positions: number[];
};

export function fuzzy_match(query: string, path: string): FuzzyMatch | undefined {
    const needle = query.toLowerCase().replaceAll(' ', '');
    if (!needle) return { path, score: 0, positions: [] };
    const haystack = path.toLowerCase();
    const filename_start = path.lastIndexOf('/') + 1;
    const positions: number[] = [];
    let cursor = haystack.length;
    for (let index = needle.length - 1; index >= 0; index--) {
        cursor = haystack.lastIndexOf(needle[index] ?? '', cursor - 1);
        if (cursor < 0) return undefined;
        positions.unshift(cursor);
    }
    let score = -path.length / 100;
    positions.forEach((position, index) => {
        score += 1;
        if (position >= filename_start) score += FILENAME_BONUS;
        if (positions[index - 1] === position - 1) score += CONSECUTIVE_BONUS;
        if (position === 0 || BOUNDARIES.includes(path[position - 1] ?? '')) score += BOUNDARY_BONUS;
    });
    return { path, score, positions };
}

export function rank_files(paths: string[], query: string, max_results = 50): FuzzyMatch[] {
    if (!query.trim()) {
        return paths.slice(0, max_results).map((path) => ({ path, score: 0, positions: [] }));
    }
    const matches: FuzzyMatch[] = [];
    for (const path of paths) {
        const match = fuzzy_match(query, path);
        if (match) matches.push(match);
    }
    matches.sort((a, b) => b.score - a.score);
    return matches.slice(0, max_results);
}
