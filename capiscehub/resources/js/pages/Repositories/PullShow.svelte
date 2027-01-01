<script lang="ts">
    import { tick, untrack } from 'svelte';
    import { inertia, router } from '@inertiajs/svelte';
    import FileTree from '@/components/FileTree.svelte';
    import Dock from '@/components/focus/Dock.svelte';
    import FocusBar from '@/components/focus/FocusBar.svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import MenuButton from '@/components/focus/MenuButton.svelte';
    import Spinner from '@/components/focus/Spinner.svelte';
    import IdeFileView from '@/components/IdeFileView.svelte';
    import FlavorNotice from '@/components/FlavorNotice.svelte';
    import ImageDiff from '@/components/ImageDiff.svelte';
    import ImageLightbox from '@/components/ImageLightbox.svelte';
    import IdeOverlays from '@/components/IdeOverlays.svelte';
    import RateLimitNotice from '@/components/RateLimitNotice.svelte';
    import MergeButton from '@/components/MergeButton.svelte';
    import StackMergeButton from '@/components/StackMergeButton.svelte';
    import PrDiffTable, { type DiffLayout } from '@/components/PrDiffTable.svelte';
    import RepositorySettingsModal from '@/components/RepositorySettingsModal.svelte';
    import ShortcutHint from '@/components/ShortcutHint.svelte';
    import SymbolPopover from '@/components/SymbolPopover.svelte';
    import {
        build_rich_diff,
        add_symbol_definition,
        build_symbol_index,
        parse_patch_to_hunks,
        symbol_definition,
        type BuiltFileDiff,
        type DiffSide,
        type SymbolDefinition,
        type SymbolInfo,
    } from '@/lib/diff';
    import { build_file_tree, collect_dir_files, tree_file_order, type TreeFileItem } from '@/lib/file_tree';
    import { flavor, flavor_commands, flavor_menu_entry } from '@/lib/flavor.svelte';
    import { xsrf_headers } from '@/lib/http';
    import { is_image_path, is_svg_path } from '@/lib/image_diff';
    import { sign_in_href } from '@/lib/sign_in';
    import { zoomable_images } from '@/lib/lightbox.svelte';
    import { create_load_queue } from '@/lib/load_queue';
    import type { RenderedFile } from '@/lib/rendered';
    import {
        blob_import_sources,
        import_lookups,
        lookup_key,
        resolve_import,
        type ImportSources,
    } from '@/lib/symbol_imports';
    import { render_github_html, render_markdown } from '@/lib/markdown';
    import { describe_staleness, fetch_merge_state, has_conflicts, same_stack, type Mergeability } from '@/lib/merge_state';
    import { line_snippet } from '@/lib/pr_comments';
    import { has_style_blocks, style_only_hunks } from '@/lib/style_hunks';
    import {
        FLAVORS,
        github_blob_api_url,
        has_pseudocode_extension,
        offers_pseudocode,
        parse_view_mode,
        shared_language_label,
        source_language_label,
        type ViewMode,
    } from '@/lib/pseudocode';
    import { empty_filter_message, load_pr_filter, save_pr_filter, type PrFilter } from '@/lib/pr_filter';
    import {
        adjacent_path,
        adjacent_stack_pull,
        apply_viewed_change,
        first_visible_index,
        index_after_viewed,
        most_visible_index,
        nearest_line,
        next_block_index,
        review_key_action,
        revert_viewed_change,
        type ViewedUndoEntry,
    } from '@/lib/review_nav';
    import { is_scroll_pinned, pin_container_scroll, pin_file_offset } from '@/lib/scroll';
    import { shortcut_label } from '@/lib/shortcut_hints.svelte';
    import { is_typing_target, matches_browser_safe_letter } from '@/lib/shortcuts';
    import { close_tab, open_tab, pin_tab, tab_labels, type OpenTabOptions, type TabState } from '@/lib/tabs';
    import { phone_code_entries } from '@/lib/phone_code.svelte';
    import { tidy_menu, type MenuEntry } from '@/lib/menu';
    import { viewport } from '@/lib/viewport.svelte';
    import type {
        BlobResponse,
        Comment,
        CommentSide,
        GitHubPullComment,
        GitHubPullDetail,
        GitHubPullFile,
        MergeMethod,
        PullMergeState,
        PseudocodeFlavor,
        PullStack,
        Repository,
        StackMerge,
        User,
    } from '@/lib/types';
    import { UNCONFIGURED_VIEWED_SETTINGS, reconcile_auto_viewed, type ViewedSettings } from '@/lib/viewed_globs';

    let {
        repository,
        pull,
        files,
        auto_viewed_paths,
        viewed_settings = UNCONFIGURED_VIEWED_SETTINGS,
        viewed_paths = [],
        changed_since_viewed_shas = {},
        changed_since_viewed_base_shas = {},
        pull_node_id = null,
        stack = null,
        merge_methods = ['merge', 'squash', 'rebase'],
        delete_branch_on_merge = false,
        stack_merge = null,
        user,
        github_connected = true,
        pseudocode_flavor = null,
    }: {
        repository: Repository;
        pull: GitHubPullDetail;
        files: GitHubPullFile[];
        auto_viewed_paths: string[];
        viewed_settings?: ViewedSettings;
        viewed_paths?: string[];
        changed_since_viewed_shas?: Record<string, string>;
        changed_since_viewed_base_shas?: Record<string, string>;
        pull_node_id?: string | null;
        stack?: PullStack | null;
        merge_methods?: MergeMethod[];
        delete_branch_on_merge?: boolean;
        stack_merge?: StackMerge | null;
        user?: User | null;
        github_connected?: boolean;
        pseudocode_flavor?: PseudocodeFlavor | null;
    } = $props();

    $effect.pre(() => flavor.init(pseudocode_flavor, Boolean(user)));

    type SavedPosition = { path: string; offset: number; head_sha: string };

    const OVERVIEW_TAB = '__overview__';
    const DIFFSTAT_BLOCKS = 5;
    // Where Shift+J/K land a change block, measured from the top of the diff scroller.
    const CHANGE_BLOCK_LANDING = 96;
    // Height of the sticky file header that covers the top of the All files scroller.
    const STICKY_HEADER_HEIGHT = 44;
    const VIEWED_UNDO_LIMIT = 100;
    const PR_FILTERS = [
        { id: 'all', label: 'All' },
        { id: 'unviewed', label: 'Unviewed' },
        { id: 'viewed', label: 'Viewed' },
        { id: 'flagged', label: 'Flagged' },
    ] as const;

    function read_ls<T>(key: string, fallback: T): T {
        if (typeof localStorage === 'undefined') return fallback;
        try {
            const raw = localStorage.getItem(key);
            return raw ? (JSON.parse(raw) as T) : fallback;
        } catch {
            return fallback;
        }
    }

    function write_ls(key: string, value: unknown): void {
        if (typeof localStorage === 'undefined') return;
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {
            // ignore quota errors
        }
    }

    function read_url_file(): string | undefined {
        if (typeof window === 'undefined') return undefined;
        return new URLSearchParams(window.location.search).get('file') ?? undefined;
    }

    function sync_url_file(path: string | undefined): void {
        if (typeof window === 'undefined' || !path || path === OVERVIEW_TAB) return;
        const url = new URL(window.location.href);
        if (url.searchParams.get('file') === path) return;
        url.searchParams.set('file', path);
        window.history.replaceState(window.history.state, '', url.toString());
    }

    let narrow = $state(typeof window !== 'undefined' ? window.innerWidth < 900 : false);
    let compact = $derived(viewport.compact);
    let overlays = $state<{ open_command: () => void; open_shortcuts: () => void } | null>(null);
    let merge_button = $state<{ press_shortcut: () => boolean } | null>(null);
    // Closing or reopening on GitHub: shown as a status pill until the page reloads with the new state.
    let state_change = $state<{ target: 'open' | 'closed'; error?: string } | null>(null);
    let ide_mode = $state(read_ls<boolean>('capisce:pr:ide-mode', false));
    let global_mode = $state<ViewMode>(parse_view_mode(read_ls<unknown>('capisce:pr:language', null)) ?? 'pseudocode');
    let chosen_layout = $state<DiffLayout>(read_ls<DiffLayout>('capisce:pr:layout', 'split'));
    let sidebar_open = $state(read_ls<boolean>('capisce:pr:sidebar', true));
    let drawer_open = $state(false);
    let settings_open = $state(false);
    let stack_open = $state(false);
    // GitHub's view of the PR when it no longer matches the page (fetched on merge clicks and refocus).
    // Tagged with the pull request it came from: the page is reused when moving between pull requests
    // (e.g. through the stack), and one pull request's state must not hide or replace the next one's.
    let fresh_stack = $state<{ number: number; stack: PullStack | null } | null>(null);
    let stale = $state<{ number: number; notice: string } | null>(null);
    let stale_notice = $derived(stale?.number === pull.number ? stale.notice : null);
    let shown_stack = $derived(fresh_stack?.number === pull.number ? fresh_stack.stack : stack);
    let fresh_mergeability = $state<(Mergeability & { number: number }) | null>(null);
    let merge_pull = $derived(
        fresh_mergeability?.number === pull.number
            ? { ...pull, mergeable: fresh_mergeability.mergeable, mergeable_state: fresh_mergeability.mergeable_state }
            : pull,
    );
    let conflicts = $derived(pull.state === 'open' && !pull.merged && has_conflicts(merge_pull));
    let open_file_menu = $state<string | null>(null);
    let description_open = $state(false);
    // The all-files view's Overview tab; the IDE view has its own overview tab.
    let show_overview = $state(false);
    let files_scroll_top = 0;

    let search = $state('');
    let status_filter = $state<PrFilter>(load_pr_filter());
    let repo_settings_open = $state(false);
    let tab_state = $state<TabState>({ tabs: [OVERVIEW_TAB], active: OVERVIEW_TAB });
    let viewed = $state<Record<string, boolean>>({});
    let flagged = $state<Record<string, boolean>>({});
    let file_modes = $state<Record<string, ViewMode>>({});
    let manual_expanded = $state<Record<string, boolean>>({});
    let full_file_mode = $state<Record<string, boolean>>({});
    let all_changes_mode = $state<Record<string, boolean>>({});
    // Files changed since the user last viewed them; marking one viewed again clears its "Changed" badge.
    let changed_since = $state<Record<string, string>>({});
    let show_deleted_file = $state<Record<string, boolean>>({});
    let copied_path = $state<string | null>(null);
    let pins = $state<Record<string, string[]>>({});
    let reviewed_items = $state<Record<string, string[]>>({});
    // Style-only hunks the repository marks reviewed that the reader unmarked.
    let unmarked_style_hunks = $state<Record<string, string[]>>({});
    let hidden_items = $state<Record<string, string[]>>({});
    let comments = $state<GitHubPullComment[]>([]);
    let viewed_undo = $state.raw<ViewedUndoEntry[]>([]);
    let review_focus = $state.raw<{ kind: 'block'; el: HTMLElement } | { kind: 'file'; path: string } | null>(null);
    // Files outside the pull request opened in the IDE from a symbol popover, shown read-only.
    const CONTEXT_STATUS = 'unchanged';
    let context_files = $state<GitHubPullFile[]>([]);
    let pending_ide_reveal = $state.raw<{ path: string; line: number; offset: number } | null>(null);
    // Shift+J/K past the end of an IDE file: land on the next file's first (or previous file's last) change.
    let pending_ide_block = $state.raw<{ path: string; direction: 1 | -1 } | null>(null);
    // All files: the way the reviewer is moving (j/k, Shift+J/K, scrolling), which `v` continues in.
    let nav_direction: 1 | -1 | null = null;
    let last_all_files_scroll_top = 0;
    let auto_focus_frame: number | null = null;
    let private_comments = $state<Comment[]>([]);
    // Private agent comments need a tracked repository; the first one tracks it (see ensure_repository_id).
    let tracked_repository_id = $state<number | null>(null);
    let repository_id = $derived(repository.id ?? tracked_repository_id);

    let initialized_for = $state<number | null>(null);
    let active_scroll_file = $state<string | undefined>(undefined);
    let all_files_el = $state<HTMLDivElement | null>(null);
    let all_files_inner_el = $state<HTMLDivElement | null>(null);
    let diff_scroll_el = $state<HTMLDivElement | null>(null);
    let tree_scroll_el = $state<HTMLDivElement | null>(null);

    // Raw file cache: `${sha}:${path}` -> string
    let blob_cache = $state<Record<string, string>>({});
    // Rendered pseudocode cache: `${flavor}:${sha}:${path}` -> RenderedFile, or null when the server rendered none
    let rendered_cache = $state<Record<string, RenderedFile | null>>({});
    // Why the server could not render pseudocode: `${flavor}:${sha}:${path}` -> first line of the error
    let transform_errors = $state<Record<string, string>>({});
    let loading_files = $state<Record<string, boolean>>({});
    const in_flight_loads = new Set<string>();

    // Hover symbol popover state
    let hovered_symbol = $state<{ symbol: SymbolInfo; anchor: DOMRect; pinned: boolean } | null>(null);
    let symbol_hide_timer: ReturnType<typeof setTimeout> | null = null;
    let save_pos_timer: ReturnType<typeof setTimeout> | null = null;

    let pr_key = $derived(`${repository.owner}/${repository.name}#${pull.number}`);
    let flag_storage_key = $derived(`capisce:pr-flags:${pr_key}`);
    let viewed_storage_key = $derived(`capisce:pr-viewed:${pr_key}:${pull.head_sha}`);
    let pos_storage_key = $derived(`capisce:pr-pos:${pr_key}`);
    let tabs_storage_key = $derived(`capisce:pr-tabs:${pr_key}`);
    let pins_storage_key = $derived(`capisce:pr-pins:${pr_key}`);
    let reviewed_items_key = $derived(`capisce:pr-reviewed-items:${pr_key}`);
    let unmarked_style_hunks_key = $derived(`capisce:pr-unmarked-style-hunks:${pr_key}`);
    let hidden_items_key = $derived(`capisce:pr-hidden-items:${pr_key}`);
    let folder_storage_key = $derived(`capisce:pr-folders:${pr_key}`);

    let all_paths = $derived(files.map((file) => file.filename));
    let effective_layout = $derived<DiffLayout>(narrow ? 'unified' : chosen_layout);

    function render_key(sha: string, path: string, in_flavor: PseudocodeFlavor = flavor.current): string {
        return `${in_flavor}:${sha}:${path}`;
    }

    // Whether a file's render (or its absence) is known for the current flavor. A file with no preset
    // renders nothing in any flavor, so one flavor's answer covers the others.
    function render_known(sha: string, path: string): boolean {
        if (!has_pseudocode_extension(path) || render_key(sha, path) in rendered_cache) return true;
        return FLAVORS.some((other) => {
            const key = render_key(sha, path, other);
            return key in rendered_cache && rendered_cache[key] === null && !transform_errors[key];
        });
    }

    // The current flavor's pseudocode; while it loads after a switch, the last flavor's stays on screen.
    function rendered_for(sha: string, path: string): RenderedFile | null {
        for (const candidate of [flavor.current, ...FLAVORS]) {
            const key = render_key(sha, path, candidate);
            if (key in rendered_cache) return rendered_cache[key] ?? null;
        }
        return null;
    }

    /** Whether the server renders this file as pseudocode, going by the extension until a blob says. */
    function file_has_pseudocode(file: GitHubPullFile): boolean {
        if (!has_pseudocode_extension(file.filename)) return false;
        const [sha, path] =
            file.status === 'removed' ? [pull.base_sha, file.previous_filename ?? file.filename] : [pull.head_sha, file.filename];
        for (const candidate of [flavor.current, ...FLAVORS]) {
            const key = render_key(sha, path, candidate);
            if (key in rendered_cache) {
                return offers_pseudocode(file.filename, { rendered: rendered_cache[key], transform_error: transform_errors[key] });
            }
        }
        return true;
    }

    let pseudocode_files = $derived(files.filter(file_has_pseudocode));
    let source_label = $derived(shared_language_label(pseudocode_files.map((file) => file.filename)));

    // GitHub's rate limit ran out while loading a file, so the diff falls back to GitHub's patch.
    let rate_limited = $state(false);

    async function fetch_blob_raw(git_ref: string, path: string): Promise<string> {
        const key = `${git_ref}:${path}`;
        if (blob_cache[key] !== undefined && render_known(git_ref, path)) return blob_cache[key]!;
        const in_flavor = flavor.current;
        const response = await fetch(github_blob_api_url(repository.owner, repository.name, git_ref, path, in_flavor));
        if (response.status === 429) rate_limited = true;
        if (response.status === 404) {
            blob_cache = { ...blob_cache, [key]: '' };
            rendered_cache = { ...rendered_cache, [render_key(git_ref, path, in_flavor)]: null };
        }
        if (!response.ok) return '';
        const data = (await response.json()) as BlobResponse;
        const rendered = render_key(git_ref, path, in_flavor);
        blob_cache = { ...blob_cache, [key]: data.raw };
        rendered_cache = { ...rendered_cache, [rendered]: data.rendered ?? null };
        if (data.transform_error) {
            transform_errors = { ...transform_errors, [rendered]: data.transform_error.split('\n')[0]!.trim() };
        }
        return data.raw;
    }

    // A file shown as pseudocode falls back to its source when either side failed to render; say why.
    function pseudocode_error(file: GitHubPullFile, base_sha = pull.base_sha): string | null {
        if (!has_pseudocode_extension(file.filename) || file_mode(file.filename) !== 'pseudocode') return null;
        const base_path = base_sha === pull.base_sha ? (file.previous_filename ?? file.filename) : file.filename;
        const head_error = file.status === 'removed' ? undefined : transform_errors[render_key(pull.head_sha, file.filename)];
        const base_override = base_sha === pull.base_sha ? undefined : base_sha;
        const base_error = !has_base(file, base_override) ? undefined : transform_errors[render_key(base_sha, base_path)];
        return head_error ?? base_error ?? null;
    }

    // Files the pull request didn't change, opened in the IDE to read a definition, only have a head side.
    // A file the pull request adds has a base once it is compared with the version the user viewed.
    function has_base(file: GitHubPullFile, base_override?: string): boolean {
        if (file.status === CONTEXT_STATUS) return false;
        return Boolean(base_override) || file.status !== 'added';
    }

    // A file changed since the user viewed it shows only those changes, unless they asked for all of them.
    function since_viewed_sha(path: string): string | undefined {
        return all_changes_mode[path] ? undefined : changed_since[path];
    }

    // The pull request's base when the user viewed a file it has since changed, when that base has moved on since.
    function since_viewed_base_sha(file: GitHubPullFile): string | undefined {
        if (!since_viewed_sha(file.filename) || !has_base(file)) return undefined;
        return changed_since_viewed_base_shas[file.filename];
    }

    function file_blobs(file: GitHubPullFile, base_override?: string): { sha: string; path: string }[] {
        const pr_base_path = file.previous_filename ?? file.filename;
        const blobs: { sha: string; path: string }[] = [];
        if (has_base(file, base_override)) {
            blobs.push(base_override ? { sha: base_override, path: file.filename } : { sha: pull.base_sha, path: pr_base_path });
        }
        if (file.status !== 'removed') blobs.push({ sha: pull.head_sha, path: file.filename });
        const viewed_base_sha = base_override ? since_viewed_base_sha(file) : undefined;
        if (viewed_base_sha) {
            blobs.push({ sha: viewed_base_sha, path: pr_base_path }, { sha: pull.base_sha, path: pr_base_path });
        }
        return blobs;
    }

    function file_load_key(file: GitHubPullFile, base_override?: string): string {
        return `${flavor.current}:${base_override ?? pull.base_sha}:${pull.head_sha}:${file.filename}`;
    }

    function blob_loaded(sha: string, path: string): boolean {
        return blob_cache[`${sha}:${path}`] !== undefined && render_known(sha, path);
    }

    /** Raster images are drawn from their raw bytes instead of diffed as text. */
    function is_raster_image(file: GitHubPullFile): boolean {
        return is_image_path(file.filename) && !is_svg_path(file.filename);
    }

    function image_sides(file: GitHubPullFile) {
        return {
            base: has_base(file) ? { git_ref: pull.base_sha, path: file.previous_filename ?? file.filename } : null,
            head: file.status === 'removed' ? null : { git_ref: pull.head_sha, path: file.filename },
        };
    }

    function needs_load(file: GitHubPullFile, base_override?: string): boolean {
        if (is_raster_image(file)) return false;
        // The blob response carries the server-rendered pseudocode, so the blobs are all a file needs.
        return file_blobs(file, base_override).some((blob) => !blob_loaded(blob.sha, blob.path));
    }

    // Rendering every line of a huge diff (a generated bundle, a lockfile) can take a phone's browser
    // past its memory limit and crash the tab, so those wait until the reader asks for them.
    const LARGE_DIFF_LINES = 1000;
    let large_diffs_shown = $state<Record<string, boolean>>({});

    // A guess at a diff's height before it's first laid out; the browser remembers the real one afterwards.
    function estimated_diff_height(file: GitHubPullFile): number {
        return Math.min(40_000, (file.additions + file.deletions + 12) * 20);
    }

    function is_large_diff_hidden(file: GitHubPullFile): boolean {
        return file.additions + file.deletions > LARGE_DIFF_LINES && !large_diffs_shown[file.filename];
    }

    async function ensure_file_loaded(file: GitHubPullFile, base_override?: string) {
        const load_key = file_load_key(file, base_override);
        if (in_flight_loads.has(load_key) || !needs_load(file, base_override)) return;

        in_flight_loads.add(load_key);
        loading_files = { ...loading_files, [file.filename]: true };
        try {
            // The blob response carries the server-rendered pseudocode, cached alongside the raw text.
            await Promise.all(file_blobs(file, base_override).map((blob) => fetch_blob_raw(blob.sha, blob.path)));
        } catch {
            // Fall back to GitHub patch if the fetch fails
        } finally {
            in_flight_loads.delete(load_key);
            loading_files = { ...loading_files, [file.filename]: false };
        }
    }

    function file_mode(path: string): ViewMode {
        return file_modes[path] ?? global_mode;
    }

    function toggle_file_mode(path: string) {
        file_modes = { ...file_modes, [path]: file_mode(path) === 'pseudocode' ? 'source' : 'pseudocode' };
    }

    function is_file_expanded(path: string): boolean {
        if (manual_expanded[path] !== undefined) return manual_expanded[path]!;
        return !viewed[path];
    }

    function toggle_file_expanded(path: string) {
        manual_expanded = { ...manual_expanded, [path]: !is_file_expanded(path) };
    }

    /** Whether the file runs past its last hunk; true when we can't tell (head not loaded, pseudocode). */
    function has_lines_below(file: GitHubPullFile, built: BuiltFileDiff): boolean {
        if (file.status === 'removed') return false;
        if (built.pseudocode) return true;
        const head_raw = blob_cache[`${pull.head_sha}:${file.filename}`];
        if (head_raw === undefined) return true;
        const last = Math.max(0, ...built.hunks.flatMap((hunk) => hunk.lines.map((line) => line.new_number ?? 0)));
        return last < head_raw.replace(/\n$/, '').split('\n').length;
    }

    function diff_side(sha: string, path: string, pseudocode: boolean): DiffSide | null {
        const raw = blob_cache[`${sha}:${path}`];
        if (raw === undefined) return null;
        return { raw, rendered: pseudocode && raw ? (rendered_cache[render_key(sha, path)] ?? null) : null };
    }

    function built_diff_for(file: GitHubPullFile): BuiltFileDiff {
        const built = build_diff_for(file);
        if (!viewed_settings.auto_view_style_blocks || !has_style_blocks(file.filename)) return built;
        const since_sha = since_viewed_sha(file.filename);
        const base_raw = has_base(file, since_sha)
            ? blob_cache[`${since_sha ?? pull.base_sha}:${since_sha ? file.filename : (file.previous_filename ?? file.filename)}`]
            : '';
        const head_raw = file.status === 'removed' ? '' : blob_cache[`${pull.head_sha}:${file.filename}`];
        const sides = base_raw !== undefined && head_raw !== undefined ? { base_raw, head_raw } : null;
        return { ...built, style_hunks: style_only_hunks(built.hunks, sides) };
    }

    function build_diff_for(file: GitHubPullFile): BuiltFileDiff {
        const wants_pseudocode = has_pseudocode_extension(file.filename) && file_mode(file.filename) === 'pseudocode';
        const full = Boolean(full_file_mode[file.filename]);
        const since_sha = since_viewed_sha(file.filename);
        const base_sha = since_sha ?? pull.base_sha;
        const base_path = since_sha ? file.filename : (file.previous_filename ?? file.filename);

        const base_raw = has_base(file, since_sha) ? blob_cache[`${base_sha}:${base_path}`] : '';
        const head_raw = file.status === 'removed' ? '' : blob_cache[`${pull.head_sha}:${file.filename}`];
        const viewed_base_sha = since_viewed_base_sha(file);
        const pr_base_path = file.previous_filename ?? file.filename;
        const old_base = viewed_base_sha ? diff_side(viewed_base_sha, pr_base_path, wants_pseudocode) : null;
        const new_base = viewed_base_sha ? diff_side(pull.base_sha, pr_base_path, wants_pseudocode) : null;
        const have_rebase_blobs = !viewed_base_sha || Boolean(old_base && new_base);
        const have_blobs = base_raw !== undefined && head_raw !== undefined && have_rebase_blobs;

        // Both sides in one flavor: while a new flavor loads, the last one both sides have stays on screen.
        const old_key = wants_pseudocode && base_raw ? (shown: PseudocodeFlavor) => render_key(base_sha, base_path, shown) : null;
        const new_key = wants_pseudocode && head_raw ? (shown: PseudocodeFlavor) => render_key(pull.head_sha, file.filename, shown) : null;
        const shown = [flavor.current, ...FLAVORS].find(
            (candidate) => (!old_key || old_key(candidate) in rendered_cache) && (!new_key || new_key(candidate) in rendered_cache),
        );
        const old_rendered = old_key && shown ? (rendered_cache[old_key(shown)] ?? null) : null;
        const new_rendered = new_key && shown ? (rendered_cache[new_key(shown)] ?? null) : null;
        if (have_blobs && (full || since_sha || old_rendered || new_rendered)) {
            const rebase = old_base?.raw && new_base?.raw ? { old_base, new_base } : null;
            const rich = build_rich_diff({ filename: file.filename, base_raw, head_raw, old_rendered, new_rendered, rebase, full });
            // Changes the pseudocode omits (e.g. `mod`/`use` lines) leave its diff empty; show the source diff instead.
            if (rich.pseudocode && rich.hunks.length === 0 && since_sha) {
                const source_rebase = rebase && {
                    old_base: { raw: rebase.old_base.raw, rendered: null },
                    new_base: { raw: rebase.new_base.raw, rendered: null },
                };
                const source = build_rich_diff({ filename: file.filename, base_raw, head_raw, rebase: source_rebase, full });
                return { ...source, pseudocode_unchanged: source.hunks.length > 0 };
            }
            if (rich.pseudocode && rich.hunks.length === 0 && file.patch) {
                return { hunks: parse_patch_to_hunks(file.patch), items: {}, pseudocode_unchanged: true };
            }
            return rich;
        }

        if (file.patch) {
            return { hunks: parse_patch_to_hunks(file.patch), items: {} };
        }
        return { hunks: [], items: {} };
    }

    let head_rendered_map = $derived.by(() => {
        const prefix = render_key(pull.head_sha, '');
        const map: Record<string, RenderedFile> = {};
        for (const [k, v] of Object.entries(rendered_cache)) {
            if (v && k.startsWith(prefix)) map[k.slice(prefix.length)] = v;
        }
        return map;
    });

    // Definitions of names the changed files import from files the pull request leaves alone.
    let imported_definitions = $state<{ key: string; name: string; def: SymbolDefinition }[]>([]);

    let symbols = $derived.by(() => {
        const index = build_symbol_index(head_rendered_map, repository.owner, repository.name, pull.head_sha);
        const key = render_key(pull.head_sha, '');
        for (const entry of imported_definitions) {
            if (entry.key === key) add_symbol_definition(index, entry.name, entry.def);
        }
        return index;
    });

    let comments_by_path = $derived.by(() => {
        const map = new Map<string, GitHubPullComment[]>();
        for (const comment of comments) {
            map.set(comment.path, [...(map.get(comment.path) ?? []), comment]);
        }
        return map;
    });

    // Blob and pseudocode loads go through a queue: the ?file= target (or the IDE tab) first, then cards on
    // screen top to bottom, then cards within a screen or so, then the rest one at a time in the background.
    // Every file costs two blob requests, so three files at once keeps within a browser's per-host limit...
    const LOAD_TIER_SPAN = 100_000;
    const LOAD_IDLE_TIER = 3;
    const load_queue = create_load_queue({
        concurrency: 3,
        idle_from: LOAD_IDLE_TIER * LOAD_TIER_SPAN,
        idle_concurrency: 1,
    });
    const queued_load_positions = new Map<string, { path: string; index: number }>();
    const visible_cards = new Set<string>();
    const near_cards = new Set<string>();
    let card_visibility_known = false;
    let card_observers: IntersectionObserver[] = [];

    function load_priority(path: string, index: number): number {
        const target = ide_mode ? tab_state.active : read_url_file();
        let tier = 2;
        if (path === target) tier = 0;
        else if (card_visibility_known) tier = visible_cards.has(path) ? 1 : near_cards.has(path) ? 2 : LOAD_IDLE_TIER;
        return tier * LOAD_TIER_SPAN + index;
    }

    function reprioritize_loads() {
        load_queue.reprioritize((key) => {
            const position = queued_load_positions.get(key);
            return position ? load_priority(position.path, position.index) : LOAD_IDLE_TIER * LOAD_TIER_SPAN;
        });
    }

    function wanted_loads(): { file: GitHubPullFile; base_override?: string; index: number }[] {
        if (ide_mode) return active_file ? [{ file: active_file, index: 0 }] : [];
        const wanted: { file: GitHubPullFile; base_override?: string; index: number }[] = [];
        filtered_files.forEach((file, index) => {
            if (!is_file_expanded(file.filename) || is_large_diff_hidden(file)) return;
            const since_sha = since_viewed_sha(file.filename);
            if (
                (has_pseudocode_extension(file.filename) && file_mode(file.filename) === 'pseudocode') ||
                full_file_mode[file.filename] ||
                since_sha
            ) {
                wanted.push({ file, base_override: since_sha, index });
            }
        });
        return wanted;
    }

    // Queue loads for the active IDE file or the expanded All files cards. Only the wanted list is tracked:
    // arriving blobs don't re-run this...
    $effect(() => {
        const wanted = wanted_loads();
        // A flavor switch re-queues the same files: their keys include the flavor.
        void flavor.current;
        untrack(() => {
            for (const { file, base_override, index } of wanted) {
                if (!needs_load(file, base_override)) continue;
                const key = file_load_key(file, base_override);
                queued_load_positions.set(key, { path: file.filename, index });
                load_queue.want(key, load_priority(file.filename, index), () =>
                    ensure_file_loaded(file, base_override).finally(() => queued_load_positions.delete(key)),
                );
            }
        });
    });

    const import_sources = new Map<string, ImportSources>();
    const scanned_for_imports = new Set<string>();

    function import_sources_for(sha: string, in_flavor: PseudocodeFlavor): ImportSources {
        const scope = render_key(sha, '', in_flavor);
        let sources = import_sources.get(scope);
        if (!sources) {
            sources = blob_import_sources(repository.owner, repository.name, sha, in_flavor, (path) =>
                untrack(() => rendered_cache[render_key(sha, path, in_flavor)]),
            );
            import_sources.set(scope, sources);
        }
        return sources;
    }

    // Once a changed file renders, look up the names it imports from elsewhere in the repository in the
    // background, so hovering them shows their definitions too (see symbol_imports.ts for what resolves).
    $effect(() => {
        const map = head_rendered_map;
        const sha = pull.head_sha;
        const in_flavor = flavor.current;
        const scope = render_key(sha, '', in_flavor);
        untrack(() => {
            for (const [path, rendered] of Object.entries(map)) {
                if (scanned_for_imports.has(`${scope}${path}`)) continue;
                scanned_for_imports.add(`${scope}${path}`);
                for (const lookup of import_lookups(path, rendered)) {
                    const key = `import:${scope}${lookup_key(lookup)}`;
                    if (scanned_for_imports.has(key)) continue;
                    scanned_for_imports.add(key);
                    load_queue.want(key, LOAD_IDLE_TIER * LOAD_TIER_SPAN, async () => {
                        const found = await resolve_import(lookup, import_sources_for(sha, in_flavor));
                        if (!found) return;
                        const def = symbol_definition(
                            found.path,
                            found.rendered,
                            found.item,
                            repository.owner,
                            repository.name,
                            sha,
                        );
                        if (def) imported_definitions = [...imported_definitions, { key: scope, name: lookup.local, def }];
                    });
                }
            }
        });
    });

    $effect(() => {
        const root = all_files_el;
        if (!root || typeof IntersectionObserver === 'undefined') return;
        const watch = (cards: Set<string>, rootMargin: string) =>
            new IntersectionObserver(
                (entries) => {
                    for (const entry of entries) {
                        const path = (entry.target as HTMLElement).dataset.path;
                        if (!path) continue;
                        if (entry.isIntersecting) cards.add(path);
                        else cards.delete(path);
                    }
                    card_visibility_known = true;
                    reprioritize_loads();
                },
                { root, rootMargin },
            );
        card_observers = [watch(visible_cards, '0px'), watch(near_cards, '150% 0px')];
        for (const card of root.querySelectorAll<HTMLElement>('.file-card')) {
            for (const observer of card_observers) observer.observe(card);
        }
        return () => {
            for (const observer of card_observers) observer.disconnect();
            card_observers = [];
            visible_cards.clear();
            near_cards.clear();
            card_visibility_known = false;
        };
    });

    function observe_card(card: HTMLElement) {
        for (const observer of card_observers) observer.observe(card);
        return {
            destroy() {
                for (const observer of card_observers) observer.unobserve(card);
            },
        };
    }

    // Initialize state when PR changes
    $effect(() => {
        if (initialized_for === pull.number) return;
        initialized_for = pull.number;

        const initial: Record<string, boolean> = {};
        for (const path of auto_viewed_paths) initial[path] = true;
        for (const path of viewed_paths) initial[path] = true;
        // Signed out, the saved choice wins over "viewed by default" globs, so an un-marked file stays unviewed.
        // Signed in, the server already leaves un-marked files out of `auto_viewed_paths`.
        if (!user) {
            Object.assign(initial, read_ls<Record<string, boolean>>(viewed_storage_key, {}));
        }
        viewed = initial;
        changed_since = { ...changed_since_viewed_shas };

        flagged = read_ls<Record<string, boolean>>(flag_storage_key, {});
        pins = read_ls<Record<string, string[]>>(pins_storage_key, {});
        reviewed_items = read_ls<Record<string, string[]>>(reviewed_items_key, {});
        unmarked_style_hunks = read_ls<Record<string, string[]>>(unmarked_style_hunks_key, {});
        hidden_items = read_ls<Record<string, string[]>>(hidden_items_key, {});

        const valid_paths = new Set(files.map((f) => f.filename));
        const saved_tabs = read_ls<TabState>(tabs_storage_key, { tabs: [OVERVIEW_TAB], active: OVERVIEW_TAB });
        const url_file = read_url_file();
        const saved_pos = read_ls<SavedPosition | null>(pos_storage_key, null);
        const fresh_pos = saved_pos && saved_pos.head_sha === pull.head_sha ? saved_pos : null;
        const target_file =
            (url_file && valid_paths.has(url_file) ? url_file : undefined) ??
            (fresh_pos?.path && valid_paths.has(fresh_pos.path) ? fresh_pos.path : undefined);

        const cleaned_tabs = saved_tabs.tabs.filter((t) => t === OVERVIEW_TAB || valid_paths.has(t));
        if (!cleaned_tabs.includes(OVERVIEW_TAB)) cleaned_tabs.unshift(OVERVIEW_TAB);
        if (target_file && !cleaned_tabs.includes(target_file)) cleaned_tabs.push(target_file);
        const active_tab =
            target_file ??
            (saved_tabs.active && cleaned_tabs.includes(saved_tabs.active) ? saved_tabs.active : cleaned_tabs[0]);
        tab_state = { tabs: cleaned_tabs, active: active_tab };
        active_scroll_file = target_file ?? ordered_files[0]?.filename;

        // Fetch GitHub PR review comments
        void fetch(
            `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${pull.number}/comments`,
        )
            .then((r) => (r.ok ? (r.json() as Promise<GitHubPullComment[]>) : []))
            .then((loaded) => {
                comments = loaded;
            })
            .catch(() => {
                comments = [];
            });

        private_comments = [];
        if (user && repository_id !== null) {
            void fetch(`/api/repositories/${repository_id}/comments?pull_number=${pull.number}`)
                .then((r) => (r.ok ? (r.json() as Promise<Comment[]>) : []))
                .then((loaded) => {
                    private_comments = loaded;
                })
                .catch(() => {
                    private_comments = [];
                });
        }

        // Restore reading position with ResizeObserver pinning in All Files mode
        if (!ide_mode && target_file) {
            const offset = fresh_pos && fresh_pos.path === target_file ? fresh_pos.offset : 0;
            void tick().then(() => {
                if (all_files_el) {
                    pin_file_offset(all_files_el, target_file, offset, all_files_inner_el);
                }
            });
        }
    });

    // Persist IDE tabs
    $effect(() => {
        if (initialized_for === pull.number) {
            write_ls(tabs_storage_key, tab_state);
            if (ide_mode && tab_state.active && tab_state.active !== OVERVIEW_TAB) {
                sync_url_file(tab_state.active);
            }
        }
    });

    // Auto-scroll sidebar to keep active file visible
    $effect(() => {
        const current = ide_mode ? tab_state.active : active_scroll_file;
        if (!current || !tree_scroll_el) return;
        const row = tree_scroll_el.querySelector<HTMLElement>(`[data-tree-path="${CSS.escape(current)}"]`);
        if (!row) return;
        const container_rect = tree_scroll_el.getBoundingClientRect();
        const row_rect = row.getBoundingClientRect();
        if (row_rect.top < container_rect.top + 32) {
            tree_scroll_el.scrollTop -= container_rect.top + 32 - row_rect.top + 8;
        } else if (row_rect.bottom > container_rect.bottom) {
            tree_scroll_el.scrollTop += row_rect.bottom - container_rect.bottom + 8;
        }
    });

    function handle_all_files_scroll() {
        if (!all_files_el) return;
        const container_top = all_files_el.getBoundingClientRect().top;
        let current_card: HTMLElement | null = null;
        let current_path: string | undefined;
        // While a jump (j/k, a sidebar click, a deep link) holds its file at the top, that file stays current,
        // even when it is a short collapsed card or too near the end to reach the top.
        if (is_scroll_pinned(all_files_el) && active_scroll_file) {
            current_path = active_scroll_file;
            current_card = document.getElementById(`diff-${active_scroll_file}`);
        }
        if (!current_path) {
            for (const file of filtered_files) {
                const card = document.getElementById(`diff-${file.filename}`);
                if (!card) continue;
                if (card.getBoundingClientRect().top - container_top <= 64) {
                    current_card = card;
                    current_path = file.filename;
                } else {
                    break;
                }
            }
        }
        if (current_path) {
            active_scroll_file = current_path;
        }
        // Scrolling by hand hands focus to the file filling the viewport and sets the way `v` moves on.
        // A jump's pinned scrolling is left alone, so j/k, v and sidebar clicks keep the file they chose.
        const scroll_top = all_files_el.scrollTop;
        const pinned = is_scroll_pinned(all_files_el);
        if (!pinned && scroll_top !== last_all_files_scroll_top) {
            nav_direction = scroll_top > last_all_files_scroll_top ? 1 : -1;
        }
        last_all_files_scroll_top = scroll_top;
        if (!pinned && auto_focus_frame === null) {
            auto_focus_frame = requestAnimationFrame(() => {
                auto_focus_frame = null;
                if (all_files_el && !is_scroll_pinned(all_files_el)) focus_most_visible_file();
            });
        }
        if (save_pos_timer) clearTimeout(save_pos_timer);
        save_pos_timer = setTimeout(() => {
            if (!current_card || !current_path || !all_files_el) return;
            const offset = all_files_el.getBoundingClientRect().top - current_card.getBoundingClientRect().top;
            write_ls(pos_storage_key, { path: current_path, offset: Math.max(0, offset), head_sha: pull.head_sha });
            sync_url_file(current_path);
        }, 300);
    }

    // Every filter the reviewer picks is remembered across PRs; automatic resets (revealing a hidden file) are not.
    function choose_filter(filter: PrFilter) {
        status_filter = filter;
        save_pr_filter(filter);
    }

    function show_all_files() {
        search = '';
        choose_filter('all');
    }

    // Saved settings change which files start viewed: re-apply them without a full page reload.
    function apply_saved_settings() {
        const previous_auto = auto_viewed_paths;
        router.reload({
            only: ['repository', 'viewed_settings', 'auto_viewed_paths', 'viewed_paths'],
            onSuccess: (page) => {
                const next_auto = (page.props.auto_viewed_paths as string[] | undefined) ?? [];
                const manual = (page.props.viewed_paths as string[] | undefined) ?? [];
                viewed = reconcile_auto_viewed(viewed, previous_auto, next_auto, manual);
                if (!user) write_ls(viewed_storage_key, viewed);
            },
        });
    }

    function toggle_flag(path: string) {
        const next = { ...flagged, [path]: !flagged[path] };
        if (!next[path]) delete next[path];
        flagged = next;
        write_ls(flag_storage_key, next);
    }

    // All files lists the diffs in sidebar order (folders first), so the two read top to bottom alike.
    let ordered_files = $derived.by(() => {
        const rank = new Map(tree_file_order(files.map((file) => file.filename)).map((path, index) => [path, index]));
        return [...files].sort((a, b) => (rank.get(a.filename) ?? 0) - (rank.get(b.filename) ?? 0));
    });

    let filtered_files = $derived.by(() => {
        const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return ordered_files.filter((file) => {
            const is_viewed = Boolean(viewed[file.filename]);
            const is_flagged = Boolean(flagged[file.filename]);
            if (status_filter === 'unviewed' && is_viewed) return false;
            if (status_filter === 'viewed' && !is_viewed) return false;
            if (status_filter === 'flagged' && !is_flagged) return false;
            if (words.length === 0) return true;
            const lower = file.filename.toLowerCase();
            return words.every((w) => lower.includes(w));
        });
    });

    let tree_items = $derived<TreeFileItem[]>(
        filtered_files.map((file) => ({
            path: file.filename,
            viewed: Boolean(viewed[file.filename]),
            flagged: Boolean(flagged[file.filename]),
            changed: Boolean(changed_since[file.filename]),
            status: file.status,
            additions: file.additions,
            deletions: file.deletions,
        })),
    );

    let empty_message = $derived(
        filtered_files.length === 0 ? empty_filter_message(status_filter, search, files.length) : null,
    );
    let viewed_count = $derived(files.filter((file) => Boolean(viewed[file.filename])).length);
    let flagged_count = $derived(files.filter((file) => Boolean(flagged[file.filename])).length);
    // Files in sidebar order (folders first), honouring the active filter: what j/k walk in IDE mode.
    let tree_order = $derived(build_file_tree(tree_items).flatMap((node) => collect_dir_files(node).map((item) => item.path)));
    let file_tabs = $derived(tab_state.tabs.filter((tab) => tab !== OVERVIEW_TAB));
    let labels = $derived(tab_labels(file_tabs));
    let active_file = $derived(
        tab_state.active && tab_state.active !== OVERVIEW_TAB
            ? (files.find((file) => file.filename === tab_state.active) ??
              context_files.find((file) => file.filename === tab_state.active) ??
              null)
            : null,
    );
    let rendered_body = $derived(
        pull.body_html
            ? render_github_html(pull.body_html)
            : pull.body
            ? render_markdown(pull.body, {
                  owner: repository.owner,
                  name: repository.name,
                  git_ref: pull.head_sha,
                  file_path: 'README.md',
              })
            : '',
    );

    function select_file(filename: string, options: OpenTabOptions = {}) {
        drawer_open = false;
        if (ide_mode) {
            tab_state = open_tab(tab_state, filename, options);
            sync_url_file(filename);
            return;
        }
        show_overview = false;
        if (!filtered_files.some((f) => f.filename === filename)) {
            status_filter = 'all';
            search = '';
        }
        active_scroll_file = filename;
        sync_url_file(filename);
        void tick().then(() => {
            if (all_files_el) {
                pin_file_offset(all_files_el, filename, 0, all_files_inner_el);
            }
        });
    }

    // The diff line under the mouse, else the first line fully in view, as a new-file line number.
    function diff_view_location(): { path: string; line: number; offset: number } | null {
        if (!all_files_el) return null;
        const container = all_files_el.getBoundingClientRect();
        let row = all_files_el.querySelector<HTMLElement>('tr.line:hover');
        if (!row) {
            const rows = [...all_files_el.querySelectorAll<HTMLElement>('tr.line')];
            const index = first_visible_index(
                rows.map((r) => r.getBoundingClientRect()),
                container.top + STICKY_HEADER_HEIGHT,
                container.bottom,
            );
            row = index === null ? null : (rows[index] ?? null);
        }
        const card = row?.closest<HTMLElement>('.file-card');
        const path = card?.dataset.path;
        if (!row || !card || !path) return null;
        const card_rows = [...card.querySelectorAll<HTMLElement>('tr.line')];
        const line = nearest_line(
            card_rows.map((r) => (r.dataset.line ? Number(r.dataset.line) : null)),
            card_rows.indexOf(row),
        );
        if (line === null) return null;
        return { path, line, offset: row.getBoundingClientRect().top - container.top };
    }

    /**
     * Switches a file between changes-only and the whole file without moving the code being read:
     * the line at `anchor` (else the first line in view) stays at the same height on screen while the
     * extra lines load in above and below it.
     */
    function toggle_full_file(path: string, anchor: HTMLElement | null = null) {
        // Changes-only drops unchanged lines, so anchor on a changed one that will still be there.
        const collapsing = Boolean(full_file_mode[path]);
        const place = all_files_el ? file_place(all_files_el, path, anchor, collapsing) : null;
        full_file_mode = { ...full_file_mode, [path]: !full_file_mode[path] };
        manual_expanded = { ...manual_expanded, [path]: true };
        if (!place || !all_files_el) return;
        const container = all_files_el;
        pin_container_scroll(
            container,
            () => {
                const rows = [...place.card.querySelectorAll<HTMLElement>('tr.line[data-line]')];
                const row = rows.find((r) => Number(r.dataset.line) >= place.line) ?? rows.at(-1);
                if (!row) return;
                const top = container.getBoundingClientRect().top;
                container.scrollTop += row.getBoundingClientRect().top - top - place.offset;
            },
            all_files_inner_el,
        );
    }

    function file_place(
        container: HTMLElement,
        path: string,
        anchor: HTMLElement | null,
        changed_only = false,
    ): { card: HTMLElement; line: number; offset: number } | null {
        const card = [...container.querySelectorAll<HTMLElement>('.file-card')].find((c) => c.dataset.path === path);
        if (!card) return null;
        const rows = [...card.querySelectorAll<HTMLElement>('tr.line')];
        let index: number | null;
        if (anchor) {
            index = rows.findIndex((r) => anchor.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);
            // The expand-down row sits below every line: hold the last line in place instead.
            if (index < 0) index = rows.length > 0 ? rows.length - 1 : null;
        } else {
            const bounds = container.getBoundingClientRect();
            const in_view = (r: HTMLElement) => r.getBoundingClientRect().bottom > bounds.top + STICKY_HEADER_HEIGHT;
            const changed = changed_only
                ? rows.findIndex((r) => in_view(r) && r.querySelector('td.code.add, td.code.delete') && r.dataset.line)
                : -1;
            index =
                changed >= 0 && rows[changed]!.getBoundingClientRect().top < bounds.bottom
                    ? changed
                    : first_visible_index(
                          rows.map((r) => r.getBoundingClientRect()),
                          bounds.top + STICKY_HEADER_HEIGHT,
                          bounds.bottom,
                      );
        }
        if (index === null) return null;
        const line = nearest_line(
            rows.map((r) => (r.dataset.line ? Number(r.dataset.line) : null)),
            index,
        );
        const row = rows[index];
        if (line === null || !row) return null;
        return { card, line, offset: row.getBoundingClientRect().top - container.getBoundingClientRect().top };
    }

    function reveal_ide_line(container: HTMLElement, line: number, offset: number) {
        const find_row = () => {
            const rows = [...container.querySelectorAll<HTMLElement>('tr[data-line]')];
            return rows.find((r) => Number(r.dataset.line) >= line) ?? rows.at(-1);
        };
        pin_container_scroll(
            container,
            () => {
                const row = find_row();
                if (!row) return;
                const container_rect = container.getBoundingClientRect();
                const desired = Math.min(Math.max(offset, 48), Math.max(48, container_rect.height - 48));
                container.scrollTop = Math.max(
                    0,
                    container.scrollTop + (row.getBoundingClientRect().top - container_rect.top) - desired,
                );
            },
            container.firstElementChild instanceof HTMLElement ? container.firstElementChild : null,
        );
        const target = find_row();
        if (!target) return;
        target.classList.add('revealed');
        setTimeout(() => target.classList.remove('revealed'), 2200);
    }

    // Once the IDE file has rows, scroll it to the line carried over from the diff.
    $effect(() => {
        const pending = pending_ide_reveal;
        if (!pending) return;
        if (!ide_mode || tab_state.active !== pending.path) {
            pending_ide_reveal = null;
            return;
        }
        const container = diff_scroll_el;
        if (!container) return;
        void blob_cache[`${pull.head_sha}:${pending.path}`];
        void loading_files[pending.path];
        void tick().then(() => {
            if (pending_ide_reveal !== pending || !container.querySelector('tr[data-line]')) return;
            pending_ide_reveal = null;
            reveal_ide_line(container, pending.line, pending.offset);
        });
    });

    function toggle_ide_mode() {
        const location = ide_mode || show_overview ? null : diff_view_location();
        const was_overview = ide_mode ? tab_state.active === OVERVIEW_TAB : show_overview;
        ide_mode = !ide_mode;
        show_overview = !ide_mode && was_overview;
        write_ls('capisce:pr:ide-mode', ide_mode);
        set_review_focus(null);
        if (ide_mode && was_overview) {
            tab_state = open_tab(tab_state, OVERVIEW_TAB);
        } else if (ide_mode && location) {
            tab_state = open_tab(tab_state, location.path);
            pending_ide_reveal = location;
        } else if (ide_mode && (!tab_state.active || tab_state.active === OVERVIEW_TAB)) {
            const seed = active_scroll_file ?? filtered_files[0]?.filename ?? ordered_files[0]?.filename;
            if (seed) tab_state = open_tab(tab_state, seed);
        } else if (!ide_mode && !was_overview && active_file && active_file.status !== CONTEXT_STATUS) {
            const path = active_file.filename;
            active_scroll_file = path;
            void tick().then(() => {
                if (all_files_el) pin_file_offset(all_files_el, path, 0, all_files_inner_el);
            });
        }
    }

    // Hiding the file list resets its scroll position, so keep it to restore when coming back.
    function set_show_overview(open: boolean) {
        if (open === show_overview) return;
        if (open && all_files_el) files_scroll_top = all_files_el.scrollTop;
        show_overview = open;
        if (!open) {
            void tick().then(() => {
                if (all_files_el) all_files_el.scrollTop = files_scroll_top;
            });
        }
    }

    let overview_shown = $derived(ide_mode ? tab_state.active === OVERVIEW_TAB : show_overview);
    // One-file layout on a phone: the file to come back to from the overview.
    let file_before_overview: string | undefined;

    /** The phone's Overview / Files tabs, in either layout. */
    function set_phone_overview(open: boolean) {
        if (open === overview_shown) return;
        if (!ide_mode) {
            set_show_overview(open);
        } else if (open) {
            file_before_overview = tab_state.active;
            tab_state = open_tab(tab_state, OVERVIEW_TAB);
        } else {
            const path = file_before_overview ?? file_tabs.at(-1) ?? tree_order[0];
            if (path) open_ide_file(path);
        }
    }

    function toggle_sidebar() {
        if (narrow) {
            drawer_open = !drawer_open;
        } else {
            sidebar_open = !sidebar_open;
            write_ls('capisce:pr:sidebar', sidebar_open);
        }
    }

    function set_global_mode(mode: ViewMode) {
        global_mode = mode;
        file_modes = {};
        write_ls('capisce:pr:language', mode);
    }

    function toggle_pseudocode(): boolean {
        if (ide_mode) {
            if (!active_file || !file_has_pseudocode(active_file)) return false;
            toggle_file_mode(active_file.filename);
            return true;
        }
        if (pseudocode_files.length === 0) return false;
        set_global_mode(global_mode === 'pseudocode' ? 'source' : 'pseudocode');
        return true;
    }

    // Picking a flavor means wanting to read pseudocode, so it leaves an all-source view.
    function choose_flavor(next: PseudocodeFlavor) {
        if (global_mode === 'source') set_global_mode('pseudocode');
        void flavor.choose(next);
    }

    function set_layout_mode(layout: DiffLayout) {
        chosen_layout = layout;
        write_ls('capisce:pr:layout', layout);
    }

    async function set_pull_state(target: 'open' | 'closed') {
        state_change = { target };
        try {
            const response = await fetch(
                `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${pull.number}/state`,
                {
                    method: 'PATCH',
                    headers: xsrf_headers({ 'content-type': 'application/json' }),
                    body: JSON.stringify({ state: target }),
                },
            );
            if (!response.ok) {
                const body = (await response.json().catch(() => null)) as { message?: string } | null;
                state_change = { target, error: body?.message ?? `GitHub refused the change (${response.status}).` };
                return;
            }
            router.reload({ only: ['pull', 'stack'], onFinish: () => (state_change = null) });
        } catch {
            state_change = { target, error: 'GitHub could not be reached. Try again.' };
        }
    }

    let status_label = $derived(pull.merged ? 'Merged' : pull.draft ? 'Draft' : pull.state === 'open' ? 'Open' : 'Closed');
    let status_kind = $derived(pull.merged ? 'merged' : pull.draft ? 'draft' : pull.state === 'open' ? 'open' : 'closed');
    let can_change_state = $derived(Boolean(user && github_connected) && !pull.merged);
    let pulls_href = $derived(`/${repository.owner}/${repository.name}/pulls`);

    let stack_entry = $derived.by((): MenuEntry | null => {
        if (!shown_stack) return null;
        return {
            label: 'Stack',
            icon: 'layers',
            value: `${shown_stack.position} of ${shown_stack.pulls.length}`,
            choices_caption: `Base: ${shown_stack.base_branch}`,
            choices: [...shown_stack.pulls].reverse().map((entry) => ({
                label: `#${entry.number} ${entry.title}`,
                sub: entry.head_ref,
                selected: entry.number === pull.number,
                hint: entry.number === stack_parent ? '[' : entry.number === stack_child ? ']' : undefined,
                run: () => router.visit(`/${repository.owner}/${repository.name}/pull/${entry.number}`),
            })),
        };
    });

    let view_entries = $derived<MenuEntry[]>(
        tidy_menu([
            {
                label: 'Layout',
                icon: 'columns',
                hint: shortcut_label('mod+i'),
                value: ide_mode ? 'One file' : 'All files',
                choices: [
                    { label: 'One file at a time', sub: 'Full files, like an editor', selected: ide_mode, run: () => !ide_mode && toggle_ide_mode() },
                    { label: 'All files', sub: 'Every change in one scroll', selected: !ide_mode, run: () => ide_mode && toggle_ide_mode() },
                ],
            },
            pseudocode_files.length > 0 && {
                label: source_label === 'Source' ? 'Show code as' : `Show ${source_label} as`,
                icon: 'code',
                value: global_mode === 'pseudocode' ? 'Pseudocode' : source_label,
                choices: [
                    { label: 'Pseudocode', selected: global_mode === 'pseudocode', run: () => set_global_mode('pseudocode') },
                    { label: source_label, selected: global_mode === 'source', run: () => set_global_mode('source') },
                ],
            },
            // Signed in on a wide screen, the flavor is in the account menu instead.
            (compact || !user) &&
                pseudocode_files.length > 0 &&
                flavor_menu_entry(Boolean(user), choose_flavor),
            ...phone_code_entries(),
            !narrow &&
                !ide_mode && {
                    label: 'Diff layout',
                    icon: 'sliders',
                    value: chosen_layout === 'split' ? 'Split' : 'Unified',
                    choices: [
                        { label: 'Split', selected: chosen_layout === 'split', run: () => set_layout_mode('split') },
                        { label: 'Unified', selected: chosen_layout === 'unified', run: () => set_layout_mode('unified') },
                    ],
                },
        ]),
    );

    let merge_entry = $derived<MenuEntry | false>(
        pull.state === 'open' &&
            !pull.merged && {
                label: shown_stack && shown_stack.position > 1 ? 'Merge stack…' : 'Merge…',
                icon: 'check',
                hint: compact ? undefined : shortcut_label('safe+m'),
                run: () => merge_button?.press_shortcut(),
            },
    );

    let pull_entries = $derived<MenuEntry[]>(
        tidy_menu([
            compact && merge_entry,
            {
                label: compact ? 'Overview' : 'Description',
                icon: 'doc',
                hint: shortcut_label('mod+o'),
                run: () => (compact ? set_phone_overview(true) : ide_mode ? (description_open = true) : set_show_overview(true)),
            },
            stack_entry,
            ...view_entries,
            { kind: 'sep' },
            user && { label: 'Review settings…', icon: 'gear', run: () => (repo_settings_open = true) },
            { label: 'Open on GitHub', icon: 'ext', href: pull.html_url, external: true },
            !compact && merge_entry,
            { label: 'All pull requests', icon: 'list', href: pulls_href },
            !compact && { label: 'Keyboard shortcuts', icon: 'kbd', hint: shortcut_label('mod+/'), run: () => overlays?.open_shortcuts() },
            can_change_state && { kind: 'sep' },
            can_change_state &&
                pull.state === 'open' && {
                    label: 'Close pull request',
                    icon: 'x',
                    choices_caption: 'Close without merging?',
                    choices: [{ label: 'Close pull request', sub: 'You can reopen it later', run: () => void set_pull_state('closed') }],
                },
            can_change_state &&
                pull.state !== 'open' && { label: 'Reopen pull request', icon: 'reload', run: () => void set_pull_state('open') },
            compact && !user && { kind: 'sep' },
            compact && !user && { label: 'Sign in with GitHub', icon: 'user', run: () => (window.location.href = sign_in_href()) },
            compact && user && { kind: 'sep' },
            compact && user && { label: 'Sign out', icon: 'signout', run: () => router.post('/logout') },
        ]),
    );

    // The file the dock and phone file menu act on: the open tab, or the card scrolled into view.
    let current_path = $derived(ide_mode ? (active_file && active_file.status !== CONTEXT_STATUS ? active_file.filename : undefined) : compact && show_overview ? undefined : active_scroll_file);
    let current_file = $derived(current_path ? files.find((file) => file.filename === current_path) : undefined);

    function entries_for_file(file: (typeof files)[number], caption = true): MenuEntry[] {
        const mode = file_mode(file.filename);
        const language = source_language_label(file.filename);
        const file_pins = pins[file.filename] ?? [];
        return tidy_menu([
            caption && { kind: 'caption', label: 'This file' },
            {
                label: flagged[file.filename] ? 'Remove flag' : 'Flag to revisit',
                icon: 'flag',
                on: Boolean(flagged[file.filename]),
                run: () => toggle_flag(file.filename),
            },
            { label: 'Copy path', icon: 'copy', run: () => void copy_file_path(file.filename) },
            file_has_pseudocode(file) && {
                label: 'Show as',
                icon: 'code',
                hint: shortcut_label('mod+.'),
                value: mode === 'pseudocode' ? 'Pseudocode' : language,
                choices: [
                    { label: 'Pseudocode', selected: mode === 'pseudocode', run: () => (file_modes = { ...file_modes, [file.filename]: 'pseudocode' }) },
                    { label: language, selected: mode === 'source', run: () => (file_modes = { ...file_modes, [file.filename]: 'source' }) },
                ],
            },
            !ide_mode && {
                label: full_file_mode[file.filename] ? 'Show changes only' : 'Show the whole file',
                icon: 'expand',
                run: () => toggle_full_file(file.filename),
            },
            file_pins.length > 0 && {
                label: `Close pinned ${language} (${file_pins.length})`,
                icon: 'x',
                run: () => clear_pins_for(file.filename),
            },
            {
                label: 'Open file on GitHub',
                icon: 'ext',
                href: `https://github.com/${repository.owner}/${repository.name}/blob/${pull.head_sha}/${file.filename}`,
                external: true,
            },
        ]);
    }

    let file_entries = $derived(current_file ? entries_for_file(current_file) : []);

    let stack_list_entries = $derived.by((): MenuEntry[] => {
        if (!shown_stack) return [];
        return [
            { kind: 'caption', label: `Stack · ${shown_stack.pulls.length} pull requests onto ${shown_stack.base_branch}` },
            ...[...shown_stack.pulls].reverse().map(
                (entry): MenuEntry => ({
                    label: entry.title,
                    sub: `#${entry.number} · ${entry.head_ref}`,
                    icon: entry.number === pull.number ? 'check' : 'pr',
                    on: entry.number === pull.number,
                    hint: entry.number === stack_parent ? '[' : entry.number === stack_child ? ']' : undefined,
                    href: `/${repository.owner}/${repository.name}/pull/${entry.number}`,
                }),
            ),
        ];
    });

    let dock_entries = $derived<MenuEntry[]>(
        tidy_menu([...file_entries, file_entries.length > 0 && { kind: 'caption', label: 'Pull request' }, ...pull_entries]),
    );

    let page_commands = $derived(
        [...pull_entries, ...file_entries]
            .filter((entry): entry is Extract<MenuEntry, { label: string; kind?: 'item' }> => entry.kind !== 'sep' && entry.kind !== 'caption')
            .flatMap((entry) =>
                entry.choices
                    ? entry.choices.map((choice, index) => ({
                          id: `${entry.label}-${index}`,
                          label: `${entry.label}: ${choice.label}`,
                          hint: choice.selected ? '✓' : undefined,
                          group: 'This pull request',
                          run: choice.run,
                      }))
                    : [
                          {
                              id: entry.label,
                              label: entry.label,
                              hint: entry.hint,
                              group: 'This pull request',
                              run: () => {
                                  if (entry.run) entry.run();
                                  else if (entry.href && entry.external) window.open(entry.href, '_blank', 'noreferrer');
                                  else if (entry.href) router.visit(entry.href);
                              },
                          },
                      ],
            )
            .concat(compact || !user ? [] : flavor_commands()),
    );

    function toggle_current_viewed() {
        if (current_path) toggle_viewed(current_path);
    }

    function pin_file(filename: string) {
        select_file(filename, { pin: true });
    }

    function select_tab_index(index: number) {
        const target = tab_state.tabs[index];
        if (target) tab_state = open_tab(tab_state, target);
    }

    function persist_viewed_remote(paths: string[], mark_viewed: boolean) {
        write_ls(viewed_storage_key, viewed);
        if (!user || paths.length === 0) return;
        void fetch(
            `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${pull.number}/viewed`,
            {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({
                    paths,
                    viewed: mark_viewed,
                    head_sha: pull.head_sha,
                    base_sha: pull.base_sha,
                    pull_node_id,
                }),
            },
        );
    }

    function expand_for_viewed(changes: { paths: string[]; viewed: boolean }[]) {
        const next = { ...manual_expanded };
        for (const change of changes) {
            for (const path of change.paths) next[path] = !change.viewed;
        }
        manual_expanded = next;
    }

    // Every viewed change goes through here so Cmd/Ctrl+Z can revert it (locally and on the server).
    function set_viewed(paths: string[], mark_viewed: boolean) {
        const { next, undo } = apply_viewed_change(viewed, paths, mark_viewed);
        if (!undo) return;
        const changed = Object.keys(undo.previous);
        viewed = next;
        if (mark_viewed) clear_changed_since(changed);
        expand_for_viewed([{ paths: changed, viewed: mark_viewed }]);
        viewed_undo = [...viewed_undo.slice(-(VIEWED_UNDO_LIMIT - 1)), undo];
        persist_viewed_remote(changed, mark_viewed);
    }

    function clear_changed_since(paths: string[]) {
        if (!paths.some((path) => path in changed_since)) return;
        const next = { ...changed_since };
        for (const path of paths) delete next[path];
        changed_since = next;
    }

    function undo_viewed(): boolean {
        const entry = viewed_undo.at(-1);
        if (!entry) return false;
        viewed_undo = viewed_undo.slice(0, -1);
        const { next, now_viewed, now_unviewed } = revert_viewed_change(viewed, entry);
        viewed = next;
        expand_for_viewed([
            { paths: now_viewed, viewed: true },
            { paths: now_unviewed, viewed: false },
        ]);
        persist_viewed_remote(now_viewed, true);
        persist_viewed_remote(now_unviewed, false);
        return true;
    }

    function toggle_viewed(filename: string) {
        set_viewed([filename], !viewed[filename]);
    }

    function toggle_folder_viewed(paths: string[], mark_viewed: boolean) {
        set_viewed(paths, mark_viewed);
    }

    function toggled_list(list: string[], key: string): string[] {
        return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
    }

    function toggle_pin_item(path: string, key: string) {
        const next = { ...pins, [path]: toggled_list(pins[path] ?? [], key) };
        pins = next;
        write_ls(pins_storage_key, next);
    }

    function clear_pins_for(path: string) {
        const next = { ...pins, [path]: [] };
        pins = next;
        write_ls(pins_storage_key, next);
    }

    // What a file shows as reviewed: the reader's marks, plus style-only hunks the repository marks unless unmarked.
    function reviewed_for(path: string, built: BuiltFileDiff): string[] {
        const marked = reviewed_items[path] ?? [];
        const unmarked = unmarked_style_hunks[path] ?? [];
        const auto = (built.style_hunks ?? []).filter((key) => !unmarked.includes(key) && !marked.includes(key));
        return auto.length ? [...marked, ...auto] : marked;
    }

    function set_style_hunk_unmarked(path: string, key: string, unmarked: boolean) {
        const list = (unmarked_style_hunks[path] ?? []).filter((k) => k !== key);
        const next = { ...unmarked_style_hunks, [path]: unmarked ? [...list, key] : list };
        unmarked_style_hunks = next;
        write_ls(unmarked_style_hunks_key, next);
    }

    function toggle_reviewed_item(path: string, key: string, style_hunks: string[] = []) {
        if (style_hunks.includes(key) && !(reviewed_items[path] ?? []).includes(key)) {
            const was_reviewed = !(unmarked_style_hunks[path] ?? []).includes(key);
            set_style_hunk_unmarked(path, key, was_reviewed);
            if (was_reviewed) {
                const next_hid = { ...hidden_items, [path]: (hidden_items[path] ?? []).filter((k) => k !== key) };
                hidden_items = next_hid;
                write_ls(hidden_items_key, next_hid);
            }
            return;
        }
        const was_reviewed = (reviewed_items[path] ?? []).includes(key);
        const next_rev = { ...reviewed_items, [path]: toggled_list(reviewed_items[path] ?? [], key) };
        reviewed_items = next_rev;
        write_ls(reviewed_items_key, next_rev);
        if (was_reviewed) {
            const next_hid = { ...hidden_items, [path]: (hidden_items[path] ?? []).filter((k) => k !== key) };
            hidden_items = next_hid;
            write_ls(hidden_items_key, next_hid);
        }
    }

    function hide_reviewed_item(path: string, key: string, style_hunks: string[] = []) {
        const rev_list = reviewed_items[path] ?? [];
        if (style_hunks.includes(key)) {
            set_style_hunk_unmarked(path, key, false);
        } else if (!rev_list.includes(key)) {
            const next_rev = { ...reviewed_items, [path]: [...rev_list, key] };
            reviewed_items = next_rev;
            write_ls(reviewed_items_key, next_rev);
        }
        const hid_list = hidden_items[path] ?? [];
        if (!hid_list.includes(key)) {
            const next_hid = { ...hidden_items, [path]: [...hid_list, key] };
            hidden_items = next_hid;
            write_ls(hidden_items_key, next_hid);
        }
    }

    function expand_reviewed_item(path: string, key: string) {
        const next_hid = { ...hidden_items, [path]: (hidden_items[path] ?? []).filter((k) => k !== key) };
        hidden_items = next_hid;
        write_ls(hidden_items_key, next_hid);
    }

    async function copy_file_path(path: string) {
        try {
            await navigator.clipboard.writeText(path);
            copied_path = path;
            setTimeout(() => {
                if (copied_path === path) copied_path = null;
            }, 1500);
        } catch {
            // ignore clipboard failure
        }
    }

    async function add_pr_comment(
        path: string,
        input: { line: number; side: 'LEFT' | 'RIGHT'; body: string; in_reply_to?: number },
    ) {
        const res = await fetch(
            `/api/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${pull.number}/comments`,
            {
                method: 'POST',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({
                    ...input,
                    path,
                    commit_id: pull.head_sha,
                }),
            },
        );
        if (!res.ok) throw new Error(`Failed to post comment (${res.status})`);
        const created = (await res.json()) as GitHubPullComment;
        comments = [...comments, created];
    }

    async function ensure_repository_id(): Promise<number> {
        if (repository_id !== null) return repository_id;
        const res = await fetch('/api/repositories', {
            method: 'POST',
            headers: xsrf_headers({ 'content-type': 'application/json' }),
            body: JSON.stringify({ owner: repository.owner, name: repository.name }),
        });
        const data = (await res.json().catch(() => null)) as { id?: number; message?: string } | null;
        if (!res.ok || typeof data?.id !== 'number') {
            throw new Error(data?.message ?? `Could not track this repository (${res.status})`);
        }
        tracked_repository_id = data.id;
        return data.id;
    }

    function private_snippet(file: GitHubPullFile, side: CommentSide, line: number): string | null {
        const base_path = file.previous_filename ?? file.filename;
        const raw =
            side === 'LEFT'
                ? blob_cache[`${pull.base_sha}:${base_path}`]
                : blob_cache[`${pull.head_sha}:${file.filename}`];
        return line_snippet(raw, line);
    }

    // Private comments anchor like GitHub review comments: LEFT lines live in the base commit, RIGHT in the head.
    async function add_private_comment(
        file: GitHubPullFile,
        input: { line: number; side: CommentSide; body: string; parent_id?: number },
    ) {
        const id = await ensure_repository_id();
        const res = await fetch(`/api/repositories/${id}/comments`, {
            method: 'POST',
            headers: xsrf_headers({ 'content-type': 'application/json' }),
            body: JSON.stringify({
                pull_number: pull.number,
                branch: pull.head_ref,
                path: input.side === 'LEFT' ? (file.previous_filename ?? file.filename) : file.filename,
                line: input.line,
                side: input.side,
                commit_sha: input.side === 'LEFT' ? pull.base_sha : pull.head_sha,
                code_snippet: private_snippet(file, input.side, input.line),
                parent_id: input.parent_id ?? null,
                body: input.body,
            }),
        });
        if (!res.ok) throw new Error(`Failed to save comment (${res.status})`);
        private_comments = [...private_comments, (await res.json()) as Comment];
    }

    async function resolve_private_comment(comment_id: number) {
        const res = await fetch(`/api/comments/${comment_id}/resolve`, { method: 'POST', headers: xsrf_headers() });
        if (!res.ok) throw new Error(`Failed to resolve comment (${res.status})`);
        const updated = (await res.json()) as Comment;
        private_comments = private_comments.map((entry) => (entry.id === updated.id ? updated : entry));
    }

    let private_comments_by_path = $derived.by(() => {
        const map = new Map<string, Comment[]>();
        for (const comment of private_comments) {
            map.set(comment.path, [...(map.get(comment.path) ?? []), comment]);
        }
        return map;
    });

    // LEFT comments on a renamed file are stored under its old path.
    function private_comments_for(file: GitHubPullFile): Comment[] {
        const current = private_comments_by_path.get(file.filename) ?? [];
        if (!file.previous_filename || file.previous_filename === file.filename) return current;
        const previous = (private_comments_by_path.get(file.previous_filename) ?? []).filter((c) => c.side === 'LEFT');
        return [...current, ...previous];
    }

    function show_symbol_popover(symbol: SymbolInfo, anchor: DOMRect, pinned: boolean) {
        if (symbol_hide_timer) clearTimeout(symbol_hide_timer);
        hovered_symbol = { symbol, anchor, pinned: pinned || (hovered_symbol?.pinned ?? false) };
    }

    function hide_symbol_soon() {
        if (symbol_hide_timer) clearTimeout(symbol_hide_timer);
        symbol_hide_timer = setTimeout(() => {
            if (hovered_symbol && !hovered_symbol.pinned) hovered_symbol = null;
        }, 180);
    }

    // A definition outside the pull request opens read-only in an IDE tab, scrolled to the definition.
    function open_context_file(def: SymbolDefinition) {
        if (!context_files.some((file) => file.filename === def.path)) {
            context_files = [
                ...context_files,
                {
                    filename: def.path,
                    status: CONTEXT_STATUS,
                    additions: 0,
                    deletions: 0,
                    changes: 0,
                    patch: null,
                    previous_filename: null,
                },
            ];
        }
        if (!ide_mode) {
            ide_mode = true;
            write_ls('capisce:pr:ide-mode', true);
            set_review_focus(null);
        }
        tab_state = open_tab(tab_state, def.path, { pin_current: true });
        sync_url_file(def.path);
        pending_ide_reveal = { path: def.path, line: def.line, offset: 120 };
    }

    function jump_to_symbol(def: SymbolDefinition) {
        hovered_symbol = null;
        if (!files.some((f) => f.filename === def.path)) {
            open_context_file(def);
            return;
        }
        manual_expanded = { ...manual_expanded, [def.path]: true };
        select_file(def.path);
        void tick().then(() => {
            const container = ide_mode ? diff_scroll_el : document.getElementById(`diff-${def.path}`);
            const rows = [...(container?.querySelectorAll<HTMLElement>('tr[data-line]') ?? [])];
            const target = rows.find((r) => Number(r.dataset.line) >= def.line) ?? rows.at(-1);
            if (!target) return;
            target.scrollIntoView({ block: 'center', behavior: 'smooth' });
            target.classList.add('revealed');
            setTimeout(() => target.classList.remove('revealed'), 2200);
        });
    }

    function diffstat_blocks(additions: number, deletions: number): ('added' | 'deleted' | 'neutral')[] {
        const total = additions + deletions;
        let added = additions;
        let deleted = deletions;
        if (total > DIFFSTAT_BLOCKS) {
            added = Math.round((additions / total) * DIFFSTAT_BLOCKS);
            deleted = DIFFSTAT_BLOCKS - added;
        }
        return Array.from({ length: DIFFSTAT_BLOCKS }, (_, i) =>
            i < added ? 'added' : i < added + deleted ? 'deleted' : 'neutral',
        );
    }

    // Keyboard navigation (All files and IDE): j/k next/prev file, Shift+J/K next/prev change block,
    // v (toggle the focused file viewed / mark the focused block's file viewed), Cmd/Ctrl+Z (undo viewed
    // changes), Cmd/Ctrl+W or Alt+W (close active file tab in IDE mode), Cmd/Ctrl+. (pseudocode / source).
    function set_review_focus(next: typeof review_focus) {
        if (review_focus?.kind === 'block') review_focus.el.classList.remove('nav-focus');
        if (next?.kind === 'block') next.el.classList.add('nav-focus');
        review_focus = next;
    }

    function nav_container(): HTMLElement | null {
        return ide_mode ? diff_scroll_el : all_files_el;
    }

    function change_blocks(container: HTMLElement): HTMLElement[] {
        return [...container.querySelectorAll<HTMLElement>('tr[data-change-block="true"]')];
    }

    function focus_change_block(container: HTMLElement, target: HTMLElement) {
        set_review_focus({ kind: 'block', el: target });
        const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTo({ top: container.scrollTop + top - CHANGE_BLOCK_LANDING, behavior: 'smooth' });
        target.classList.add('nav-highlight');
        setTimeout(() => target.classList.remove('nav-highlight'), 900);
    }

    function jump_change_block(direction: 1 | -1) {
        const container = nav_container();
        if (!container) return;
        nav_direction = direction;
        const blocks = change_blocks(container);
        const container_rect = container.getBoundingClientRect();
        const tops = blocks.map((el) => el.getBoundingClientRect().top - container_rect.top);
        const focused_index = review_focus?.kind === 'block' ? blocks.indexOf(review_focus.el) : -1;
        const index = next_block_index({
            tops,
            landing: CHANGE_BLOCK_LANDING,
            direction,
            viewport_height: container_rect.height,
            focused_index: focused_index >= 0 ? focused_index : undefined,
        });
        if (index !== null) {
            focus_change_block(container, blocks[index]!);
            return;
        }
        // The IDE shows one file at a time: past its last (first) change, continue into the next (previous) file.
        if (!ide_mode) return;
        const next = adjacent_path(tree_order, tab_state.active, direction);
        if (!next) return;
        open_ide_file(next);
        pending_ide_block = { path: next, direction };
    }

    // Once the next IDE file has rendered, land on its first (or, going back, last) change block.
    $effect(() => {
        const pending = pending_ide_block;
        if (!pending) return;
        if (!ide_mode || tab_state.active !== pending.path) {
            pending_ide_block = null;
            return;
        }
        const container = diff_scroll_el;
        if (!container) return;
        void blob_cache[`${pull.head_sha}:${pending.path}`];
        void loading_files[pending.path];
        void tick().then(() => {
            if (pending_ide_block !== pending || !container.querySelector('tr[data-line]')) return;
            pending_ide_block = null;
            const blocks = change_blocks(container);
            const target = pending.direction === 1 ? blocks[0] : blocks.at(-1);
            if (target) focus_change_block(container, target);
        });
    });

    function in_view(el: HTMLElement): boolean {
        const container = nav_container();
        if (!container || !el.isConnected) return false;
        const view = container.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return rect.bottom > view.top && rect.top < view.bottom;
    }

    function mark_focused_viewed(): boolean {
        const focus = review_focus;
        if (ide_mode) {
            const path = active_file?.filename;
            if (!path) return false;
            if (focus?.kind === 'block' && diff_scroll_el?.contains(focus.el)) {
                set_viewed([path], true);
                set_review_focus({ kind: 'file', path });
                return true;
            }
            // The IDE shows a single file, so v without a focused block toggles that file.
            toggle_viewed(path);
            set_review_focus({ kind: 'file', path });
            return true;
        }
        if (!focus || !all_files_el) return false;
        // Captured before the change: under the Unviewed filter the file leaves the list.
        const order = filtered_files.map((file) => file.filename);
        if (focus.kind === 'block') {
            const path = focus.el.closest<HTMLElement>('.file-card')?.dataset.path;
            if (!path || !in_view(focus.el)) return false;
            set_viewed([path], true);
            focus_after_viewed(path, order);
            return true;
        }
        const card = document.getElementById(`diff-${focus.path}`);
        if (!card || !in_view(card)) return false;
        const path = focus.path;
        toggle_viewed(path);
        if (viewed[path]) focus_after_viewed(path, order);
        return true;
    }

    // After `v`, focus moves on to the next file in the direction the reviewer was moving.
    function focus_after_viewed(path: string, order: string[]) {
        const index = order.indexOf(path);
        const next_index = index_after_viewed(index, order.length, nav_direction);
        const next = next_index === null ? path : order[next_index]!;
        if (next_index !== null) nav_direction = next_index > index ? 1 : -1;
        set_review_focus({ kind: 'file', path: next });
        active_scroll_file = next;
        sync_url_file(next);
        void tick().then(() => {
            if (all_files_el) pin_file_offset(all_files_el, next, 0, all_files_inner_el);
        });
    }

    // All files: focus the file filling most of the viewport, so j/k and v work without clicking first.
    function focus_most_visible_file() {
        if (ide_mode || !all_files_el) return;
        const focus = review_focus;
        if (focus?.kind === 'block' && in_view(focus.el)) return;
        const view = all_files_el.getBoundingClientRect();
        const rects = filtered_files.map(
            (file) => document.getElementById(`diff-${file.filename}`)?.getBoundingClientRect() ?? { top: 0, bottom: 0 },
        );
        const index = most_visible_index(rects, view.top, view.bottom);
        const path = index === null ? undefined : filtered_files[index]?.filename;
        if (!path || (focus?.kind === 'file' && focus.path === path)) return;
        set_review_focus({ kind: 'file', path });
    }

    // Nothing focused in All files (first load, a click, leaving the IDE): focus the most visible file.
    $effect(() => {
        if (ide_mode || !all_files_el || review_focus) return;
        void filtered_files;
        void tick().then(() => {
            if (!review_focus) focus_most_visible_file();
        });
    });

    function open_ide_file(path: string) {
        tab_state = open_tab(tab_state, path);
        sync_url_file(path);
        void tick().then(() => {
            if (diff_scroll_el) diff_scroll_el.scrollTop = 0;
        });
    }

    function jump_file(direction: 1 | -1) {
        if (ide_mode) {
            const next = adjacent_path(tree_order, tab_state.active, direction);
            if (!next) return;
            set_review_focus({ kind: 'file', path: next });
            open_ide_file(next);
            return;
        }
        if (filtered_files.length === 0) return;
        nav_direction = direction;
        const focus = review_focus;
        const current =
            focus?.kind === 'file'
                ? focus.path
                : focus?.kind === 'block'
                  ? focus.el.closest<HTMLElement>('.file-card')?.dataset.path
                  : active_scroll_file;
        const idx = current ? filtered_files.findIndex((f) => f.filename === current) : -1;
        const next_idx =
            idx < 0
                ? 0
                : Math.max(0, Math.min(filtered_files.length - 1, idx + direction));
        const next_file = filtered_files[next_idx];
        if (!next_file) return;
        set_review_focus({ kind: 'file', path: next_file.filename });
        select_file(next_file.filename);
    }

    function handle_window_keydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        const typing = is_typing_target(event.target);

        // Browsers only hand Cmd/Ctrl+W to the page in installed-app windows, so Alt+W (matched by
        // physical key, since Option+W types a character on macOS) is the fallback in a normal tab.
        if (ide_mode && matches_browser_safe_letter(event, 'w', typing)) {
            if (tab_state.active && tab_state.active !== OVERVIEW_TAB) {
                event.preventDefault();
                tab_state = close_tab(tab_state, tab_state.active);
            }
            return;
        }

        if (typing) return;

        // Merge: press twice, like clicking Merge and then confirming. Alt+M (by physical key) works
        // where the browser or OS keeps Cmd+M (macOS minimizes the window).
        if (matches_browser_safe_letter(event, 'm', typing)) {
            if (merge_button?.press_shortcut()) event.preventDefault();
            return;
        }

        if (mod && !event.shiftKey && !event.altKey) {
            const key = event.key.toLowerCase();
            if (key === 'z' && undo_viewed()) event.preventDefault();
            if (key === '.' && toggle_pseudocode()) event.preventDefault();
            return;
        }
        // j/k: next/prev file; Shift+J/K: next/prev change block; v: mark viewed; [ / ]: stack parent / child.
        switch (review_key_action(event)) {
            case 'next_block':
            case 'prev_block':
                event.preventDefault();
                jump_change_block(event.key.toLowerCase() === 'j' ? 1 : -1);
                return;
            case 'next_file':
            case 'prev_file':
                event.preventDefault();
                jump_file(event.key.toLowerCase() === 'j' ? 1 : -1);
                return;
            case 'mark_viewed':
                if (mark_focused_viewed()) event.preventDefault();
                return;
            case 'stack_parent':
                if (go_to_stack_pull(-1)) event.preventDefault();
                return;
            case 'stack_child':
                if (go_to_stack_pull(1)) event.preventDefault();
                return;
            default:
                return;
        }
    }

    let stack_numbers = $derived(shown_stack?.pulls.map((entry) => entry.number) ?? []);
    let stack_parent = $derived(adjacent_stack_pull(stack_numbers, pull.number, -1));
    let stack_child = $derived(adjacent_stack_pull(stack_numbers, pull.number, 1));

    // The IDE / All files choice lives in localStorage, so the next PR opens in the same view.
    function go_to_stack_pull(direction: 1 | -1): boolean {
        const target = direction === -1 ? stack_parent : stack_child;
        if (target === null) return false;
        stack_open = false;
        router.visit(`/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pull/${target}`);
        return true;
    }

    function apply_fresh_state(fresh: PullMergeState) {
        // A late answer for a pull request the user has already left.
        if (fresh.number !== pull.number) return;
        fresh_mergeability = { number: pull.number, mergeable: fresh.mergeable, mergeable_state: fresh.mergeable_state };
        const notice = describe_staleness(pull, fresh);
        stale = notice ? { number: pull.number, notice } : null;
        // No stack in the answer means GitHub couldn't list open pull requests: keep the page's.
        if (fresh.stack === undefined) return;
        fresh_stack = same_stack(stack, fresh.stack) ? null : { number: pull.number, stack: fresh.stack };
    }

    // GitHub rebases and retargets stacked PRs when the ones below merge (e.g. via its "Merge stack"),
    // so re-check after the tab has been in the background for a while.
    const REVALIDATE_AFTER_MS = 30_000;
    let hidden_at: number | null = null;
    function handle_visibility() {
        if (document.visibilityState === 'hidden') {
            hidden_at = Date.now();
            return;
        }
        const away = hidden_at === null ? 0 : Date.now() - hidden_at;
        hidden_at = null;
        if (away < REVALIDATE_AFTER_MS || !user || pull.state !== 'open') return;
        void fetch_merge_state(repository, pull.number).then((fresh) => {
            if (fresh) apply_fresh_state(fresh);
        });
    }

    // GitHub computes mergeability in the background and reports null until it has, which is common
    // right after a push or a base merge. Ask again briefly so conflicts show without a reload.
    const MERGEABILITY_RETRY_MS = 2500;
    const MERGEABILITY_ATTEMPTS = 4;
    $effect(() => {
        const number = pull.number;
        if (!user || pull.state !== 'open' || pull.merged || pull.mergeable !== null) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const check = async (attempt: number) => {
            const fresh = await fetch_merge_state(repository, number);
            if (cancelled || number !== pull.number) return;
            if (fresh) apply_fresh_state(fresh);
            if (fresh?.mergeable === null && attempt + 1 < MERGEABILITY_ATTEMPTS) {
                timer = setTimeout(() => void check(attempt + 1), MERGEABILITY_RETRY_MS);
            }
        };
        timer = setTimeout(() => void check(0), MERGEABILITY_RETRY_MS);
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    });

    let merge_unavailable_reason = $derived(
        !user ? 'Sign in to merge' : !github_connected ? 'Reconnect GitHub to merge' : null,
    );

    let progress_circumference = 2 * Math.PI * 6;
    let progress_dash = $derived(
        files.length === 0 ? 0 : (viewed_count / files.length) * progress_circumference,
    );
