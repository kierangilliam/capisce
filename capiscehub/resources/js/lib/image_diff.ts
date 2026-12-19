const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']);

export type ImageDiffMode = '2-up' | 'swipe' | 'onion';

export const IMAGE_DIFF_MODES: { mode: ImageDiffMode; label: string }[] = [
    { mode: '2-up', label: '2-up' },
    { mode: 'swipe', label: 'Swipe' },
    { mode: 'onion', label: 'Onion skin' },
];

export function is_image_path(path: string): boolean {
    const dot = path.lastIndexOf('.');
    if (dot < 0 || dot < path.lastIndexOf('/')) return false;
    return IMAGE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
}

/** SVGs are text too, so their source diff stays readable below the picture. */
export function is_svg_path(path: string): boolean {
    return path.toLowerCase().endsWith('.svg');
}

export function raw_file_url(owner: string, name: string, git_ref: string, path: string): string {
    return `/api/github/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/raw?git_ref=${encodeURIComponent(git_ref)}&path=${encodeURIComponent(path)}`;
}

/** A frame both versions fit in, so swipe and onion skin line their top-left corners up. */
export function shared_frame(
    a: { width: number; height: number } | null,
    b: { width: number; height: number } | null,
): { width: number; height: number } | null {
    if (!a || !b) return a ?? b;
    return { width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) };
}

export function format_bytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
