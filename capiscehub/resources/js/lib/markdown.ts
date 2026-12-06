import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.setOptions({
    gfm: true,
    breaks: false,
});

export type MarkdownAssetContext = {
    owner: string;
    name: string;
    git_ref: string;
    file_path: string;
};

export function is_markdown_path(path: string): boolean {
    return /\.(md|mkdn|mdown|markdown|mdx)$/i.test(path);
}

function is_external_url(url: string): boolean {
    return /^(?:https?:|data:|mailto:|tel:|\/\/|#)/i.test(url.trim());
}

export function resolve_repo_path(file_path: string, relative_url: string): string {
    const cleaned = relative_url.trim().split(/[?#]/)[0] ?? '';
    const base_parts = cleaned.startsWith('/')
        ? []
        : file_path.split('/').slice(0, -1).filter(Boolean);
    const segments = [...base_parts, ...cleaned.replace(/^\/+/, '').split('/')];
    const resolved: string[] = [];

    for (const part of segments) {
        if (!part || part === '.') continue;
        if (part === '..') {
            resolved.pop();
        } else {
            resolved.push(part);
        }
    }

    return resolved.join('/');
}

function raw_asset_url(ctx: MarkdownAssetContext, relative_url: string): string {
    const resolved = resolve_repo_path(ctx.file_path, relative_url);
    return `/api/github/${encodeURIComponent(ctx.owner)}/${encodeURIComponent(ctx.name)}/raw?git_ref=${encodeURIComponent(ctx.git_ref)}&path=${encodeURIComponent(resolved)}`;
}

function rewrite_asset_urls(html: string, ctx: MarkdownAssetContext): string {
    if (typeof DOMParser === 'undefined') return html;

    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const img of doc.querySelectorAll('img[src]')) {
        const src = img.getAttribute('src');
        if (src && !is_external_url(src)) {
            img.setAttribute('src', raw_asset_url(ctx, src));
        }
    }
    for (const source of doc.querySelectorAll('source[srcset]')) {
        const srcset = source.getAttribute('srcset');
        if (!srcset) continue;
        const rewritten = srcset
            .split(',')
            .map((entry) => {
                const parts = entry.trim().split(/\s+/);
                const url = parts[0];
                if (!url || is_external_url(url)) return entry.trim();
                parts[0] = raw_asset_url(ctx, url);
                return parts.join(' ');
            })
            .join(', ');
        source.setAttribute('srcset', rewritten);
    }

    return doc.body.innerHTML;
}

export function render_markdown(source: string, ctx?: MarkdownAssetContext): string {
    const raw_html = marked.parse(source, { async: false });
    const sanitized = DOMPurify.sanitize(raw_html);
    return ctx ? rewrite_asset_urls(sanitized, ctx) : sanitized;
}
