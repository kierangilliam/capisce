<script module lang="ts">
    import type { GitHubPullDetail } from '@/lib/types';

    // GitHub signs attachment URLs in `body_html` for a few minutes, so a peek is only reused briefly.
    const FRESH_FOR_MS = 3 * 60 * 1000;
    const previews = new Map<string, { at: number; detail: Promise<GitHubPullDetail> }>();

    function load_preview(owner: string, name: string, number: number): Promise<GitHubPullDetail> {
        const key = `${owner}/${name}#${number}`;
        const cached = previews.get(key);
        if (cached && Date.now() - cached.at < FRESH_FOR_MS) return cached.detail;
        const detail = fetch(`/api/github/${owner}/${name}/pull/${number}/preview`, {
            headers: { accept: 'application/json' },
        }).then((response) => {
            if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
            return response.json() as Promise<GitHubPullDetail>;
        });
        previews.set(key, { at: Date.now(), detail });
        detail.catch(() => previews.delete(key));
        return detail;
    }
</script>

<script lang="ts">
    import { render_github_html, render_markdown } from '@/lib/markdown';
    import type { GitHubPullRequest } from '@/lib/types';

    let { owner, name, pull }: { owner: string; name: string; pull: GitHubPullRequest | null } = $props();

    let detail = $state<GitHubPullDetail | null>(null);
    let failed = $state(false);

    // Waits a beat before asking GitHub, so holding j or sweeping the mouse doesn't fetch every row.
    $effect(() => {
        const number = pull?.number;
        detail = null;
        failed = false;
        if (number === undefined) return;
        let current = true;
        const timer = setTimeout(() => {
            load_preview(owner, name, number).then(
                (loaded) => current && (detail = loaded),
                () => current && (failed = true),
            );
        }, 120);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    });

    let html = $derived(
        !detail
            ? ''
            : detail.body_html
              ? render_github_html(detail.body_html)
              : detail.body
                ? render_markdown(detail.body, { owner, name, git_ref: detail.head_sha, file_path: 'README.md' })
                : '',
    );

    const MEDIA_SHOWN = 6;

    type Media = { kind: 'img' | 'video'; src: string; alt: string };

    // Lifts the description's first images and videos into a strip at the top, so a peek shows them even
    // when they sit below a long write-up.
    let split = $derived.by((): { media: Media[]; more: number; body: string } => {
        if (!html || typeof DOMParser === 'undefined') return { media: [], more: 0, body: html };
        const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
        const root = doc.body.firstElementChild as HTMLElement;
        const media: Media[] = [];
        let more = 0;
        for (const el of Array.from(root.querySelectorAll('img, video'))) {
            const src = el.getAttribute('src') ?? el.querySelector('source')?.getAttribute('src') ?? '';
            if (!src) continue;
            if (media.length === MEDIA_SHOWN) {
                more += 1;
                continue;
            }
            media.push({ kind: el.tagName === 'VIDEO' ? 'video' : 'img', src, alt: el.getAttribute('alt') ?? '' });
            let removable: Element = el;
            while (removable.parentElement && removable.parentElement !== root && removable.parentElement.textContent?.trim() === '') {
                removable = removable.parentElement;
            }
            removable.remove();
        }
        return { media, more, body: root.innerHTML.trim() };
    });
</script>

