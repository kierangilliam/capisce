export type LightboxImage = { src: string; alt: string };

/** The images open full screen, shared so any rendered markdown can open them and one viewer shows them. */
class Lightbox {
    images = $state<LightboxImage[]>([]);
    index = $state(0);
    image = $derived<LightboxImage | null>(this.images[this.index] ?? null);

    open(images: LightboxImage[], index: number) {
        this.images = images;
        this.index = index;
    }

    close() {
        this.images = [];
        this.index = 0;
    }

    step(direction: 1 | -1) {
        this.index = Math.max(0, Math.min(this.images.length - 1, this.index + direction));
    }
}

export const lightbox = new Lightbox();

function links_elsewhere(img: HTMLImageElement): boolean {
    const link = img.closest('a[href]');
    if (!(link instanceof HTMLAnchorElement)) return false;
    return link.href !== img.src && !/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(link.pathname);
}

/** Opens images clicked inside `node` in the lightbox, with the node's other images to step through.
 *  Modifier clicks and images that link elsewhere (badges) keep their default. */
export function zoomable_images(node: HTMLElement) {
    function handle_click(event: MouseEvent) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const img = (event.target as Element | null)?.closest?.('img');
        if (!img || !node.contains(img) || links_elsewhere(img)) return;
        event.preventDefault();
        const zoomable = [...node.querySelectorAll('img')].filter((candidate) => !links_elsewhere(candidate));
        lightbox.open(
            zoomable.map((candidate) => ({ src: candidate.currentSrc || candidate.src, alt: candidate.alt })),
            Math.max(0, zoomable.indexOf(img)),
        );
    }
    node.addEventListener('click', handle_click);
    return { destroy: () => node.removeEventListener('click', handle_click) };
}
