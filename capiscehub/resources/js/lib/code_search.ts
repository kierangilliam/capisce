export type SearchLineMatch = {
    line: number;
    preview: string;
    ranges: [number, number][];
};

export type SearchFileMatches = {
    path: string;
    matches: SearchLineMatch[];
};

export type SearchResults = {
    files: SearchFileMatches[];
    match_count: number;
    truncated: boolean;
};

export type SearchParams = {
    query: string;
    case_sensitive: boolean;
    regex: boolean;
    include: string;
    exclude: string;
};

export type SearchHit = { path: string; line: number };

export type PreviewSegment = { text: string; hit: boolean };

export function search_url(owner: string, name: string, git_ref: string, params: SearchParams): string {
    const query = new URLSearchParams({
        git_ref,
        query: params.query,
        case_sensitive: String(params.case_sensitive),
        regex: String(params.regex),
    });
    if (params.include.trim()) query.set('include', params.include.trim());
    if (params.exclude.trim()) query.set('exclude', params.exclude.trim());
    return `/api/github/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/search?${query}`;
}

export function preview_segments(preview: string, ranges: [number, number][]): PreviewSegment[] {
    const segments: PreviewSegment[] = [];
    let cursor = 0;
    for (const [start, end] of ranges) {
        if (start < cursor || end <= start) continue;
        if (start > cursor) segments.push({ text: preview.slice(cursor, start), hit: false });
        segments.push({ text: preview.slice(start, end), hit: true });
        cursor = end;
    }
    if (cursor < preview.length) segments.push({ text: preview.slice(cursor), hit: false });
    return segments;
}

/** Flattens results into keyboard-navigable hits, skipping files the user collapsed. */
export function visible_hits(results: SearchResults | null, collapsed: Set<string>): SearchHit[] {
    if (!results) return [];
    return results.files.flatMap((file) =>
        collapsed.has(file.path) ? [] : file.matches.map((match) => ({ path: file.path, line: match.line })),
    );
}
