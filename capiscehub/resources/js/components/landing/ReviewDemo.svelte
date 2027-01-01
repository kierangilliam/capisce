<script lang="ts">
    import { tick } from 'svelte';
    import { fly } from 'svelte/transition';
    import Icon from '@/components/focus/Icon.svelte';
    import ViewedDonut from '@/components/ViewedDonut.svelte';
    import { highlight_line } from '@/lib/highlight';
    import { adjacent_path, adjacent_stack_pull, index_after_viewed, review_key_action } from '@/lib/review_nav';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target, matches_browser_safe_letter } from '@/lib/shortcuts';
    import { DURATION, list_targets, PULLS, STACK, STEPS, steps_by, type DemoPull } from './review_demo';

    // Plays a review by itself, from the pull request list to the merge, until the visitor presses a key or
    // clicks. Autoplay, seeking and the visitor all go through the same `press`, so they see the same behavior.
    const KEY_SHOWN_MS = 1800;
    const LABELS: Record<string, string> = {
        j: 'Next',
        k: 'Previous',
        v: 'Toggle viewed',
        l: 'Expand the stack',
        h: 'Close the stack',
        '[': 'Down the stack',
        ']': 'Up the stack',
        Enter: 'Open',
        Escape: 'Cancel',
        merge: 'Merge',
    };
    const still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

    let target_key = $state<string | null>(null);
    let stack_open = $state(false);
    // The pull request being reviewed; null on the list.
    let open_number = $state<number | null>(null);
    let focused = $state<string | null>(null);
    let direction = $state<1 | -1 | null>(null);
    let by_hand = $state<Record<string, boolean>>({});
    let confirming = $state(false);
    let merged = $state<number[]>([]);
    let root = $state<HTMLElement | null>(null);
    let scroller = $state<HTMLElement | null>(null);
    let in_view = $state(false);
    let playing = $state(!still);
    let seeking = $state(false);
    let elapsed = $state(0);
    let done = 0;
    let press_id = 0;
    let pressed = $state<{ key: string; label: string; id: number } | null>(null);
    let hide_timer: ReturnType<typeof setTimeout> | undefined;

    let targets = $derived(list_targets(stack_open));
    let peeked = $derived(targets.find((target) => target.key === target_key)?.pull ?? null);
    let pull = $derived(PULLS.find((entry) => entry.number === open_number) ?? null);
    // Merging from inside a stack takes everything below along, bottom first.
    let chain = $derived(
        pull === null ? [] : STACK.includes(pull.number) ? STACK.slice(0, STACK.indexOf(pull.number) + 1) : [pull.number],
    );
    let is_merged = $derived(pull !== null && merged.includes(pull.number));
    let order = $derived(pull?.files.map((file) => file.path) ?? []);
    let viewed = $derived(
        Object.fromEntries(
            PULLS.flatMap((entry) => entry.files).map((file) => [file.path, by_hand[file.path] ?? Boolean(file.auto_viewed)]),
        ),
    );
    let viewed_count = $derived(order.filter((path) => viewed[path]).length);

    const progress = (pulls: DemoPull[]) => {
        const files = pulls.flatMap((entry) => entry.files);
        return { viewed: files.filter((file) => viewed[file.path]).length, total: files.length, conflicts: false };
    };
    const stack_pulls = PULLS.filter((entry) => STACK.includes(entry.number));
    const key_label = (key: string) =>
        key === 'merge' ? shortcut_label('safe+m') : key === 'Enter' ? shortcut_label('enter') : key;

    // Plays, and listens for keys, only while on screen, so the keys never surprise someone reading elsewhere.
    $effect(() => {
        if (!root) return;
        const observer = new IntersectionObserver(([entry]) => (in_view = Boolean(entry?.isIntersecting)), {
            threshold: 0.6,
        });
        observer.observe(root);
        return () => observer.disconnect();
    });

    $effect(() => {
        if (!playing || !in_view || seeking) return;
        let last = performance.now();
        let frame = requestAnimationFrame(function advance(now) {
            // A background tab stops frames; the cap keeps the review from jumping ahead on return.
            elapsed += Math.min(now - last, 100);
            last = now;
            if (elapsed >= DURATION) seek(0);
            else if (steps_by(elapsed) > done) {
                const entry = STEPS[done]!;
                done += 1;
                press(entry.key);
                show_key(entry.key, entry.label);
            }
            frame = requestAnimationFrame(advance);
        });
        return () => cancelAnimationFrame(frame);
    });

    function show_key(key: string, label: string) {
        clearTimeout(hide_timer);
        press_id += 1;
        pressed = { key: key_label(key), label, id: press_id };
    }

    /** Rebuilds the review as it stands at `time` by pressing every key up to it. */
    function seek(time: number) {
        const before = done;
        elapsed = time;
        back_to_list();
        target_key = null;
        stack_open = false;
        by_hand = {};
        merged = [];
        done = steps_by(time);
        for (const entry of STEPS.slice(0, done)) press(entry.key, false);
        const last = STEPS[done - 1];
        if (!last) pressed = null;
        else if (done !== before || !pressed) show_key(last.key, last.label);
        void tick().then(() => focused && scroll_to(focused, false));
    }

    function back_to_list() {
        open_number = null;
        confirming = false;
        focused = null;
        direction = null;
    }

    function take_over() {
        if (!playing) return;
        playing = false;
        pressed = null;
    }

    function toggle_play() {
        // The visitor may have wandered off script, so playing again first returns to the timeline.
        if (!playing) seek(elapsed);
        playing = !playing;
    }

    function open_pull(number: number) {
        back_to_list();
        open_number = number;
        target_key = !stack_open && STACK.includes(number) ? 'stack' : `pull-${number}`;
        scroller?.scrollTo({ top: 0 });
    }

    function toggle_stack() {
        stack_open = !stack_open;
        target_key = stack_open ? `pull-${STACK[0]}` : 'stack';
    }

    function scroll_to(path: string, smooth: boolean) {
        const card = scroller?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
        // Scrolls the diff only; scrollIntoView would also move the page.
        if (card) scroller?.scrollTo({ top: card.offsetTop - 12, behavior: smooth && !still ? 'smooth' : 'auto' });
    }

    function focus(path: string, scroll = true) {
        focused = path;
        if (scroll) scroll_to(path, true);
    }

    function toggle_viewed(path: string) {
        by_hand = { ...by_hand, [path]: !viewed[path] };
    }

    function press_merge() {
        if (is_merged) return;
        if (confirming) merged = [...merged, ...chain];
        confirming = !confirming;
    }

    function press_in_list(key: string): boolean {
        if (key === 'j' || key === 'k') {
            const by = key === 'j' ? 1 : -1;
            const at = targets.findIndex((target) => target.key === target_key);
            const from = at < 0 && by === -1 ? targets.length : at;
            target_key = targets[(from + by + targets.length) % targets.length]!.key;
            return true;
        }
        if (peeked === null) return false;
        if (key === 'Enter') {
            open_pull(peeked.number);
            return true;
        }
        if (!STACK.includes(peeked.number) || key !== (stack_open ? 'h' : 'l')) return false;
        toggle_stack();
        return true;
    }

    /** Acts on one key like the real pages do. Returns whether the key meant something here. */
    function press(key: string, scroll = true): boolean {
        if (pull === null) return press_in_list(key);
        if (key === '[' || key === ']') {
            const next = adjacent_stack_pull(STACK, pull.number, key === ']' ? 1 : -1);
            if (next !== null) open_pull(next);
            return next !== null;
        }
        if (key === 'merge') {
            press_merge();
            return true;
        }
        if (key === 'Escape' && confirming) {
            confirming = false;
            return true;
        }
        if (key === 'j' || key === 'k') {
            direction = key === 'j' ? 1 : -1;
            const next = adjacent_path(order, focused, direction);
            if (next) focus(next, scroll);
            return true;
        }
        if (key !== 'v' || focused === null) return false;
        const was_viewed = viewed[focused];
        toggle_viewed(focused);
        const next = was_viewed ? null : index_after_viewed(order.indexOf(focused), order.length, direction);
        if (next !== null) focus(order[next]!, scroll);
        return true;
    }

    function on_keydown(event: KeyboardEvent) {
        if (!in_view || is_typing_target(event.target)) return;
        let key: string | null = null;
        if (matches_browser_safe_letter(event, 'm', false)) key = 'merge';
        else if (event.metaKey || event.ctrlKey || event.altKey) return;
        else if (event.key === 'Enter') key = (event.target as HTMLElement).closest('button, a') ? null : 'Enter';
        else if (event.key === 'Escape') key = 'Escape';
        else {
            const plain = event.key.toLowerCase();
            // Shift+J/K step through changes on the real page; a diff this short has no use for them.
            const shifted = review_key_action(event)?.endsWith('_block') ?? false;
            key = !shifted && plain.length === 1 && plain in LABELS ? plain : null;
        }
        if (!key || !press(key)) return;
        // A button clicked earlier, such as Pause, would otherwise still take the next Enter.
        const clicked = document.activeElement;
        if (clicked instanceof HTMLButtonElement && root?.contains(clicked)) clicked.blur();
        take_over();
        show_key(key, LABELS[key]!);
        hide_timer = setTimeout(() => (pressed = null), KEY_SHOWN_MS);
        event.preventDefault();
    }