</script>

<svelte:document onvisibilitychange={handle_visibility} />

<svelte:window
    onkeydown={handle_window_keydown}
    onresize={() => {
        narrow = window.innerWidth < 900;
    }}
    onpointerdown={(e) => {
        const target = e.target as HTMLElement | null;
        if (review_focus) set_review_focus(null);
        if (hovered_symbol && !target?.closest('.symbol-popover') && !target?.closest('.symbol-ref')) {
            hovered_symbol = null;
        }
    }}
/>

<svelte:head>
    <title>#{pull.number} {pull.title} · {repository.owner}/{repository.name} · Capisce Hub</title>
</svelte:head>

<FocusBar
    back={{ href: pulls_href, label: 'Pull requests' }}
    {user}
    {github_connected}
    menu={pull_entries}
    menu_header={{ title: pull.title, sub: `${repository.owner}/${repository.name} · #${pull.number}`, icon: 'pr' }}
    on_command={() => overlays?.open_command()}
    on_title={() => set_phone_overview(true)}
>
    {#snippet title()}
        {#if !compact}<span class="state-chip {status_kind}"><span class="dot"></span>{status_label}</span>{/if}
        <span class="bar-title" title={pull.title}>{pull.title}</span>
        {#if !compact}<a href={pull.html_url} target="_blank" rel="noreferrer" class="bar-number">#{pull.number}</a>{/if}
    {/snippet}
    {#snippet sub()}
        {#if compact}
            <div class="view-tabs" role="tablist" aria-label="Pull request view">
                <button type="button" role="tab" class="view-tab" aria-selected={overview_shown} onclick={() => set_phone_overview(true)}>
                    Overview
                </button>
                <button type="button" role="tab" class="view-tab" aria-selected={!overview_shown} onclick={() => set_phone_overview(false)}>
                    Files <span class="view-tab-count">{files.length}</span>
                </button>
            </div>
            <span class="spacer"></span>
            <span>#{pull.number}</span>
            <span class="state-chip {status_kind}"><span class="dot"></span>{status_label}</span>
        {:else}
        {#if shown_stack}
            {@const pull_base = `/${repository.owner}/${repository.name}/pull`}
            <div class="stack-menu">
                <button
                    type="button"
                    class="stack-step"
                    disabled={stack_parent === null}
                    title={stack_parent === null ? 'Bottom of the stack' : `Parent PR #${stack_parent} ([)`}
                    aria-label="Parent pull request"
                    onclick={() => go_to_stack_pull(-1)}
                >
                    ‹
                    {#if stack_parent !== null}<ShortcutHint combo="[" placement="bottom" />{/if}
                </button>
                <MenuButton entries={stack_list_entries} label="Pull requests in this stack" variant="chip" bind:open={stack_open}>
                    Stack {shown_stack.position}/{shown_stack.pulls.length}
                    <Icon name="down" size={14} />
                </MenuButton>
                <button
                    type="button"
                    class="stack-step"
                    disabled={stack_child === null}
                    title={stack_child === null ? 'Top of the stack' : `Child PR #${stack_child} (])`}
                    aria-label="Child pull request"
                    onclick={() => go_to_stack_pull(1)}
                >
                    ›
                    {#if stack_child !== null}<ShortcutHint combo="]" placement="bottom" />{/if}
                </button>
            </div>
        {/if}
        {/if}
    {/snippet}
    {#snippet actions()}
        {@render primary_actions()}
    {/snippet}
    {#snippet compact_actions()}
        <!-- The row below already says Closed or Merged; closing and reopening report in a strip under the bar. -->
        {#if !state_change && !pull.merged && (pull.state === 'open' || can_change_state)}
            {@render primary_actions()}
        {/if}
    {/snippet}
</FocusBar>

{#snippet overview_article()}
    <article class="overview">
        <h1>{pull.title}</h1>
        <p class="overview-meta">
            Opened by <strong>{pull.user_login}</strong> ·
            <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code> ·
            {pull.changed_files} changed {pull.changed_files === 1 ? 'file' : 'files'} ·
            <span class="stat-add">+{pull.additions}</span>
            <span class="stat-del">−{pull.deletions}</span>
        </p>
        {#if rendered_body}
            <div class="markdown-body" use:zoomable_images>
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                {@html rendered_body}
            </div>
        {:else}
            <p class="empty-body">No description provided.</p>
        {/if}
    </article>
{/snippet}

{#snippet primary_actions()}
    {#if state_change}
        <span class="state-change" class:failed={Boolean(state_change.error)} role="status">
            {#if state_change.error}
                <Icon name="warn" size={15} /> {state_change.error}
                <button type="button" class="link-btn" onclick={() => (state_change = null)}>Dismiss</button>
            {:else}
                <Spinner size={13} /> {state_change.target === 'closed' ? 'Closing pull request…' : 'Reopening pull request…'}
            {/if}
        </span>
    {:else if pull.state !== 'open' && !pull.merged}
        {#if can_change_state}
            <button type="button" class="reopen-btn" onclick={() => void set_pull_state('open')}>
                <Icon name="reload" size={15} /> Reopen
            </button>
        {:else}
            <span class="state-chip closed big"><span class="dot"></span>Closed</span>
        {/if}
    {:else}
        <!-- A stacked pull request merges with the ones below it: merging it alone would land it on its parent's branch. -->
        {#if shown_stack && shown_stack.position > 1 && !pull.merged}
            <StackMergeButton
                bind:this={merge_button}
                {repository}
                {pull}
                stack={shown_stack}
                {merge_methods}
                {delete_branch_on_merge}
                initial_run={stack_merge}
                unavailable_reason={merge_unavailable_reason}
                on_fresh_state={apply_fresh_state}
            />
        {:else}
            <MergeButton
                bind:this={merge_button}
                {repository}
                pull={merge_pull}
                {merge_methods}
                unavailable_reason={merge_unavailable_reason}
                on_fresh_state={apply_fresh_state}
            />
        {/if}
    {/if}
{/snippet}

{#if compact && state_change}
    <div class="state-strip">{@render primary_actions()}</div>
{/if}

{#if conflicts}
    <div class="conflict-notice" role="status">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
                fill="currentColor"
                d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"
            />
        </svg>
        <span>
            {#if compact}
                Conflicts with <code>{pull.base_ref}</code> block merging.
            {:else}
                This branch has conflicts with <code>{pull.base_ref}</code> that must be resolved before it can be merged.
            {/if}
        </span>
        <a href="{pull.html_url}/conflicts" target="_blank" rel="noreferrer" class="conflict-link">Resolve on GitHub ↗</a>
    </div>
{/if}

{#if rate_limited}
    <RateLimitNotice signed_in={Boolean(user)} banner />
{/if}

{#if stale_notice}
    <div class="stale-notice" role="status">
        <span>{stale_notice}</span>
        <button type="button" class="topbar-btn" onclick={() => router.reload()}>Reload</button>
        <button type="button" class="link-btn" onclick={() => (stale = null)}>Dismiss</button>
    </div>
{/if}

<div class="workbench" class:collapsed={!sidebar_open && !narrow}>
    {#if (sidebar_open && !narrow) || (narrow && drawer_open)}
        <aside class="sidebar" class:drawer={narrow}>
            <div class="sidebar-header">
                <input type="search" placeholder="Filter changed files…" bind:value={search} />
                <div class="filter-pills" role="group" aria-label="Filter changed files">
                    {#each PR_FILTERS as option, index (option.id)}
                        <button
                            type="button"
                            class="filter-pill"
                            class:active={status_filter === option.id}
                            title="{option.label} ({index + 1})"
                            onclick={() => choose_filter(option.id)}
                        >
                            {option.label}
                            <ShortcutHint combo={String(index + 1)} />
                        </button>
                    {/each}
                </div>
            </div>
            <div class="tree-scroll" bind:this={tree_scroll_el}>
                <div class="overview-row" class:active={ide_mode ? tab_state.active === OVERVIEW_TAB : show_overview}>
                    <button
                        type="button"
                        class="overview-btn"
                        onclick={() => {
                            drawer_open = false;
                            if (ide_mode) tab_state = open_tab(tab_state, OVERVIEW_TAB);
                            else set_show_overview(true);
                        }}
                    >
                        <span class="pr-pill">PR</span>
                        <span>Overview</span>
                    </button>
                </div>
                <FileTree
                    items={tree_items}
                    active={ide_mode ? tab_state.active : show_overview ? undefined : active_scroll_file}
                    can_track={true}
                    default_expand_all={true}
                    storage_key={folder_storage_key}
                    force_expand={Boolean(search.trim()) || status_filter !== 'all'}
                    on_select={(path) => select_file(path)}
                    on_pin={pin_file}
                    on_toggle_viewed={toggle_viewed}
                    on_toggle_folder_viewed={toggle_folder_viewed}
                    on_toggle_flag={toggle_flag}
                />
                {#if empty_message}
                    <div class="filter-empty">
                        <p>{empty_message}</p>
                        <button type="button" class="filter-empty-btn" onclick={show_all_files}>Show all files</button>
                    </div>
                {/if}
            </div>
        </aside>
        {#if narrow && drawer_open}
            <button
                type="button"
                class="drawer-backdrop"
                aria-label="Close file sidebar"
                onclick={() => (drawer_open = false)}
            ></button>
        {/if}
    {/if}

    <section class="editor-area">
        {#if ide_mode}
            {#if !compact}
            <div class="tabbar" role="tablist">
                <button
                    type="button"
                    class="icon-btn sidebar-toggle"
                    title="Toggle sidebar ({shortcut_label('mod+b')})"
                    onclick={toggle_sidebar}
                >
                    ☰
                    <ShortcutHint combo="mod+b" placement="bottom" />
                </button>
                <div class="tabs-strip">
                    {#each tab_state.tabs as path (path)}
                        {@const is_overview = path === OVERVIEW_TAB}
                        {@const label = is_overview ? { name: `PR #${pull.number}` } : (labels.get(path) ?? { name: path })}
                        <div
                            role="tab"
                            tabindex="0"
                            aria-selected={tab_state.active === path}
                            class="tab"
                            class:active={tab_state.active === path}
                            class:viewed={!is_overview && Boolean(viewed[path])}
                            class:preview={!is_overview && tab_state.preview === path}
                            onclick={() => (tab_state = open_tab(tab_state, path))}
                            ondblclick={() => !is_overview && (tab_state = pin_tab(tab_state, path))}
                            onauxclick={(e) => {
                                if (!is_overview && e.button === 1) {
                                    e.preventDefault();
                                    tab_state = close_tab(tab_state, path);
                                }
                            }}
                            onkeydown={(event) => event.key === 'Enter' && (tab_state = open_tab(tab_state, path))}
                        >
                            <span>{label.name}</span>
                            {#if !is_overview && label.folder}<span class="tab-folder">{label.folder}</span>{/if}
                            {#if !is_overview && flagged[path]}<span class="tab-flag" title="Flagged">⚑</span>{/if}
                            {#if !is_overview && viewed[path]}<span class="tab-viewed" title="Viewed">✓</span>{/if}
                            {#if !is_overview && tab_state.active === path}
                                <ShortcutHint combo="safe+w" placement="inline" />
                            {/if}
                            {#if !is_overview}
                                <button
                                    type="button"
                                    class="tab-close"
                                    aria-label="Close {label.name}"
                                    title="Close ({shortcut_label('safe+w')})"
                                    onclick={(event) => {
                                        event.stopPropagation();
                                        tab_state = close_tab(tab_state, path);
                                    }}
                                >
                                    ×
                                </button>
                            {/if}
                        </div>
                    {/each}
                </div>
                <div class="toolbar-end">
                    {#if flagged_count > 0}
                        <button
                            type="button"
                            class="toolbar-flags"
                            onclick={() => choose_filter(status_filter === 'flagged' ? 'all' : 'flagged')}
                        >
                            ⚑ {flagged_count}
                        </button>
                    {/if}
                    <svg class="progress-ring" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                        <circle class="progress-track" cx="8" cy="8" r="6" />
                        <circle
                            class="progress-value"
                            cx="8"
                            cy="8"
                            r="6"
                            stroke-dasharray="{progress_dash} {progress_circumference}"
                            transform="rotate(-90 8 8)"
                        />
                    </svg>
                    <span class="viewed-counter"><strong>{viewed_count}/{files.length}</strong></span>
                </div>
            </div>
            {/if}

            {#if active_file}
                {@const is_viewed = Boolean(viewed[active_file.filename])}
                {@const is_context = active_file.status === CONTEXT_STATUS}
                {@const mode = file_mode(active_file.filename)}
                {@const language = source_language_label(active_file.filename)}
                {@const base_path = active_file.previous_filename ?? active_file.filename}
                {@const head_raw = active_file.status === 'removed' ? '' : (blob_cache[`${pull.head_sha}:${active_file.filename}`] ?? '')}
                {@const base_raw = is_context ? head_raw : active_file.status === 'added' ? '' : (blob_cache[`${pull.base_sha}:${base_path}`] ?? '')}
                {@const new_rendered = rendered_for(pull.head_sha, active_file.filename)}
                <div class="file-header ide-file-header" class:compact>
                    {#if is_context}
                        <span class="context-badge" title="This file isn't part of the pull request">Not in this PR</span>
                    {:else}
                        <label class="viewed-btn" class:checked={is_viewed} title="Mark viewed (v)">
                            <input type="checkbox" checked={is_viewed} onchange={() => toggle_viewed(active_file.filename)} />
                            Viewed
                            <ShortcutHint combo="v" placement="inline" />
                        </label>
                    {/if}
                    <span class="file-path" title={active_file.filename}>
                        {#if active_file.previous_filename && active_file.previous_filename !== active_file.filename}
                            {active_file.previous_filename} →
                        {/if}
                        {active_file.filename}
                    </span>
                    <button
                        type="button"
                        class="icon-btn"
                        title="Copy file path"
                        onclick={() => void copy_file_path(active_file.filename)}
                    >
                        {copied_path === active_file.filename ? '✓' : '⧉'}
                    </button>
                    {#if file_has_pseudocode(active_file)}
                        <button
                            type="button"
                            class="lang-chip"
                            title="Switch Pseudocode / {language} ({shortcut_label('mod+.')})"
                            onclick={() => toggle_file_mode(active_file.filename)}
                        >
                            {mode === 'pseudocode' ? 'Pseudocode' : language}
                            <ShortcutHint combo="mod+." placement="bottom" />
                        </button>
                    {/if}
                    <span class="spacer"></span>
                    {#if !compact && !is_context}
                        <span class="file-step">
                            <button type="button" class="icon-btn" title="Previous file (k)" aria-label="Previous file" onclick={() => jump_file(-1)}>
                                <Icon name="back" size={16} />
                            </button>
                            <button type="button" class="icon-btn" title="Next file (j)" aria-label="Next file" onclick={() => jump_file(1)}>
                                <Icon name="right" size={16} />
                            </button>
                        </span>
                    {/if}
                    {#if is_context}
                        <a class="context-github" href={`https://github.com/${repository.owner}/${repository.name}/blob/${pull.head_sha}/${active_file.filename}`} target="_blank" rel="noopener">View on GitHub</a>
                    {:else}
                        <button
                            type="button"
                            class="flag-header-btn"
                            class:flagged={Boolean(flagged[active_file.filename])}
                            onclick={() => toggle_flag(active_file.filename)}
                        >
                            ⚑ {flagged[active_file.filename] ? 'Flagged' : 'Flag'}
                        </button>
                        <span class="diffstat">
                            <span class="stat-add">+{active_file.additions}</span>
                            <span class="stat-del">−{active_file.deletions}</span>
                            <span class="diffstat-blocks">
                                {#each diffstat_blocks(active_file.additions, active_file.deletions) as block, i (i)}
                                    <span class="diffstat-block {block}"></span>
                                {/each}
                            </span>
                        </span>
                    {/if}
                </div>
                <div class="diff-scroll" bind:this={diff_scroll_el}>
                    {#if is_image_path(active_file.filename) && (is_raster_image(active_file) || active_file.status === 'removed')}
                        <ImageDiff owner={repository.owner} name={repository.name} {...image_sides(active_file)} />
                    {:else if active_file.status === 'removed'}
                        <p class="empty">This file was deleted in this PR.</p>
                    {:else if loading_files[active_file.filename] && !head_raw}
                        <div class="loading-skeleton" role="status" aria-label="Loading file">
                            <span class="loading-label"><Spinner size={12} /> Loading {active_file.filename.slice(active_file.filename.lastIndexOf('/') + 1)}…</span>
                            {#each [72, 48, 86, 64, 38, 80, 56] as width, i (i)}<i style="width: {width}%"></i>{/each}
                        </div>
                    {:else}
                        {@const transform_error = pseudocode_error(active_file)}
                        {#if transform_error}
                            <p class="since-banner transform-error" title={transform_error}>
                                Couldn't render pseudocode: {transform_error}. Showing {language}.
                            </p>
                        {/if}
                        {#if is_svg_path(active_file.filename) && !is_context}
                            <ImageDiff owner={repository.owner} name={repository.name} {...image_sides(active_file)} />
                        {/if}
                        <IdeFileView
                            filename={active_file.filename}
                            {base_raw}
                            {head_raw}
                            old_rendered={is_context ? new_rendered : rendered_for(pull.base_sha, base_path)}
                            {new_rendered}
                            show_pseudocode={mode === 'pseudocode'}
                            {symbols}
                            pins={pins[active_file.filename] ?? []}
                            comments={comments_by_path.get(active_file.filename) ?? []}
                            private_comments={(private_comments_by_path.get(active_file.filename) ?? []).filter((c) => c.side !== 'LEFT')}
                            can_comment={Boolean(user && github_connected) && !is_context}
                            can_comment_private={Boolean(user) && !is_context}
                            on_add_comment={(input) => add_pr_comment(active_file.filename, input)}
                            on_add_private_comment={(input) => add_private_comment(active_file, input)}
                            on_resolve_private_comment={resolve_private_comment}
                            on_toggle_pin={(key) => toggle_pin_item(active_file.filename, key)}
                            on_symbol_hover={show_symbol_popover}
                            on_symbol_leave={hide_symbol_soon}
                            on_symbol_jump={jump_to_symbol}
                        />
                    {/if}
                </div>
            {:else}
                <div class="overview-scroll">{@render overview_article()}</div>
            {/if}
        {:else}
            {#if !compact}
            <div class="files-toolbar">
                <button
                    type="button"
                    class="icon-btn"
                    title="Show or hide file tree ({shortcut_label('mod+b')})"
                    onclick={toggle_sidebar}
                >
                    ☰
                    <ShortcutHint combo="mod+b" placement="bottom" />
                </button>
                <div class="view-tabs" role="tablist" aria-label="Pull request view">
                    <button
                        type="button"
                        role="tab"
                        class="view-tab"
                        aria-selected={show_overview}
                        title="Overview ({shortcut_label('mod+o')})"
                        onclick={() => set_show_overview(true)}
                    >
                        Overview
                        {#if !show_overview}<ShortcutHint combo="mod+o" placement="bottom" />{/if}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        class="view-tab"
                        aria-selected={!show_overview}
                        title="Files changed ({shortcut_label('mod+o')})"
                        onclick={() => set_show_overview(false)}
                    >
                        Files changed <span class="view-tab-count">{files.length}</span>
                        {#if show_overview}<ShortcutHint combo="mod+o" placement="bottom" />{/if}
                    </button>
                </div>
                {#if flagged_count > 0}
                    <button
                        type="button"
                        class="toolbar-flags"
                        class:active={status_filter === 'flagged'}
                        onclick={() => choose_filter(status_filter === 'flagged' ? 'all' : 'flagged')}
                    >
                        ⚑ {flagged_count} flagged
                    </button>
                {/if}
                <span class="spacer"></span>
                <svg class="progress-ring" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                    <circle class="progress-track" cx="8" cy="8" r="6" />
                    <circle
                        class="progress-value"
                        cx="8"
                        cy="8"
                        r="6"
                        stroke-dasharray="{progress_dash} {progress_circumference}"
                        transform="rotate(-90 8 8)"
                    />
                </svg>
                <span class="viewed-counter">
                    <strong>{viewed_count} / {files.length}</strong> viewed
                    {#if viewed_undo.length > 0}<ShortcutHint combo="mod+z" placement="bottom" />{/if}
                </span>
                <MenuButton entries={view_entries} label="View settings" icon="sliders" bind:open={settings_open} />
            </div>
            {/if}

            {#if show_overview}
                <div class="overview-scroll">{@render overview_article()}</div>
            {/if}
            <div class="all-files-scroll" hidden={show_overview} bind:this={all_files_el} onscroll={handle_all_files_scroll}>
                <div class="all-files-inner" bind:this={all_files_inner_el}>
                    {#if empty_message}
                        <div class="filter-empty">
                            <p>{empty_message}</p>
                            <button type="button" class="filter-empty-btn" onclick={show_all_files}>Show all files</button>
                        </div>
                    {/if}
                    {#each filtered_files as file (file.filename)}
                        {@const is_viewed = Boolean(viewed[file.filename])}
                        {@const expanded = is_file_expanded(file.filename)}
                        {@const mode = file_mode(file.filename)}
                        {@const language = source_language_label(file.filename)}
                        {@const full = Boolean(full_file_mode[file.filename])}
                        {@const since_sha = changed_since[file.filename]}
                        {@const since_active = Boolean(since_sha && !all_changes_mode[file.filename])}
                        {@const hide_deleted = file.status === 'removed' && !show_deleted_file[file.filename]}
                        {@const large_hidden = is_large_diff_hidden(file)}
                        {@const built = expanded && !hide_deleted && !large_hidden ? built_diff_for(file) : null}
                        {@const file_pins = pins[file.filename] ?? []}
                        {@const file_focused = review_focus?.kind === 'file' && review_focus.path === file.filename}
                        <section
                            class="file-card"
                            class:viewed={is_viewed}
                            class:focused={file_focused}
                            id="diff-{file.filename}"
                            data-path={file.filename}
                            use:observe_card
                        >
                            <header class="file-header sticky-header">
                                <button
                                    type="button"
                                    class="icon-btn"
                                    aria-label={expanded ? 'Collapse file' : 'Expand file'}
                                    onclick={() => toggle_file_expanded(file.filename)}
                                >
                                    {expanded ? '⌄' : '›'}
                                </button>
                                <span class="file-path" title={file.filename}>
                                    {#if file.previous_filename && file.previous_filename !== file.filename}
                                        {file.previous_filename} →
                                    {/if}
                                    {file.filename}
                                </span>
                                <button
                                    type="button"
                                    class="icon-btn"
                                    title="Copy file path"
                                    onclick={() => void copy_file_path(file.filename)}
                                >
                                    {copied_path === file.filename ? '✓' : '⧉'}
                                </button>
                                <button
                                    type="button"
                                    class="icon-btn"
                                    title={full ? 'Show changes only' : 'Show the whole file'}
                                    onclick={() => toggle_full_file(file.filename)}
                                >
                                    {full ? '⇳' : '⇕'}
                                </button>
                                {#if file_has_pseudocode(file)}
                                    <button
                                        type="button"
                                        class="lang-chip"
                                        title="Switch Pseudocode / {language} for this file"
                                        onclick={() => toggle_file_mode(file.filename)}
                                    >
                                        {loading_files[file.filename] && mode === 'pseudocode'
                                            ? 'Pseudocode…'
                                            : mode === 'pseudocode'
                                              ? 'Pseudocode'
                                              : language}
                                        {#if file.filename === active_scroll_file}
                                            <ShortcutHint combo="mod+." placement="bottom" />
                                        {/if}
                                    </button>
                                {/if}
                                {#if since_sha}
                                    <button
                                        type="button"
                                        class="since-chip"
                                        class:active={since_active}
                                        title={since_active ? 'Show all changes in this file' : 'Show only changes since you viewed this file'}
                                        onclick={() => {
                                            all_changes_mode = { ...all_changes_mode, [file.filename]: since_active };
                                            manual_expanded = { ...manual_expanded, [file.filename]: true };
                                        }}
                                    >
                                        {since_active ? 'Since viewed' : 'All changes'}
                                    </button>
                                {/if}
                                <span class="spacer"></span>
                                {#if flagged[file.filename]}
                                    <span class="header-flag" title="Flagged to revisit">⚑</span>
                                {/if}
                                <span class="diffstat" title="{file.additions} additions, {file.deletions} deletions">
                                    <span class="stat-add">+{file.additions}</span>
                                    <span class="stat-del">−{file.deletions}</span>
                                    <span class="diffstat-blocks">
                                        {#each diffstat_blocks(file.additions, file.deletions) as block, i (i)}
                                            <span class="diffstat-block {block}"></span>
                                        {/each}
                                    </span>
                                </span>
                                <label class="viewed-btn" class:checked={is_viewed} title="Mark viewed (v when focused with j/k)">
                                    <input
                                        type="checkbox"
                                        checked={is_viewed}
                                        onchange={() => toggle_viewed(file.filename)}
                                    />
                                    Viewed
                                    {#if file_focused}<ShortcutHint combo="v" placement="inline" />{/if}
                                </label>
                                <MenuButton
                                    entries={open_file_menu === file.filename ? entries_for_file(file, false) : []}
                                    label="More file actions"
                                    header={{ title: file.filename.slice(file.filename.lastIndexOf('/') + 1), sub: file.filename, icon: 'file' }}
                                    bind:open={() => open_file_menu === file.filename, (v) => (open_file_menu = v ? file.filename : open_file_menu === file.filename ? null : open_file_menu)}
                                />
                            </header>

                            {#if expanded}
                                {#if hide_deleted}
                                    <div class="deleted-notice">
                                        <span>This file was deleted.</span>
                                        <button
                                            type="button"
                                            class="link-btn"
                                            onclick={() =>
                                                (show_deleted_file = { ...show_deleted_file, [file.filename]: true })}
                                        >
                                            Expand to see deleted contents
                                        </button>
                                    </div>
                                {:else if large_hidden}
                                    <div class="deleted-notice large-diff-notice">
                                        <span>
                                            This diff is large ({(file.additions + file.deletions).toLocaleString()} changed
                                            lines), so it isn't shown until you ask.
                                        </span>
                                        <button
                                            type="button"
                                            class="link-btn"
                                            onclick={() =>
                                                (large_diffs_shown = { ...large_diffs_shown, [file.filename]: true })}
                                        >
                                            Load diff
                                        </button>
                                    </div>
                                {:else if is_raster_image(file)}
                                    <ImageDiff owner={repository.owner} name={repository.name} {...image_sides(file)} />
                                {:else if built && built.hunks.length > 0}
                                    {@const transform_error = pseudocode_error(file, since_active ? since_sha : undefined)}
                                    <div
                                        class="diff-body"
                                        data-pseudocode={built.pseudocode ? 'true' : undefined}
                                        style:--estimated-height="{estimated_diff_height(file)}px"
                                    >
                                        {#if is_svg_path(file.filename)}
                                            <ImageDiff owner={repository.owner} name={repository.name} {...image_sides(file)} />
                                        {/if}
                                        {#if transform_error}
                                            <p class="since-banner transform-error" title={transform_error}>
                                                Couldn't render pseudocode: {transform_error}. Showing the {language} diff.
                                            </p>
                                        {/if}
                                        {#if built.pseudocode_unchanged}
                                            <p class="since-banner">
                                                The pseudocode is unchanged; these changes only affect lines it leaves out. Showing the {language} diff.
                                            </p>
                                        {/if}
                                        {#if since_active && since_sha && built.hunks.length === 0}
                                            <p class="since-banner">
                                                Nothing changed here since you last marked this viewed (<code>{since_sha.slice(0, 7)}</code>).
                                            </p>
                                        {:else if since_active && since_sha}
                                            <p class="since-banner">
                                                Showing changes since you last marked this viewed (<code>{since_sha.slice(0, 7)}</code>).
                                            </p>
                                        {/if}
                                        <PrDiffTable
                                            hunks={built.hunks}
                                            filename={file.filename}
                                            pseudocode={built.pseudocode}
                                            layout={effective_layout}
                                            {narrow}
                                            {symbols}
                                            items={built.items}
                                            pins={file_pins}
                                            reviewed_items={reviewed_for(file.filename, built)}
                                            style_hunks={built.style_hunks}
                                            hidden_items={hidden_items[file.filename] ?? []}
                                            comments={comments_by_path.get(file.filename) ?? []}
                                            private_comments={private_comments_for(file)}
                                            can_comment={Boolean(user && github_connected)}
                                            can_comment_private={Boolean(user)}
                                            on_add_comment={(input) => add_pr_comment(file.filename, input)}
                                            on_add_private_comment={(input) => add_private_comment(file, input)}
                                            on_resolve_private_comment={resolve_private_comment}
                                            on_toggle_pin={(key) => toggle_pin_item(file.filename, key)}
                                            on_toggle_reviewed_item={(key) => toggle_reviewed_item(file.filename, key, built.style_hunks)}
                                            on_hide_reviewed_item={(key) => hide_reviewed_item(file.filename, key, built.style_hunks)}
                                            on_expand_reviewed_item={(key) => expand_reviewed_item(file.filename, key)}
                                            more_below={has_lines_below(file, built)}
                                            on_expand={full
                                                ? undefined
                                                : (anchor) => toggle_full_file(file.filename, anchor)}
                                            on_symbol_hover={show_symbol_popover}
                                            on_symbol_leave={hide_symbol_soon}
                                            on_symbol_jump={jump_to_symbol}
                                        />
                                    </div>
                                {:else if loading_files[file.filename]}
                                    <div class="loading-skeleton" role="status" aria-label="Loading diff">
                                        <span class="loading-label"><Spinner size={12} /> Loading diff…</span>
                                        {#each [64, 82, 46, 70] as width, i (i)}<i style="width: {width}%"></i>{/each}
                                    </div>
                                {:else}
                                    <p class="empty">
                                        {!file.patch
                                            ? 'Binary file or diff too large to display inline.'
                                            : 'No visible changes in this file.'}
                                    </p>
                                {/if}
                            {/if}
                        </section>
                    {/each}
                </div>
            </div>
        {/if}
    </section>
</div>

{#if description_open}
    <button
        type="button"
        class="desc-backdrop"
        aria-label="Close description"
        onclick={() => (description_open = false)}
    ></button>
    <aside class="desc-drawer">
        <div class="desc-header">
            <strong>PR #{pull.number} Description</strong>
            <button type="button" class="icon-btn" onclick={() => (description_open = false)}>×</button>
        </div>
        <div class="desc-body">
            <h2>{pull.title}</h2>
            <p class="overview-meta">
                Opened by <strong>{pull.user_login}</strong> ·
                <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code> ·
                <span class="stat-add">+{pull.additions}</span>
                <span class="stat-del">−{pull.deletions}</span>
            </p>
            {#if rendered_body}
                <div class="markdown-body" use:zoomable_images>
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                    {@html rendered_body}
                </div>
            {:else}
                <p class="empty-body">No description provided.</p>
            {/if}
        </div>
    </aside>
{/if}

<ImageLightbox />
<FlavorNotice />

{#if hovered_symbol}
    <SymbolPopover
        symbol={hovered_symbol.symbol}
        anchor={hovered_symbol.anchor}
        on_enter={() => {
            if (symbol_hide_timer) clearTimeout(symbol_hide_timer);
        }}
        on_leave={hide_symbol_soon}
        on_jump={jump_to_symbol}
        on_close={() => (hovered_symbol = null)}
    />
{/if}

<IdeOverlays
    bind:this={overlays}
    {page_commands}
    owner={repository.owner}
    name={repository.name}
    files={all_paths}
    filters={[...PR_FILTERS]}
    can_toggle_ide={true}
    on_select_file={(path) => select_file(path, { pin: true, pin_current: true })}
    on_select_tab_index={select_tab_index}
    on_select_filter={(id) => choose_filter(id as PrFilter)}
    on_toggle_sidebar={toggle_sidebar}
    on_toggle_ide={toggle_ide_mode}
    on_toggle_overview={ide_mode ? undefined : () => set_show_overview(!show_overview)}
    stack_navigation={Boolean(shown_stack)}
>
    {#snippet overview()}
        <article class="overview">
            <h1 class="peek-pr-title">#{pull.number} {pull.title}</h1>
            <p class="overview-meta">
                Opened by <strong>{pull.user_login}</strong> ·
                <code>{pull.head_ref}</code> → <code>{pull.base_ref}</code> ·
                <span class="stat-add">+{pull.additions}</span>
                <span class="stat-del">−{pull.deletions}</span>
            </p>
            {#if rendered_body}
                <div class="markdown-body" use:zoomable_images>
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                    {@html rendered_body}
                </div>
            {:else}
                <p class="empty-body">No description provided.</p>
            {/if}
        </article>
    {/snippet}
</IdeOverlays>

{#if compact}
    {@const ring_c = 2 * Math.PI * 10}
    {@const current_viewed = Boolean(current_path && viewed[current_path])}
    <Dock label="Review">
        <button type="button" class="f-dock-btn" class:active={drawer_open} aria-label="Changed files" onclick={toggle_sidebar}>
            <Icon name="files" size={24} />
            {#if flagged_count > 0}<span class="f-dock-badge">{flagged_count}</span>{/if}
        </button>
        <span class="f-dock-spacer"></span>
        <button type="button" class="f-dock-btn" aria-label="Previous file" onclick={() => jump_file(-1)}>
            <Icon name="back" size={24} />
        </button>
        <button
            type="button"
            class="vbig"
            class:on={current_viewed}
            aria-pressed={current_path ? current_viewed : undefined}
            onclick={() => (current_path ? toggle_current_viewed() : overview_shown ? set_phone_overview(false) : jump_file(1))}
        >
            <svg class="vring" viewBox="0 0 26 26" aria-hidden="true">
                <circle class="t" cx="13" cy="13" r="10" />
                <circle
                    class="v"
                    cx="13"
                    cy="13"
                    r="10"
                    stroke-dasharray="{files.length ? (viewed_count / files.length) * ring_c : 0} {ring_c}"
                    transform="rotate(-90 13 13)"
                />
                {#if current_viewed}<path class="ck" d="M8.5 13.2l3 3 6-6.4" />{/if}
            </svg>
            <span>
                {current_path ? (current_viewed ? 'Viewed' : 'Mark viewed') : viewed_count > 0 ? 'Continue review' : 'Start review'}
                <small>{viewed_count} of {files.length}</small>
            </span>
        </button>
        <button type="button" class="f-dock-btn" aria-label="Next file" onclick={() => jump_file(1)}>
            <Icon name="right" size={24} />
        </button>
        <span class="f-dock-spacer"></span>
        <MenuButton
            entries={dock_entries}
            label="More actions"
            variant="touch"
            header={current_file
                ? {
                      title: current_file.filename.slice(current_file.filename.lastIndexOf('/') + 1),
                      sub: `${current_file.filename.slice(0, current_file.filename.lastIndexOf('/') + 1) || '/'} · +${current_file.additions} −${current_file.deletions}`,
                      icon: 'file',
                  }
                : { title: pull.title, sub: `#${pull.number} · ${pull.head_ref} → ${pull.base_ref}`, icon: 'pr' }}
        />
    </Dock>
{/if}

<RepositorySettingsModal
    {repository}
    settings={viewed_settings}
    bind:open={repo_settings_open}
    preview_files={files.map((file) => ({ path: file.filename, status: file.status }))}
    on_saved={apply_saved_settings}
/>

<style>
    .state-chip {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 5px;
        height: 22px;
        padding: 0 8px;
        border-radius: 99px;
        background: var(--f-green-soft);
        color: var(--f-green);
        font-size: 12px;
        font-weight: 600;
    }
    .state-chip .dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
    .state-chip.draft { background: var(--f-panel); color: var(--muted); }
    .state-chip.merged { background: #f3e8ff; color: #7e22ce; }
    .state-chip.closed { background: #ffebe9; color: var(--danger); }
    .state-chip.big { height: 34px; padding: 0 12px; border-radius: 9px; }
    .bar-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .bar-number { color: var(--muted); font-weight: 600; }
    .state-change {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        height: 34px;
        padding: 0 12px;
        border-radius: 9px;
        background: var(--f-panel);
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
    }
    .state-change.failed { max-width: 420px; overflow: hidden; background: #ffebe9; color: var(--danger); text-overflow: ellipsis; }
    .state-strip { padding: 6px 8px; }
    .state-strip .state-change { display: flex; height: auto; min-height: 34px; max-width: none; white-space: normal; }
    .reopen-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 34px;
        padding: 0 14px;
        border: 0;
        border-radius: 9px;
        background: var(--f-ink);
        color: #fff;
        font-size: 13px;
        font-weight: 600;
    }
    .reopen-btn:hover { background: #2a2c31; }
    .file-step { display: inline-flex; gap: 2px; }
    .loading-skeleton { display: flex; flex-direction: column; gap: 10px; padding: 18px 20px; }
    .loading-label { display: inline-flex; align-items: center; gap: 8px; margin-bottom: 4px; color: var(--muted); font-size: 12.5px; }
    .loading-skeleton i {
        display: block;
        height: 11px;
        border-radius: 6px;
        background: linear-gradient(90deg, var(--f-panel) 0%, var(--f-panel-2) 40%, var(--f-panel) 80%);
        background-size: 300% 100%;
        animation: skeleton-sheen 1.3s ease-in-out infinite;
    }
    @keyframes skeleton-sheen {
        from { background-position: 100% 0; }
        to { background-position: -100% 0; }
    }
    .vbig {
        display: inline-flex;
        align-items: center;
        gap: 9px;
        height: 48px;
        padding: 0 16px 0 10px;
        border: 0;
        border-radius: 16px;
        background: var(--f-panel);
        color: var(--text);
        font-size: 14px;
        font-weight: 700;
        white-space: nowrap;
        transition: background 0.2s, color 0.2s;
    }
    .vbig.on { background: var(--f-green); color: #fff; }
    .vbig span { line-height: 1.15; text-align: left; }
    .vbig small { display: block; font-size: 11px; font-weight: 500; opacity: 0.7; }
    .vring { width: 26px; height: 26px; flex: none; fill: none; stroke-width: 3; }
    .vring .t { stroke: #d4d4d8; }
    .vring .v { stroke: var(--f-green); stroke-linecap: round; transition: stroke-dasharray 0.3s; }
    .vbig.on .vring .t { stroke: rgba(255, 255, 255, 0.35); }
    .vbig.on .vring .v { stroke: #fff; }
    .vring .ck { stroke: #fff; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
    .spacer { flex: 1; }
    .topbar-btn {
        display: inline-flex;
        align-items: center;
        height: 28px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface-muted);
        color: var(--text);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
    }
    .topbar-btn:hover { background: var(--hover); text-decoration: none; }
    .topbar-btn.active { background: #ddf4ff; border-color: #54aeff; color: var(--accent); }
    .topbar-btn.primary { border-color: transparent; background: var(--open); color: #fff; }
    .stack-menu {
        position: relative;
        display: inline-flex;
    }
    .stack-step {
        position: relative;
        width: 20px;
        height: 24px;
        padding: 0;
        border: none;
        background: none;
        color: #7e22ce;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
    }
    .stack-step:disabled { color: var(--border); cursor: default; }
    .stack-step:hover:not(:disabled) { color: #581c87; }
    .conflict-notice {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 14px;
        border-bottom: 1px solid #ffcecb;
        background: #ffebe9;
        font-size: 12.5px;
        color: var(--text);
    }
    .conflict-notice svg { flex-shrink: 0; color: var(--danger); }
    .conflict-notice code {
        padding: 1px 5px;
        border-radius: 4px;
        background: #ffffff99;
        font-size: 0.92em;
    }
    .stale-notice {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 14px;
        border-bottom: 1px solid #f5d48a;
        background: #fff8e1;
        font-size: 12.5px;
        color: var(--text);
    }

    .workbench {
        display: grid;
        grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
        height: calc(100vh - var(--topbar-height));
        overflow: hidden;
    }
    .workbench.collapsed { grid-template-columns: minmax(0, 1fr); }
    .sidebar {
        display: flex;
        flex-direction: column;
        min-height: 0;
        border-right: 1px solid var(--border);
        background: var(--surface-muted);
    }
    .sidebar.drawer {
        position: fixed;
        top: var(--topbar-height);
        bottom: 0;
        left: 0;
        width: min(85vw, 320px);
        z-index: 45;
        box-shadow: 8px 0 24px rgba(15, 23, 42, 0.2);
    }
    .drawer-backdrop,
    .desc-backdrop {
        position: fixed;
        inset: 0;
        z-index: 44;
        border: none;
        background: rgba(15, 23, 42, 0.25);
    }
    .sidebar-header {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        border-bottom: 1px solid var(--border-muted);
        flex: none;
    }
    .sidebar-header input {
        width: 100%;
        height: 28px;
        padding: 0 9px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font-size: 12.5px;
    }
    .filter-pills { display: flex; gap: 4px; }
    .filter-pill {
        position: relative;
        flex: 1;
        height: 23px;
        padding: 0 5px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        color: var(--muted);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
    }
    .filter-pill.active {
        background: #dbeafe;
        border-color: #93c5fd;
        color: #1e3a8a;
        font-weight: 600;
    }
    .tree-scroll { flex: 1; min-height: 0; overflow: auto; }
    .overview-row { height: 26px; display: flex; align-items: center; }
    .overview-row:hover { background: var(--hover); }
    .overview-row.active { background: #dbeafe; box-shadow: inset 0 1px 0 #93c5fd, inset 0 -1px 0 #93c5fd; }
    .overview-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 26px;
        padding: 0 10px;
        border: none;
        background: none;
        text-align: left;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--text);
        cursor: pointer;
    }
    .pr-pill {
        width: 18px;
        height: 15px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 3px;
        background: var(--border-muted);
        font: 700 10px/1 var(--mono);
    }

    .editor-area {
        display: flex;
        flex-direction: column;
        min-width: 0;
        overflow: hidden;
    }
    .files-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 40px;
        padding: 0 14px;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        flex: none;
    }
    .view-tabs { display: flex; align-self: stretch; gap: 2px; }
    .view-tab {
        position: relative;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px;
        border: 0;
        background: none;
        color: var(--muted);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: inset 0 -2px 0 transparent;
    }
    .view-tab:hover { color: var(--text); }
    .view-tab[aria-selected='true'] { color: var(--text); box-shadow: inset 0 -2px 0 var(--f-ink, #1f2328); }
    .view-tab-count {
        min-width: 18px;
        padding: 0 6px;
        border-radius: 2em;
        background: var(--hover);
        font-size: 11px;
        line-height: 18px;
        text-align: center;
    }
    .toolbar-flags {
        height: 24px;
        padding: 0 8px;
        border: 1px solid #f59e0b;
        border-radius: 2em;
        background: #fef3c7;
        color: #b45309;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
    }
    .progress-ring { flex: none; }
    .progress-track { fill: none; stroke: var(--border); stroke-width: 2.2; }
    .progress-value { fill: none; stroke: #1f883d; stroke-width: 2.2; stroke-linecap: round; }
    .viewed-counter { position: relative; font-size: 12px; color: var(--muted); white-space: nowrap; }
    .viewed-counter strong { color: var(--text); }

    .tabbar {
        display: flex;
        align-items: center;
        height: 38px;
        background: var(--surface-muted);
        border-bottom: 1px solid var(--border);
        flex: none;
    }
    .sidebar-toggle { margin: 0 6px; }
    .tabs-strip {
        display: flex;
        flex: 1;
        min-width: 0;
        height: 100%;
        overflow-x: auto;
    }
    .toolbar-end {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 0 10px;
        flex: none;
    }
    .tab {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px;
        border-right: 1px solid var(--border-muted);
        font-size: 12.5px;
        color: var(--muted);
        cursor: pointer;
        white-space: nowrap;
    }
    .tab.active {
        background: var(--surface);
        color: var(--text);
        font-weight: 600;
        box-shadow: inset 0 2px 0 var(--accent);
    }
    .tab.viewed { opacity: 0.78; }
    .tab.preview { font-style: italic; }
    .tab-folder { font-size: 11px; color: var(--muted); font-weight: 400; }
    .tab-flag { color: #d97706; font-size: 11px; }
    .tab-viewed { color: #1a7f37; font-size: 11px; font-weight: 700; }
    .tab-close { border: none; background: none; color: var(--muted); padding: 0 2px; cursor: pointer; }

    .all-files-scroll,
    .diff-scroll,
    .overview-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
    }
    /* Top padding lives on the inner wrapper: on the scroller it would leave a gap above sticky file headers. */
    .all-files-scroll { padding: 0 18px 64px; }
    .all-files-inner { padding-top: 14px; }
    .overview-scroll { padding: 28px 36px 48px; }
    .file-card {
        margin-bottom: 16px;
        border: 1px solid var(--border);
        border-radius: 8px;
        background: var(--surface);
    }
    .file-card.focused { box-shadow: 0 0 0 2px #54aeff; }
    .all-files-scroll :global(tr.nav-focus > td:first-child),
    .diff-scroll :global(tr.nav-focus > td:first-child) { box-shadow: inset 3px 0 0 var(--accent); }
    .diff-scroll :global(tr.nav-highlight > td) { box-shadow: inset 0 2px 0 #f59e0b, inset 0 -2px 0 #f59e0b; }
    .file-header {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 44px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--border);
        background: var(--surface-muted);
        font-size: 12.5px;
    }
    .file-header.sticky-header {
        position: sticky;
        top: 0;
        z-index: 12;
        border-radius: 8px 8px 0 0;
    }
    .ide-file-header {
        background: var(--surface);
        flex: none;
    }
    .file-card.viewed .file-header.sticky-header {
        border-bottom-color: transparent;
        border-radius: 8px;
    }
    .file-path {
        font-family: var(--mono);
        font-size: 12.5px;
        color: var(--text);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .icon-btn {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 6px;
        background: none;
        color: var(--muted);
        font-size: 14px;
        cursor: pointer;
        flex: none;
    }
    .icon-btn:hover { background: var(--hover); color: var(--text); }
    .lang-chip {
        position: relative;
        height: 24px;
        padding: 0 10px;
        border: 1px solid var(--border);
        border-radius: 2em;
        background: var(--surface);
        color: var(--text);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
    }
    .lang-chip:hover { background: var(--hover); }
    .since-chip {
        height: 22px;
        padding: 0 8px;
        border: 1px solid #f59e0b;
        border-radius: 2em;
        background: #fef3c7;
        color: #b45309;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }
    .since-chip.active { background: #d97706; color: #fff; }
    .since-banner {
        margin: 0;
        padding: 6px 12px;
        background: #fef3c7;
        border-bottom: 1px solid #fde68a;
        font-size: 12px;
        color: #92400e;
    }
    .since-banner.transform-error {
        background: #fff1f0;
        border-bottom-color: #ffccc7;
        color: #a8071a;
    }
    .header-flag { color: #d97706; font-size: 13px; }
    .diffstat {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font: 600 12px var(--mono);
        white-space: nowrap;
    }
    .stat-add { color: #1a7f37; font-weight: 600; }
    .stat-del { color: var(--danger); font-weight: 600; }
    .diffstat-blocks { display: inline-flex; gap: 1.5px; }
    .diffstat-block { width: 8px; height: 8px; border-radius: 1.5px; background: var(--border); }
    .diffstat-block.added { background: #1f883d; }
    .diffstat-block.deleted { background: #cf222e; }
    .viewed-btn,
    .context-badge {
        padding: 2px 8px;
        border: 1px solid var(--border);
        border-radius: 999px;
        background: var(--surface);
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
        white-space: nowrap;
    }

    .context-github {
        font-size: 12px;
        color: var(--muted);
        white-space: nowrap;
    }

    .context-github:hover {
        color: var(--accent);
    }

    .flag-header-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
        cursor: pointer;
        white-space: nowrap;
    }
    .viewed-btn.checked { background: #ddf4ff; border-color: #54aeff; color: var(--accent); }
    .flag-header-btn.flagged { background: #fef3c7; border-color: #f59e0b; color: #b45309; }
    .large-diff-notice .link-btn {
        flex-shrink: 0;
        white-space: nowrap;
    }
    .deleted-notice {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 14px 16px;
        font-size: 13px;
        color: var(--muted);
    }
    .link-btn {
        border: none;
        background: none;
        color: var(--accent);
        font-size: 13px;
        cursor: pointer;
        padding: 0;
    }
    .link-btn:hover { text-decoration: underline; }
    .diff-body {
        overflow-x: auto;
        border-radius: 0 0 8px 8px;
        /* Off-screen diffs skip layout and paint but stay in the page, so find-in-page and selection still work. */
        content-visibility: auto;
        contain-intrinsic-block-size: auto var(--estimated-height, 600px);
    }
    .filter-empty { padding: 16px 20px; color: var(--muted); font-size: 13px; }
    .filter-empty p { margin: 0 0 8px; }
    .filter-empty-btn {
        padding: 3px 10px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface-muted);
        color: var(--text);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }
    .filter-empty-btn:hover { background: var(--hover); }
    .empty { padding: 20px; margin: 0; color: var(--muted); font-size: 13px; }

    .desc-drawer {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        width: min(560px, 95vw);
        z-index: 46;
        display: flex;
        flex-direction: column;
        background: var(--surface);
        border-left: 1px solid var(--border);
        box-shadow: -8px 0 28px rgba(15, 23, 42, 0.18);
    }
    .desc-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-bottom: 1px solid var(--border);
        background: var(--surface-muted);
    }
    .desc-body { flex: 1; overflow: auto; padding: 20px 24px 40px; }
    .desc-body h2 { margin: 0 0 8px; font-size: 20px; }

    .overview { max-width: 820px; }
    .overview h1 { margin: 0 0 8px; font-size: 22px; }
    .peek-pr-title { font-size: 18px !important; }
    .overview-meta { margin: 0 0 20px; font-size: 13px; color: var(--muted); }
    .empty-body { color: var(--muted); font-style: italic; }
    .markdown-body { font-size: 14.5px; line-height: 1.6; color: var(--text); }
    .markdown-body :global(pre) {
        overflow-x: auto;
        padding: 12px;
        border: 1px solid var(--border-muted);
        border-radius: var(--radius);
        background: var(--surface-muted);
        font: 12.5px/1.5 var(--mono);
    }
    .markdown-body :global(code) {
        padding: 0.15em 0.35em;
        border-radius: 4px;
        background: var(--surface-muted);
        font-family: var(--mono);
        font-size: 0.88em;
    }
    .markdown-body :global(pre code) { padding: 0; background: transparent; }
    .markdown-body :global(img:not(a img)) { cursor: zoom-in; }
    .markdown-body :global(img),
    .markdown-body :global(video) { max-width: 100%; height: auto; border-radius: var(--radius); }
    .markdown-body :global(video) { display: block; max-height: 640px; background: #000; }

    /* Focus: quiet panels, one ink accent, green only for "viewed". */
    .sidebar { background: #fff; border-right-color: var(--f-line-soft); }
    .sidebar-header { gap: 8px; padding: 12px 12px 10px; border-bottom: 0; }
    .sidebar-header input {
        height: 36px;
        padding: 0 12px;
        border: 0;
        border-radius: 10px;
        background: var(--f-panel);
        font-size: 13px;
    }
    .sidebar-header input:focus { outline: 2px solid var(--f-ink); outline-offset: -2px; background: #fff; }
    .filter-pills { gap: 0; padding: 2px; border-radius: 9px; background: var(--f-panel); }
    .filter-pill { height: 26px; border: 0; border-radius: 7px; background: none; font-size: 12px; }
    .filter-pill.active {
        border: 0;
        background: #fff;
        color: var(--text);
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
    }
    .tabbar { height: 42px; background: #fff; border-bottom-color: var(--f-line-soft); }
    .tab { border-right: 0; font-size: 13px; }
    .tab.active { background: none; box-shadow: inset 0 -2px 0 var(--f-ink); }
    .file-header { border-bottom-color: var(--f-line-soft); background: #fafafa; }
    .ide-file-header { min-height: 50px; padding: 6px 14px; background: #fff; }
    .icon-btn { width: 30px; height: 30px; border-radius: 8px; }
    .viewed-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 12px 0 8px;
        border: 0;
        border-radius: 99px;
        background: var(--f-panel);
        color: var(--text);
        cursor: pointer;
        transition: background 0.15s, color 0.15s;
    }
    .viewed-btn.checked { border: 0; background: var(--f-green); color: #fff; }
    .viewed-btn input { accent-color: var(--f-green); }
    .flag-header-btn,
    .lang-chip { height: 30px; border: 0; border-radius: 8px; background: var(--f-panel); }
    .flag-header-btn.flagged { border: 0; background: #fff8c5; color: var(--attention); }
    .conflict-notice { padding: 8px 16px; border-bottom-color: #ffd8d4; background: #fff5f4; }
    .conflict-notice > span { flex: 1; min-width: 0; }
    .conflict-link { flex: none; color: var(--danger); font-weight: 600; white-space: nowrap; }
    .file-card { border-color: var(--f-line); border-radius: 12px; }
    .stack-menu { display: inline-flex; align-items: center; padding: 2px; border-radius: 9px; background: var(--f-panel); }
    .stack-step { width: 24px; height: 26px; border-radius: 7px; color: var(--text); }
    .stack-step:hover:not(:disabled) { background: #fff; color: var(--text); }
    .stack-step:disabled { color: var(--f-faint); }

    @media (max-width: 899px) {
        .workbench { grid-template-columns: minmax(0, 1fr); }
    }

    @media (max-width: 720px) {
        .workbench { height: calc(100dvh - var(--topbar-height)); transition: height 0.22s ease; }
        .sidebar.drawer {
            top: 0;
            width: min(88vw, 360px);
            padding-top: env(safe-area-inset-top, 0px);
            padding-bottom: var(--dock-space, 0px);
            z-index: 70;
            border-radius: 0 20px 20px 0;
        }
        .drawer-backdrop { z-index: 69; }
        .desc-backdrop { z-index: 80; }
        .desc-drawer {
            top: auto;
            left: 0;
            width: auto;
            height: 88dvh;
            z-index: 81;
            border-left: 0;
            border-radius: 22px 22px 0 0;
        }
        .desc-header { border-radius: 22px 22px 0 0; background: #fff; }
        .desc-body { padding: 16px 18px calc(40px + env(safe-area-inset-bottom, 0px)); }
        .all-files-scroll,
        .diff-scroll,
        .overview-scroll { padding-bottom: var(--dock-space, 0px); }
        .file-header.ide-file-header.compact .viewed-btn { display: none; }
        .all-files-scroll { padding-inline: 6px; }
        .overview-scroll { padding: 20px 18px var(--dock-space, 48px); }
        .diff-body { overscroll-behavior-x: contain; container-type: inline-size; }
        .view-tab { padding: 0 12px; font-size: 13.5px; }
        .view-tab:first-child { margin-left: -8px; }
        .file-header.ide-file-header.compact .icon-btn,
        .file-header.ide-file-header.compact .lang-chip,
        .file-header.ide-file-header.compact .flag-header-btn,
        .file-header.ide-file-header.compact .diffstat-blocks,
        .file-header.sticky-header .lang-chip,
        .file-header.sticky-header .since-chip,
        .file-header.sticky-header .diffstat-blocks,
        .file-header.sticky-header > .icon-btn:not(:first-child) { display: none; }
        .file-header.ide-file-header.compact .file-path,
        .file-header.sticky-header .file-path { direction: rtl; text-align: left; }
    }
</style>
