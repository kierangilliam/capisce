export function xsrf_headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
        accept: 'application/json',
        ...extra,
    };

    if (typeof document !== 'undefined') {
        const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
        if (match?.[1]) {
            headers['x-xsrf-token'] = decodeURIComponent(match[1]);
        }
    }

    return headers;
}
