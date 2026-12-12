/** The image open full screen, shared so any rendered markdown can open it and one viewer shows it. */
class Lightbox {
    image = $state<{ src: string; alt: string } | null>(null);
}

export const lightbox = new Lightbox();

function image_href(link: HTMLAnchorElement, img: HTMLImageElement): boolean {
    return link.href === img.src || /\.(png|jpe?g|gif|webp|svg|avif)(\?|#|$)/i.test(link.pathname);
}

/** Opens images clicked inside `node` in the lightbox. Modifier clicks and images that link elsewhere (badges) keep their default. */
export function zoomable_images(node: HTMLElement) {
    function handle_click(event: MouseEvent) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const img = (event.target as Element | null)?.closest?.('img');
        if (!img || !node.contains(img)) return;
        const link = img.closest('a[href]');
        if (link instanceof HTMLAnchorElement && !image_href(link, img)) return;
        event.preventDefault();
        lightbox.image = { src: img.currentSrc || img.src, alt: img.alt };
    }
    node.addEventListener('click', handle_click);
    return { destroy: () => node.removeEventListener('click', handle_click) };
}
