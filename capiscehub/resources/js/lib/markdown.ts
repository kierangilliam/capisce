import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.setOptions({
    gfm: true,
    breaks: false,
});

export function is_markdown_path(path: string): boolean {
    return /\.(md|mkdn|mdown|markdown|mdx)$/i.test(path);
}

export function render_markdown(source: string): string {
    const html = marked.parse(source, { async: false });
    return DOMPurify.sanitize(html);
}
