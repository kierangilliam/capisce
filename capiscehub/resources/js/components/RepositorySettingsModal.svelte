<script lang="ts">
    import { untrack } from 'svelte';
    import Icon from '@/components/focus/Icon.svelte';
    import Spinner from '@/components/focus/Spinner.svelte';
    import { portal } from '@/lib/focus_ui';
    import { has_style_blocks } from '@/lib/style_hunks';
    import { viewport } from '@/lib/viewport.svelte';
    import { xsrf_headers } from '@/lib/http';
    import type { Repository } from '@/lib/types';
    import {
        GLOB_PRESETS,
        SUGGESTED_GLOBS,
        auto_viewed_preview,
        glob_error,
        glob_match_count,
        normalize_globs,
        type PreviewFile,
        type SavedRepositorySettings,
        type ViewedSettings,
    } from '@/lib/viewed_globs';

    let {
        repository,
        settings,
        open = $bindable(false),
        suggest = false,
        preview_files = null,
        on_saved,
    }: {
        repository: Repository;
        settings: ViewedSettings;
        open?: boolean;
        // Pre-fill suggested patterns when the repository was never set up (the "Set up" path).
        suggest?: boolean;
        // Files of the PR being reviewed, for the live "matches N files" preview.
        preview_files?: PreviewFile[] | null;
        on_saved?: (saved: SavedRepositorySettings) => void;
    } = $props();

    let branch = $state('');
    let rows = $state<string[]>([]);
    let new_pattern = $state('');
    let auto_removed = $state(false);
    let auto_styles = $state(false);
    let saving = $state(false);
    let error = $state<string | null>(null);
    let server_errors = $state<Record<string, string>>({});
    let new_input: HTMLInputElement | null = $state(null);
    let shown = $state(false);

    $effect(() => {
        if (!open) {
            shown = false;
            return;
        }
        requestAnimationFrame(() => (shown = true));
    });

    $effect(() => {
        if (!open) return;
        untrack(reset);
    });

    function reset() {
        const prefill = suggest && !settings.configured;
        branch = repository.default_branch;
        rows = prefill ? normalize_globs([...settings.viewed_globs, ...SUGGESTED_GLOBS]) : [...settings.viewed_globs];
        auto_removed = prefill ? true : settings.auto_view_removed_files;
        auto_styles = prefill ? style_file_count > 0 : settings.auto_view_style_blocks;
        new_pattern = '';
        error = null;
        server_errors = {};
    }

    let preview_paths = $derived(preview_files?.map((file) => file.path) ?? []);
    let style_file_count = $derived(preview_files?.filter((file) => has_style_blocks(file.path)).length ?? 0);
    let removed_count = $derived(preview_files?.filter((file) => file.status === 'removed').length ?? 0);
    let preview_count = $derived(
        preview_files
            ? auto_viewed_preview(preview_files, { viewed_globs: rows, auto_view_removed_files: auto_removed }).length
            : 0,
    );
    let row_errors = $derived(rows.map((row) => glob_error(row) ?? server_errors[row.trim()] ?? null));
    let has_errors = $derived(row_errors.some(Boolean) || Boolean(glob_error(new_pattern)));
    let active_globs = $derived(new Set(normalize_globs(rows)));

    function close() {
        open = false;
    }

    function add_pattern(pattern: string) {
        const trimmed = pattern.trim();
        if (!trimmed || active_globs.has(trimmed)) return;
        rows = [...rows, trimmed];
    }

    function remove_pattern(pattern: string) {
        rows = rows.filter((row) => row.trim() !== pattern);
    }

    function toggle_preset_glob(glob: string) {
        if (active_globs.has(glob)) remove_pattern(glob);
        else add_pattern(glob);
    }

    function add_preset_group(globs: string[]) {
        rows = normalize_globs([...rows, ...globs]);
    }

    function commit_new_pattern() {
        if (glob_error(new_pattern)) return;
        add_pattern(new_pattern);
        new_pattern = '';
        new_input?.focus();
    }

    function handle_new_keydown(event: KeyboardEvent) {
        if (event.key === 'Enter') {
            event.preventDefault();
            commit_new_pattern();
        }
    }

    function handle_keydown(event: KeyboardEvent) {
        if (open && event.key === 'Escape') {
            event.preventDefault();
            close();
        }
    }

    async function repository_id(): Promise<number> {
        if (repository.id !== null) return repository.id;
        const response = await fetch('/api/repositories', {
            method: 'POST',
            headers: xsrf_headers({ 'content-type': 'application/json' }),
            body: JSON.stringify({ owner: repository.owner, name: repository.name }),
        });
        const data = (await response.json().catch(() => null)) as { id?: number; message?: string } | null;
        if (!response.ok || typeof data?.id !== 'number') {
            throw new Error(data?.message ?? `Could not track this repository (${response.status}).`);
        }
        return data.id;
    }

    async function save(event: SubmitEvent) {
        event.preventDefault();
        if (saving) return;
        if (new_pattern.trim()) commit_new_pattern();
        if (has_errors) return;
        saving = true;
        error = null;
        server_errors = {};
        const globs = normalize_globs(rows);
        try {
            const id = await repository_id();
            const response = await fetch(`/api/repositories/${id}/settings`, {
                method: 'PUT',
                headers: xsrf_headers({ 'content-type': 'application/json' }),
                body: JSON.stringify({
                    default_branch: branch.trim() || repository.default_branch,
                    viewed_globs: globs,
                    auto_view_removed_files: auto_removed,
                    auto_view_style_blocks: auto_styles,
                }),
            });
            const data = (await response.json().catch(() => null)) as
                | (Partial<SavedRepositorySettings> & { message?: string; errors?: Record<string, string[]> })
                | null;
            if (response.status === 422 && data?.errors) {
                const by_pattern: Record<string, string> = {};
                for (const [key, messages] of Object.entries(data.errors)) {
                    const index = Number(key.split('.')[1]);
                    const pattern = globs[index];
                    if (pattern !== undefined && messages[0]) by_pattern[pattern] = messages[0];
                }
                server_errors = by_pattern;
                error = Object.keys(by_pattern).length > 0 ? 'Fix the highlighted patterns.' : (data.message ?? null);
                return;
            }
            if (!response.ok) throw new Error(data?.message ?? 'Could not save repository settings.');
            open = false;
            on_saved?.({
                repository_id: id,
                default_branch: data?.default_branch ?? branch,
                viewed_globs: data?.viewed_globs ?? globs,
                auto_view_removed_files: data?.auto_view_removed_files ?? auto_removed,
                auto_view_style_blocks: data?.auto_view_style_blocks ?? auto_styles,
                configured: true,
            });
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        } finally {
            saving = false;
        }
    }