<aside class="preview" aria-label="Pull request preview" aria-live="polite">
    {#if !pull}
        <p class="hint">Hover a pull request, or move with <kbd>j</kbd> / <kbd>k</kbd>, to peek at it here.</p>
    {:else}
        <header class="head">
            <h2 class="title">{pull.title}</h2>
            <p class="meta">
                <span>#{pull.number}</span>
                <span>by {pull.user_login}</span>
                {#if detail}
                    <span>{detail.changed_files} {detail.changed_files === 1 ? 'file' : 'files'}</span>
                    <span class="add">+{detail.additions}</span>
                    <span class="del">−{detail.deletions}</span>
                {/if}
            </p>
        </header>
        {#if failed}
            <p class="hint">Couldn't load the description from GitHub.</p>
        {:else if !detail}
            <div class="skeleton" aria-label="Loading description">
                <span></span><span></span><span class="short"></span>
            </div>
        {:else if split.media.length > 0 || split.body}
            {#if split.media.length > 0}
                <div class="media" class:single={split.media.length === 1}>
                    {#each split.media as item, index (index)}
                        {#if item.kind === 'video'}
                            <!-- svelte-ignore a11y_media_has_caption -->
                            <video src={item.src} muted loop autoplay playsinline></video>
                        {:else}
                            <img src={item.src} alt={item.alt} loading="lazy" />
                        {/if}
                    {/each}
                    {#if split.more > 0}
                        <span class="media-more">+{split.more} more below</span>
                    {/if}
                </div>
            {/if}
            {#if split.body}
                <div class="markdown-body">
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                    {@html split.body}
                </div>
            {/if}
        {:else}
            <p class="hint">No description provided.</p>
        {/if}
    {/if}
</aside>

<style>
    .preview {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-height: 0;
        max-height: 100%;
        padding: 14px 16px;
        overflow: auto;
        border: 1px solid var(--f-line);
        border-radius: 14px;
        background: var(--surface);
    }
    .head { display: flex; flex-direction: column; gap: 4px; }
    .title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.35; }
    .meta {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin: 0;
        font-size: 12px;
        color: var(--muted);
    }
    .add { color: #1a7f37; font-weight: 600; }
    .del { color: var(--danger); font-weight: 600; }
    .hint { margin: 0; font-size: 13px; color: var(--muted); }
    kbd {
        padding: 0 4px;
        border: 1px solid var(--border);
        border-radius: 4px;
        background: var(--surface-muted);
        font: 600 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .skeleton { display: flex; flex-direction: column; gap: 8px; }
    .skeleton span {
        height: 10px;
        border-radius: 4px;
        background: var(--surface-muted);
        animation: pulse 1.2s ease-in-out infinite;
    }
    .skeleton .short { width: 60%; }
    @keyframes pulse {
        50% { opacity: 0.5; }
    }
    .media {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
    }
    .media.single { grid-template-columns: minmax(0, 1fr); }
    .media-more {
        grid-column: 1 / -1;
        font-size: 12px;
        color: var(--muted);
    }
    .media img,
    .media video {
        display: block;
        width: 100%;
        max-height: 220px;
        object-fit: cover;
        object-position: top;
        border: 1px solid var(--border-muted);
        border-radius: var(--radius);
        background: var(--surface-muted);
    }
    .media.single img,
    .media.single video { max-height: 320px; object-fit: contain; }
    .markdown-body {
        font-size: 13.5px;
        line-height: 1.55;
        color: var(--text);
        overflow-wrap: anywhere;
    }
    .markdown-body :global(:first-child) { margin-top: 0; }
    .markdown-body :global(h1),
    .markdown-body :global(h2),
    .markdown-body :global(h3) { margin: 1em 0 0.4em; font-size: 14px; }
    .markdown-body :global(p) { margin: 0 0 0.8em; }
    .markdown-body :global(ul),
    .markdown-body :global(ol) { margin: 0 0 0.8em; padding-left: 1.4em; }
    .markdown-body :global(code) {
        padding: 0.1em 0.35em;
        border-radius: 4px;
        background: var(--surface-muted);
        font-size: 0.9em;
    }
    .markdown-body :global(pre) {
        padding: 8px 10px;
        overflow-x: auto;
        border-radius: var(--radius);
        background: var(--surface-muted);
    }
    .markdown-body :global(pre code) { padding: 0; background: transparent; }
    .markdown-body :global(blockquote) {
        margin: 0 0 0.8em;
        padding-left: 10px;
        border-left: 3px solid var(--border);
        color: var(--muted);
    }
    .markdown-body :global(table) { border-collapse: collapse; font-size: 12.5px; }
    .markdown-body :global(th),
    .markdown-body :global(td) { padding: 3px 8px; border: 1px solid var(--border); }
</style>
