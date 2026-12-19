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
    const base_parts = cleaned.startsWith('/') ? [] : file_path.split('/').slice(0, -1).filter(Boolean);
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

// Markdown comes from repository and pull request authors. A form in it would submit as the
// viewer, from this origin, to any endpoint (merge, consent); styles could disguise the page.
// GitHub strips all of these too.
const FORBID_TAGS = ['form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'datalist', 'style'];
const FORBID_ATTR = ['action', 'formaction', 'style'];

export function render_markdown(source: string, ctx?: MarkdownAssetContext): string {
    const raw_html = marked.parse(source, { async: false });
    const sanitized = DOMPurify.sanitize(raw_html, { FORBID_TAGS, FORBID_ATTR });
    return ctx ? rewrite_asset_urls(sanitized, ctx) : sanitized;
}

/**
 * Sanitizes HTML GitHub already rendered (a PR's `body_html`). It is the only place the signed URLs
 * for images and videos uploaded to GitHub appear, so it beats rendering the markdown ourselves.
 */
export function render_github_html(html: string): string {
    const sanitized = DOMPurify.sanitize(html, { ADD_ATTR: ['target'], FORBID_TAGS, FORBID_ATTR });
    if (typeof DOMParser === 'undefined') return sanitized;

    const doc = new DOMParser().parseFromString(sanitized, 'text/html');
    // Heading permalinks point at github.com anchors that don't exist here.
    for (const anchor of doc.querySelectorAll('a.anchor')) anchor.remove();
    for (const link of doc.querySelectorAll('a[href^="http"]')) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
    }
    // Uploaded videos arrive as <video>; make sure they're playable and sized by our CSS.
    for (const video of doc.querySelectorAll('video')) {
        video.setAttribute('controls', '');
        video.setAttribute('playsinline', '');
        video.removeAttribute('style');
    }
    return doc.body.innerHTML;
}