</script>

<svelte:window onkeydown={handle_keydown} />

{#if open}
    <div use:portal class="rs-root">
        <button type="button" class="rs-scrim" class:on={shown} aria-label="Close settings" tabindex="-1" onclick={close}></button>
        <div
            class="rs-panel"
            class:sheet={viewport.compact}
            class:on={shown}
            role="dialog"
            aria-modal="true"
            aria-labelledby="repo-settings-title"
        >
            {#if viewport.compact}<div class="rs-grabber" aria-hidden="true"></div>{/if}
            <header class="rs-head">
                <span class="rs-head-icon"><Icon name="gear" size={18} /></span>
                <span class="rs-head-text">
                    <strong id="repo-settings-title">Repository settings</strong>
                    <small>{repository.owner}/{repository.name}</small>
                </span>
                <button type="button" class="rs-icon-btn" aria-label="Close settings" onclick={close}>
                    <Icon name="x" size={18} />
                </button>
            </header>

            <form class="rs-form" onsubmit={save}>
                <div class="rs-body">
                    <section class="rs-section">
                        <label class="rs-label" for="repo-settings-branch">Default branch</label>
                        <div class="rs-input-wrap">
                            <Icon name="branch" size={16} />
                            <input id="repo-settings-branch" type="text" class="rs-input mono" bind:value={branch} required />
                        </div>
                    </section>

                    <section class="rs-section">
                        <div class="rs-section-head">
                            <span class="rs-label">Viewed by default</span>
                            {#if rows.length > 0}<span class="rs-count-pill">{rows.length}</span>{/if}
                        </div>
                        <p class="rs-hint">
                            Matching files start out marked as viewed on every pull request, for everyone reviewing this
                            repository. They stay in the diff, and you can still open or un-view them.
                        </p>

                        {#if preview_files}
                            <p class="rs-preview" aria-live="polite">
                                <Icon name="check" size={15} />
                                <span>
                                    Marks <strong>{preview_count}</strong> of {preview_files.length}
                                    {preview_files.length === 1 ? 'file' : 'files'} in this pull request as viewed.
                                </span>
                            </p>
                        {/if}

                        <ul class="rs-list">
                            {#each rows as _, index (index)}
                                {@const row_error = row_errors[index]}
                                <li class="rs-row" class:invalid={Boolean(row_error)}>
                                    <div class="rs-row-main">
                                        <input
                                            type="text"
                                            class="rs-row-input mono"
                                            aria-label="Pattern {index + 1}"
                                            aria-invalid={Boolean(row_error)}
                                            bind:value={rows[index]}
                                        />
                                        {#if preview_files && !row_error}
                                            {@const count = glob_match_count(rows[index] ?? '', preview_paths)}
                                            <span class="rs-match" class:zero={count === 0} title="Files in this pull request">
                                                {count}
                                                {count === 1 ? 'file' : 'files'}
                                            </span>
                                        {/if}
                                        <button
                                            type="button"
                                            class="rs-icon-btn small"
                                            aria-label="Remove {rows[index]}"
                                            onclick={() => (rows = rows.filter((__, i) => i !== index))}
                                        >
                                            <Icon name="x" size={15} />
                                        </button>
                                    </div>
                                    {#if row_error}<p class="rs-error">{row_error}</p>{/if}
                                </li>
                            {:else}
                                <li class="rs-none">No patterns yet. Every file starts out unviewed.</li>
                            {/each}
                            <li class="rs-row add">
                                <div class="rs-row-main">
                                    <span class="rs-plus" aria-hidden="true">+</span>
                                    <input
                                        type="text"
                                        class="rs-row-input mono"
                                        placeholder={viewport.compact ? 'Add a pattern' : 'Add a pattern, e.g. **/*.test.ts'}
                                        aria-label="New pattern"
                                        bind:this={new_input}
                                        bind:value={new_pattern}
                                        onkeydown={handle_new_keydown}
                                    />
                                    {#if new_pattern.trim()}
                                        <button type="button" class="rs-add-btn" onclick={commit_new_pattern}>Add</button>
                                    {/if}
                                </div>
                                {#if glob_error(new_pattern)}<p class="rs-error">{glob_error(new_pattern)}</p>{/if}
                            </li>
                        </ul>
                    </section>

                    <section class="rs-section">
                        <span class="rs-label">Suggestions</span>
                        <div class="rs-presets">
                            {#each GLOB_PRESETS as preset (preset.label)}
                                {@const all_on = preset.globs.every((glob) => active_globs.has(glob))}
                                <div class="rs-preset">
                                    <div class="rs-preset-head">
                                        <span>{preset.label}</span>
                                        {#if !all_on}
                                            <button type="button" class="rs-link" onclick={() => add_preset_group(preset.globs)}>
                                                Add all
                                            </button>
                                        {/if}
                                    </div>
                                    <div class="rs-chips">
                                        {#each preset.globs as glob (glob)}
                                            {@const active = active_globs.has(glob)}
                                            <button
                                                type="button"
                                                class="rs-chip mono"
                                                class:active
                                                aria-pressed={active}
                                                onclick={() => toggle_preset_glob(glob)}
                                            >
                                                {#if active}<Icon name="check" size={13} />{:else}<span class="rs-chip-plus">+</span>{/if}
                                                {glob}
                                            </button>
                                        {/each}
                                    </div>
                                </div>
                            {/each}
                        </div>
                    </section>

                    <label class="rs-toggle">
                        <span class="rs-toggle-text">
                            <strong>Mark deleted files as viewed</strong>
                            <small>
                                Removed code rarely needs a line-by-line read.
                                {#if preview_files}{removed_count} deleted in this pull request.{/if}
                            </small>
                        </span>
                        <input type="checkbox" class="rs-switch" role="switch" bind:checked={auto_removed} />
                    </label>

                    <label class="rs-toggle" class:suggested={style_file_count > 0 && !auto_styles}>
                        <span class="rs-toggle-text">
                            <strong>
                                Mark <code>&lt;style&gt;</code> changes as reviewed
                                {#if style_file_count > 0 && !auto_styles}<span class="rs-suggest">Suggested</span>{/if}
                            </strong>
                            <small>
                                Hunks that only change CSS inside a Svelte or Vue <code>&lt;style&gt;</code> block start
                                reviewed and collapsed. The rest of the file stays as it is.
                                {#if style_file_count > 0}
                                    {style_file_count}
                                    {style_file_count === 1 ? 'component' : 'components'} in this pull request.
                                {/if}
                            </small>
                        </span>
                        <input type="checkbox" class="rs-switch" role="switch" bind:checked={auto_styles} />
                    </label>
                </div>

                <footer class="rs-foot">
                    {#if error}<p class="rs-error grow"><Icon name="warn" size={15} /> {error}</p>{:else}<span class="grow"></span>{/if}
                    <button type="button" class="rs-btn" onclick={close}>Cancel</button>
                    <button type="submit" class="rs-btn primary" disabled={saving || has_errors}>
                        {#if saving}<Spinner size={13} /> Saving…{:else}Save{/if}
                    </button>
                </footer>
            </form>
        </div>
    </div>
{/if}

<style>
    .rs-root {
        position: fixed;
        inset: 0;
        z-index: 230;
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding: 8vh 16px 16px;
    }
    .rs-scrim {
        position: absolute;
        inset: 0;
        padding: 0;
        border: 0;
        background: rgba(10, 10, 12, 0);
        cursor: default;
        transition: background 0.2s;
    }
    .rs-scrim.on {
        background: rgba(10, 10, 12, 0.28);
    }
    .rs-panel {
        position: relative;
        display: flex;
        flex-direction: column;
        width: min(580px, 100%);
        max-height: 84vh;
        overflow: hidden;
        border-radius: 18px;
        background: #fff;
        box-shadow:
            0 30px 80px rgba(15, 23, 42, 0.26),
            0 0 0 1px rgba(15, 23, 42, 0.07);
        color: var(--f-ink);
        opacity: 0;
        transform: translateY(8px) scale(0.98);
        transition:
            transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1.05),
            opacity 0.14s;
    }
    .rs-panel.on {
        opacity: 1;
        transform: none;
    }
    .rs-panel.sheet {
        position: fixed;
        left: 8px;
        right: 8px;
        bottom: calc(env(safe-area-inset-bottom, 0px) + 8px);
        width: auto;
        max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 24px);
        border-radius: 24px;
        transform: translateY(40px);
    }
    .rs-panel.sheet.on {
        transform: none;
    }
    .rs-grabber {
        flex: none;
        width: 36px;
        height: 5px;
        margin: 8px auto 0;
        border-radius: 3px;
        background: var(--f-line);
    }
    .rs-head {
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
        padding: 16px 14px 14px 18px;
        border-bottom: 1px solid var(--f-line-soft);
    }
    .rs-head-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        background: var(--f-panel);
    }
    .rs-head-text {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
    }
    .rs-head-text strong {
        font-size: 15px;
        letter-spacing: -0.01em;
    }
    .rs-head-text small {
        overflow: hidden;
        color: var(--muted);
        font-size: 12.5px;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .rs-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 34px;
        height: 34px;
        padding: 0;
        border: 0;
        border-radius: 9px;
        background: none;
        color: var(--muted);
    }
    .rs-icon-btn:hover {
        background: var(--f-panel);
        color: var(--f-ink);
    }
    .rs-icon-btn.small {
        width: 28px;
        height: 28px;
        border-radius: 7px;
    }
    .rs-form {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-height: 0;
    }
    .rs-body {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 22px;
        min-height: 0;
        padding: 18px;
        overflow-y: auto;
        overscroll-behavior: contain;
    }
    .rs-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .rs-section-head {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .rs-label {
        font-size: 13px;
        font-weight: 650;
    }
    .rs-count-pill {
        padding: 0 7px;
        border-radius: 9px;
        background: var(--f-panel);
        color: var(--muted);
        font-size: 11.5px;
        font-weight: 600;
        line-height: 18px;
    }
    .rs-hint {
        margin: 0;
        color: var(--muted);
        font-size: 12.5px;
        line-height: 1.5;
    }
    .mono {
        font-family: var(--mono);
    }
    .rs-input-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 40px;
        padding: 0 12px;
        border-radius: 10px;
        background: var(--f-panel);
        color: var(--muted);
    }
    .rs-input-wrap:focus-within {
        background: #fff;
        box-shadow: 0 0 0 2px var(--f-ink);
    }
    .rs-input {
        flex: 1;
        min-width: 0;
        padding: 0;
        border: 0;
        background: none;
        color: var(--f-ink);
        font-size: 13px;
        outline: none;
    }
    .rs-preview {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        padding: 8px 12px;
        border-radius: 10px;
        background: var(--f-green-soft);
        color: var(--f-green);
        font-size: 12.5px;
    }
    .rs-list {
        margin: 0;
        padding: 0;
        overflow: hidden;
        border: 1px solid var(--f-line);
        border-radius: 12px;
        list-style: none;
    }
    .rs-row + .rs-row,
    .rs-none + .rs-row {
        border-top: 1px solid var(--f-line-soft);
    }
    .rs-row-main {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 40px;
        padding: 0 6px 0 12px;
    }
    .rs-row:focus-within {
        background: #fafafa;
    }
    .rs-row-input {
        flex: 1;
        min-width: 0;
        height: 38px;
        padding: 0;
        border: 0;
        background: none;
        color: var(--f-ink);
        font-size: 13px;
        outline: none;
    }
    .rs-row.add {
        background: #fcfcfc;
    }
    .rs-row.add .rs-row-input::placeholder {
        color: var(--f-faint);
    }
    .rs-plus {
        color: var(--f-faint);
        font-size: 16px;
    }
    .rs-row.invalid .rs-row-input {
        color: var(--danger);
    }
    .rs-match {
        flex: none;
        color: var(--f-green);
        font-size: 11.5px;
        font-variant-numeric: tabular-nums;
    }
    .rs-match.zero {
        color: var(--f-faint);
    }
    .rs-add-btn {
        flex: none;
        height: 28px;
        padding: 0 12px;
        border: 0;
        border-radius: 8px;
        background: var(--f-ink);
        color: #fff;
        font-size: 12.5px;
        font-weight: 600;
    }
    .rs-none {
        padding: 12px;
        color: var(--muted);
        font-size: 12.5px;
    }
    .rs-error {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0;
        padding: 0 12px 8px;
        color: var(--danger);
        font-size: 12px;
    }
    .rs-presets {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
        gap: 8px;
    }
    .rs-preset {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px 12px;
        border-radius: 12px;
        background: var(--f-panel);
    }
    .rs-preset-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        color: var(--muted);
        font-size: 12px;
        font-weight: 600;
    }
    .rs-link {
        padding: 0;
        border: 0;
        background: none;
        color: var(--f-ink);
        font-size: 12px;
        font-weight: 600;
    }
    .rs-link:hover {
        text-decoration: underline;
    }
    .rs-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }
    .rs-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 28px;
        padding: 0 10px 0 8px;
        border: 0;
        border-radius: 8px;
        background: #fff;
        box-shadow: 0 0 0 1px var(--f-line);
        color: var(--f-ink);
        font-size: 12px;
        transition:
            background 0.12s,
            color 0.12s;
    }
    .rs-chip:hover {
        box-shadow: 0 0 0 1px var(--f-faint);
    }
    .rs-chip.active {
        background: var(--f-ink);
        box-shadow: none;
        color: #fff;
    }
    .rs-chip-plus {
        width: 13px;
        color: var(--f-faint);
        text-align: center;
    }
    .rs-toggle {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 12px 14px;
        border-radius: 12px;
        background: var(--f-panel);
        cursor: pointer;
    }
    .rs-toggle-text {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        font-size: 13px;
    }
    .rs-toggle.suggested {
        box-shadow: inset 0 0 0 1px var(--accent);
    }
    .rs-suggest {
        display: inline-block;
        margin-left: 6px;
        padding: 1px 7px;
        border-radius: 2em;
        background: var(--accent);
        color: #fff;
        font-size: 11px;
        font-weight: 600;
        vertical-align: 1px;
    }
    .rs-toggle-text code {
        font: 0.92em var(--mono);
    }
    .rs-toggle-text small {
        color: var(--muted);
        font-size: 12px;
    }
    .rs-switch {
        position: relative;
        flex: none;
        width: 40px;
        height: 24px;
        margin: 0;
        border-radius: 12px;
        background: #d4d5d9;
        appearance: none;
        cursor: pointer;
        transition: background 0.18s;
    }
    .rs-switch::after {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background: #fff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
        content: '';
        transition: transform 0.18s;
    }
    .rs-switch:checked {
        background: var(--f-green);
    }
    .rs-switch:checked::after {
        transform: translateX(16px);
    }
    .rs-foot {
        display: flex;
        flex: none;
        align-items: center;
        gap: 8px;
        padding: 12px 14px;
        border-top: 1px solid var(--f-line-soft);
        background: #fff;
    }
    .grow {
        flex: 1;
        padding: 0;
    }
    .rs-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 36px;
        padding: 0 16px;
        border: 0;
        border-radius: 10px;
        background: var(--f-panel);
        color: var(--f-ink);
        font-size: 13px;
        font-weight: 600;
    }
    .rs-btn:hover:not(:disabled) {
        background: var(--f-panel-2);
    }
    .rs-btn.primary {
        background: var(--f-ink);
        color: #fff;
    }
    .rs-btn.primary:hover:not(:disabled) {
        background: #2a2c31;
    }
    .rs-btn:disabled {
        opacity: 0.5;
    }
    @media (max-width: 720px) {
        .rs-root {
            padding: 0;
        }
        .rs-body {
            padding: 16px;
        }
        .rs-presets {
            grid-template-columns: 1fr;
        }
        .rs-row-input,
        .rs-input {
            font-size: 16px;
        }
        .rs-btn {
            flex: 1;
            justify-content: center;
            height: 44px;
        }
        .rs-foot {
            padding-bottom: 14px;
        }
        .rs-foot .grow:empty {
            display: none;
        }
    }
</style>