</script>

<svelte:window onkeydown={on_keydown} />

<figure class="demo review" bind:this={root} aria-label="Sample pull requests you can review with the keyboard">
    <div class="stage" onpointerdown={take_over} role="presentation">
        {#if pull === null}
            <header>
                <span class="title"><strong>Pull requests</strong> <span>acme/shop</span></span>
            </header>
            <div class="list-panes">
                <ul class="pulls">
                    {#each PULLS as entry (entry.number)}
                        {#if !STACK.includes(entry.number)}
                            <li>{@render pull_row(entry)}</li>
                        {:else if entry.number === STACK[0]}
                            <li class="stack" class:open={stack_open}>
                                <button
                                    type="button"
                                    class="row"
                                    class:on={target_key === 'stack'}
                                    aria-expanded={stack_open}
                                    onpointermove={() => !playing && !stack_open && (target_key = 'stack')}
                                    onclick={toggle_stack}
                                >
                                    <span class="pull-title">
                                        <span class="state"><Icon name="layers" size={13} /> {STACK.length}</span>
                                        <strong>{entry.title}</strong>
                                        {#if !stack_open}<ViewedDonut status={progress(stack_pulls)} />{/if}
                                        <span class="caret"><Icon name="right" size={16} /></span>
                                    </span>
                                    <span class="pull-meta">
                                        {STACK.map((number) => `#${number}`).join(' → ')} onto <code class="base">main</code> by {entry.author}
                                    </span>
                                </button>
                                {#if stack_open}
                                    <ul class="members">
                                        {#each stack_pulls as member (member.number)}
                                            <li>{@render pull_row(member)}</li>
                                        {/each}
                                    </ul>
                                {/if}
                            </li>
                        {/if}
                    {/each}
                </ul>
                <div class="peek">
                    {#if peeked}
                        <strong>{peeked.title}</strong>
                        <p>{peeked.body}</p>
                        <ul>
                            {#each peeked.files as file (file.path)}
                                <li><span class="path">{file.path}</span> {@render stat(file.added, file.removed)}</li>
                            {/each}
                        </ul>
                    {:else}
                        <p class="hint">Move with j and k to peek at a pull request here.</p>
                    {/if}
                </div>
            </div>
        {:else}
            <header>
                <button type="button" class="back" aria-label="Back to pull requests" onclick={back_to_list}>
                    <Icon name="back" size={18} />
                </button>
                <span class="title"><strong>{pull.title}</strong> <span>#{pull.number}</span></span>
                {#if STACK.includes(pull.number)}
                    <span class="stack-menu">
                        <button type="button" aria-label="Parent pull request" disabled={pull.number === STACK[0]} onclick={() => press('[')}>
                            <Icon name="back" size={14} />
                        </button>
                        Stack {STACK.indexOf(pull.number) + 1}/{STACK.length}
                        <button type="button" aria-label="Child pull request" disabled={pull.number === STACK.at(-1)} onclick={() => press(']')}>
                            <Icon name="right" size={14} />
                        </button>
                    </span>
                {/if}
                <span class="count" aria-live={playing ? 'off' : 'polite'}>{viewed_count} of {order.length} viewed</span>
                <div class="merge-wrap">
                    {#if is_merged}
                        <span class="merged"><Icon name="check" size={15} /> Merged</span>
                    {:else}
                        <button
                            type="button"
                            class="merge"
                            aria-expanded={confirming}
                            onclick={() => (confirming = !confirming)}
                        >
                            {chain.length > 1 ? 'Merge stack' : 'Merge'} <Icon name="down" size={15} />
                        </button>
                        {#if confirming}
                            <div class="confirm">
                                <strong>Merge {chain.length > 1 ? `${chain.length} PRs ` : ''}into <code>main</code></strong>
                                {#if chain.length > 1}
                                    <ol>
                                        {#each stack_pulls as member (member.number)}
                                            <li>#{member.number} {member.title}</li>
                                        {/each}
                                    </ol>
                                {/if}
                                <small>A sample: nothing is sent to GitHub.</small>
                                <button type="button" onclick={press_merge}>
                                    {chain.length > 1 ? `Merge ${chain.length} PRs` : 'Squash and merge'}
                                    <kbd>{shortcut_label('safe+m')}</kbd>
                                </button>
                            </div>
                        {/if}
                    {/if}
                </div>
            </header>
            <div class="panes">
                <nav aria-label="Changed files">
                    {#each pull.files as file (file.path)}
                        <button
                            type="button"
                            class:on={focused === file.path}
                            class:viewed={viewed[file.path]}
                            onclick={() => focus(file.path)}
                        >
                            <span class="name">{file.path.split('/').at(-1)}</span>
                            {#if viewed[file.path]}<Icon name="check" size={14} />{/if}
                        </button>
                    {/each}
                </nav>
                <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                <div class="diffs" bind:this={scroller} tabindex="0" role="region" aria-label="Overview and diff">
                    <section class="overview">
                        <strong>Overview</strong>
                        <p>{pull.body}</p>
                    </section>
                    {#each pull.files as file (file.path)}
                        <section class="card" class:on={focused === file.path} data-path={file.path}>
                            <div class="card-head">
                                <span class="path">{file.path}</span>
                                {@render stat(file.added, file.removed)}
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={viewed[file.path]}
                                        onchange={() => toggle_viewed(file.path)}
                                    />
                                    Viewed
                                </label>
                            </div>
                            {#if !viewed[file.path]}
                                <pre><code
                                        >{#each file.diff as line, index (index)}<span
                                                class="line"
                                                class:add={line[0] === '+'}
                                                class:remove={line[0] === '-'}
                                                ><span class="sign">{line[0]}</span>{@html highlight_line(
                                                    line.slice(1),
                                                )}</span
                                            >{/each}</code
                                    ></pre>
                            {/if}
                        </section>
                    {/each}
                </div>
            </div>
        {/if}
        <div class="keys" aria-hidden="true">
            {#each pressed ? [pressed] : [] as entry (entry.id)}
                <span
                    class="pressed"
                    in:fly={{ y: 44, duration: still ? 0 : 280 }}
                    out:fly={{ y: -52, duration: still ? 0 : 320 }}
                >
                    <kbd>{entry.key}</kbd>
                    {entry.label}
                </span>
            {/each}
        </div>
    </div>
    <footer>
        <button type="button" class="play" aria-label={playing ? 'Pause' : 'Play'} onclick={toggle_play}>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d={playing ? 'M4 3h3v10H4zM9 3h3v10H9z' : 'M4 2.5l9 5.5-9 5.5z'} fill="currentColor" />
            </svg>
        </button>
        <div class="timeline" style:--at="{(elapsed / DURATION) * 100}%">
            <input
                type="range"
                min="0"
                max={DURATION - 1}
                step="100"
                value={elapsed}
                aria-label="Seek through the review"
                aria-valuetext={STEPS[steps_by(elapsed) - 1]?.label ?? 'Start'}
                onpointerdown={() => (seeking = true)}
                oninput={(event) => seek(event.currentTarget.valueAsNumber)}
                onchange={() => (seeking = false)}
                onpointerup={() => (seeking = false)}
                onpointercancel={() => (seeking = false)}
            />
            {#each STEPS as entry (entry.at)}
                <span class="mark" class:past={entry.at <= elapsed} style:left="{(entry.at / DURATION) * 100}%">
                    <span>{key_label(entry.key)}</span>
                </span>
            {/each}
        </div>
    </footer>
</figure>

{#snippet pull_row(entry: DemoPull)}
    <button
        type="button"
        class="row"
        class:on={target_key === `pull-${entry.number}`}
        onpointermove={() => !playing && (target_key = `pull-${entry.number}`)}
        onclick={() => open_pull(entry.number)}
    >
        <span class="pull-title">
            <span class="state" class:done={merged.includes(entry.number)}>
                {merged.includes(entry.number) ? 'Merged' : 'Open'}
            </span>
            <strong>{entry.title}</strong>
            <ViewedDonut status={progress([entry])} />
        </span>
        <span class="pull-meta">
            #{entry.number} by {entry.author}
            <code>{entry.branch}{entry.base ? ` → ${entry.base}` : ''}</code>
            updated {entry.updated}
        </span>
    </button>
{/snippet}

{#snippet stat(added: number, removed: number)}
    <span class="stat"><ins>+{added}</ins> <del>−{removed}</del></span>
{/snippet}

<style>
    .demo {
        margin: 0;
        border: 1px solid var(--edge);
        border-radius: 6px;
        background: var(--sheet-white);
        font-family: var(--sans);
        font-size: 13px;
        line-height: 1.5;
    }
    .stage {
        position: relative;
        height: 470px;
        display: flex;
        flex-direction: column;
    }
    header {
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
        min-height: 54px;
        padding: 8px 14px;
        border-bottom: 1px solid var(--rule);
    }
    .title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
    }
    .title span,
    .count,
    .pull-meta,
    .hint {
        color: var(--hub-muted);
    }
    .count {
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    .back {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        margin-left: -6px;
        padding: 0;
        border: 0;
        border-radius: 5px;
        background: none;
    }
    .back:hover {
        background: var(--code-bg);
    }

    .list-panes {
        display: grid;
        flex: 1;
        grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
        min-height: 0;
    }
    ul {
        margin: 0;
        padding: 0;
        list-style: none;
    }
    .pulls {
        padding: 10px;
        overflow-y: auto;
    }
    .row {
        display: grid;
        gap: 4px;
        width: 100%;
        padding: 12px 14px;
        border: 0;
        border-radius: 6px;
        background: none;
        text-align: left;
    }
    .row.on {
        background: #e3eafb;
    }
    .pull-title {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 15px;
    }
    .pull-title strong {
        flex: 1;
        min-width: 0;
    }
    .members {
        margin-left: 22px;
        padding-left: 8px;
        border-left: 2px solid var(--edge);
    }
    .caret {
        display: grid;
        margin-left: -4px;
        color: var(--hub-muted);
        transition: transform 0.15s;
    }
    .open .caret {
        transform: rotate(90deg);
    }
    .stack-menu {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 0 4px;
        border: 1px solid var(--rule);
        border-radius: 6px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    .stack-menu button {
        display: grid;
        place-items: center;
        width: 24px;
        height: 30px;
        padding: 0;
        border: 0;
        background: none;
    }
    .stack-menu button:disabled {
        color: var(--edge);
        cursor: default;
    }
    .state.done {
        background: #f3e8ff;
        color: #6d28d9;
    }
    .confirm ol {
        margin: 4px 0;
        padding: 0;
        list-style: none;
    }
    .confirm li {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .state {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 8px;
        border-radius: 99px;
        background: var(--f-green-soft);
        color: var(--f-green);
        font-size: 12px;
        font-weight: 600;
    }
    .pull-meta code {
        margin: 0 4px;
        font: 12px var(--mono);
    }
    .peek {
        padding: 24px;
        overflow-y: auto;
        border-left: 1px solid var(--rule);
        font-size: 14px;
    }
    .peek > strong {
        font-size: 16px;
        line-height: 1.3;
    }
    .peek p {
        margin: 8px 0 18px;
    }
    .peek li {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 7px 0;
        border-top: 1px solid var(--rule);
    }

    .merge-wrap {
        position: relative;
    }
    .merge,
    .confirm button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 34px;
        padding: 0 10px 0 14px;
        border: 0;
        border-radius: 6px;
        background: var(--f-green);
        color: #fff;
        font-weight: 600;
    }
    .merge:hover,
    .confirm button:hover {
        background: #166534;
    }
    .confirm {
        position: absolute;
        top: calc(100% + 6px);
        right: 0;
        z-index: 5;
        display: grid;
        gap: 4px;
        width: 300px;
        padding: 14px;
        border: 1px solid var(--rule);
        border-radius: 8px;
        background: var(--sheet-white);
        box-shadow: 0 12px 32px -8px rgb(19 32 58 / 0.3);
    }
    .confirm small {
        color: var(--hub-muted);
        font-size: 12px;
    }
    .confirm button {
        gap: 8px;
        margin-top: 8px;
    }
    .confirm kbd {
        font: 600 11px var(--sans);
        opacity: 0.85;
    }
    .merged {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 34px;
        padding: 0 14px;
        border-radius: 6px;
        background: #7c3aed;
        color: #fff;
        font-weight: 600;
    }

    .panes {
        display: grid;
        flex: 1;
        grid-template-columns: 210px minmax(0, 1fr);
        min-height: 0;
    }
    nav {
        display: flex;
        flex-direction: column;
        gap: 1px;
        padding: 10px 8px;
        border-right: 1px solid var(--rule);
    }
    nav button {
        display: flex;
        align-items: center;
        justify-content: space-between;
        height: 32px;
        padding: 0 8px;
        border: 0;
        border-radius: 5px;
        background: none;
        text-align: left;
    }
    nav button:hover {
        background: var(--code-bg);
    }
    nav button.on {
        background: #e3eafb;
    }
    nav button.viewed {
        color: var(--hub-muted);
    }
    nav button :global(svg) {
        color: var(--f-green);
    }
    .name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .diffs {
        position: relative;
        padding: 12px;
        overflow-y: auto;
    }
    .overview {
        padding: 4px 4px 16px;
        font-size: 14px;
    }
    .overview p {
        margin: 2px 0 0;
    }
    .card {
        margin-bottom: 10px;
        border: 1px solid var(--rule);
        border-radius: 6px;
        overflow: hidden;
    }
    .card.on {
        border-color: var(--hub-accent);
        box-shadow: 0 0 0 1px var(--hub-accent);
    }
    .card-head {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 38px;
        padding: 0 12px;
    }
    .path {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font: 12px var(--mono);
    }
    .stat {
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    ins,
    del {
        text-decoration: none;
    }
    ins {
        color: var(--f-green);
    }
    del {
        color: var(--danger);
    }
    label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
        cursor: pointer;
    }
    input {
        margin: 0;
        accent-color: var(--ink);
    }
    pre {
        margin: 0;
        padding: 6px 0;
        overflow-x: auto;
        border-top: 1px solid var(--rule);
        font: 12px/20px var(--mono);
    }
    pre code {
        display: block;
        width: max-content;
        min-width: 100%;
        font: inherit;
    }
    .line {
        display: block;
        padding-right: 12px;
        white-space: pre;
    }
    .sign {
        display: inline-block;
        width: 28px;
        color: var(--hub-muted);
        text-align: center;
    }
    .add {
        background: #dcfce7;
    }
    .remove {
        background: #ffe4e6;
    }

    .keys {
        position: absolute;
        right: 16px;
        bottom: 16px;
        z-index: 4;
        display: grid;
        justify-items: end;
        pointer-events: none;
    }
    .pressed {
        display: inline-flex;
        grid-area: 1 / 1;
        align-items: center;
        gap: 12px;
        padding: 10px 18px 10px 10px;
        border-radius: 10px;
        background: var(--ink);
        box-shadow: 0 12px 28px -8px rgb(19 32 58 / 0.5);
        color: #fff;
        font-size: 15px;
        font-weight: 600;
        white-space: nowrap;
    }
    .pressed kbd {
        display: inline-grid;
        place-items: center;
        min-width: 40px;
        height: 38px;
        padding: 0 11px;
        border-radius: 7px;
        background: #fff;
        box-shadow: inset 0 -3px 0 #c2cddf;
        color: var(--ink);
        font: 600 17px var(--sans);
    }

    footer {
        display: flex;
        align-items: center;
        gap: 18px;
        height: 64px;
        padding: 0 24px 0 10px;
        border-top: 1px solid var(--rule);
        border-radius: 0 0 5px 5px;
        background: var(--code-bg);
    }
    .play {
        display: grid;
        flex: none;
        place-items: center;
        width: 40px;
        height: 40px;
        padding: 0;
        border: 0;
        border-radius: 6px;
        background: var(--ink);
        color: #fff;
    }
    .play:hover {
        background: var(--hub-accent);
    }
    .timeline {
        position: relative;
        flex: 1;
        height: 44px;
    }
    /* The thumb's center travels the full track, so it lines up with the marks. */
    .timeline input {
        position: absolute;
        top: 0;
        left: -8px;
        width: calc(100% + 16px);
        height: 28px;
        background: none;
        appearance: none;
        cursor: pointer;
    }
    .timeline::before {
        position: absolute;
        top: 12px;
        right: 0;
        left: 0;
        height: 4px;
        border-radius: 2px;
        background: linear-gradient(90deg, var(--hub-accent) var(--at), var(--edge) var(--at));
        content: '';
    }
    .timeline input::-webkit-slider-thumb {
        position: relative;
        z-index: 1;
        width: 16px;
        height: 16px;
        border: 2px solid #fff;
        border-radius: 50%;
        background: var(--hub-accent);
        box-shadow: 0 1px 4px rgb(19 32 58 / 0.4);
        appearance: none;
    }
    .timeline input::-moz-range-thumb {
        width: 12px;
        height: 12px;
        border: 2px solid #fff;
        border-radius: 50%;
        background: var(--hub-accent);
        box-shadow: 0 1px 4px rgb(19 32 58 / 0.4);
    }
    .mark {
        position: absolute;
        top: 10px;
        width: 2px;
        height: 8px;
        margin-left: -1px;
        background: var(--hub-muted);
        pointer-events: none;
    }
    .mark.past {
        background: var(--hub-accent);
    }
    .mark span {
        position: absolute;
        top: 15px;
        left: 50%;
        color: var(--hub-muted);
        font-size: 12px;
        font-weight: 600;
        line-height: 1.2;
        white-space: nowrap;
        transform: translateX(-50%);
    }
    .mark.past span {
        color: var(--ink);
    }
    @media (max-width: 860px) {
        .list-panes,
        .panes {
            grid-template-columns: minmax(0, 1fr);
        }
        nav,
        .peek {
            display: none;
        }
        header {
            flex-wrap: wrap;
        }
    }
    @media (max-width: 520px) {
        .count,
        .stack-menu {
            display: none;
        }
        .pull-meta code:not(.base) {
            display: none;
        }
        .mark span {
            display: none;
        }
    }
</style>
