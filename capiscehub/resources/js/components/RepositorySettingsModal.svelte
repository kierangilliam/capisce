<script lang="ts">
    import { untrack } from 'svelte';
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
    let saving = $state(false);
    let error = $state<string | null>(null);
    let server_errors = $state<Record<string, string>>({});
    let new_input: HTMLInputElement | null = $state(null);

    $effect(() => {
        if (!open) return;
        untrack(reset);
    });

    function reset() {
        const prefill = suggest && !settings.configured;
        branch = repository.default_branch;
        rows = prefill ? normalize_globs([...settings.viewed_globs, ...SUGGESTED_GLOBS]) : [...settings.viewed_globs];
        auto_removed = prefill ? true : settings.auto_view_removed_files;
        new_pattern = '';
        error = null;
        server_errors = {};
    }

    let preview_paths = $derived(preview_files?.map((file) => file.path) ?? []);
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
    <div class="backdrop" role="presentation" onclick={close}>
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
        <div
            class="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="repo-settings-title"
            tabindex="-1"
            onclick={(event) => event.stopPropagation()}
        >
            <div class="header">
                <strong id="repo-settings-title">Repository settings</strong>
                <span class="repo">{repository.owner}/{repository.name}</span>
                <button type="button" class="close" aria-label="Close settings" onclick={close}>×</button>
            </div>
            <form class="body" onsubmit={save}>
                <label class="field">
                    <span class="label">Default branch</span>
                    <input type="text" class="mono" bind:value={branch} required />
                </label>

                <section class="field">
                    <span class="label">Viewed by default</span>
                    <p class="hint">
                        Matching files start out marked as viewed on every pull request, for everyone reviewing this
                        repository. They stay in the diff, and you can still open or un-view them.
                    </p>

                    {#if preview_files}
                        <p class="preview" aria-live="polite">
                            Marks <strong>{preview_count}</strong> of {preview_files.length}
                            {preview_files.length === 1 ? 'file' : 'files'} in this pull request as viewed.
                        </p>
                    {/if}

                    {#if rows.length > 0}
                        <ul class="rows">
                            {#each rows as _, index (index)}
                                {@const row_error = row_errors[index]}
                                <li class="row" class:invalid={Boolean(row_error)}>
                                    <div class="row-main">
                                        <input
                                            type="text"
                                            class="mono"
                                            aria-label="Pattern {index + 1}"
                                            aria-invalid={Boolean(row_error)}
                                            bind:value={rows[index]}
                                        />
                                        {#if preview_files && !row_error}
                                            {@const count = glob_match_count(rows[index] ?? '', preview_paths)}
                                            <span class="count" class:zero={count === 0} title="Files in this PR">
                                                {count}
                                                {count === 1 ? 'file' : 'files'}
                                            </span>
                                        {/if}
                                        <button
                                            type="button"
                                            class="remove"
                                            aria-label="Remove {rows[index]}"
                                            onclick={() => (rows = rows.filter((__, i) => i !== index))}
                                        >
                                            ×
                                        </button>
                                    </div>
                                    {#if row_error}<p class="row-error">{row_error}</p>{/if}
                                </li>
                            {/each}
                        </ul>
                    {:else}
                        <p class="none">No patterns. Every file starts out unviewed.</p>
                    {/if}

                    <div class="add-row">
                        <input
                            type="text"
                            class="mono"
                            placeholder="Add a pattern, e.g. **/*.test.ts"
                            aria-label="New pattern"
                            bind:this={new_input}
                            bind:value={new_pattern}
                            onkeydown={handle_new_keydown}
                        />
                        <button type="button" class="btn" disabled={!new_pattern.trim()} onclick={commit_new_pattern}>
                            Add
                        </button>
                    </div>
                    {#if glob_error(new_pattern)}<p class="row-error">{glob_error(new_pattern)}</p>{/if}

                    <div class="presets">
                        {#each GLOB_PRESETS as preset (preset.label)}
                            <div class="preset">
                                <button
                                    type="button"
                                    class="preset-label"
                                    title="Add all {preset.label.toLowerCase()} patterns"
                                    onclick={() => add_preset_group(preset.globs)}
                                >
                                    {preset.label}
                                </button>
                                {#each preset.globs as glob (glob)}
                                    {@const active = active_globs.has(glob)}
                                    <button
                                        type="button"
                                        class="chip"
                                        class:active
                                        aria-pressed={active}
                                        onclick={() => toggle_preset_glob(glob)}
                                    >
                                        <span aria-hidden="true">{active ? '✓' : '+'}</span>
                                        {glob}
                                    </button>
                                {/each}
                            </div>
                        {/each}
                    </div>
                </section>

                <label class="toggle">
                    <input type="checkbox" bind:checked={auto_removed} />
                    <span>
                        <strong>Mark deleted files as viewed</strong>
                        <span class="hint">
                            Removed code rarely needs a line-by-line read.
                            {#if preview_files}{removed_count} deleted in this pull request.{/if}
                        </span>
                    </span>
                </label>

                {#if error}<p class="error">{error}</p>{/if}
                <div class="actions">
                    <button type="button" class="btn" onclick={close}>Cancel</button>
                    <button type="submit" class="btn primary" disabled={saving || has_errors}>
                        {saving ? 'Saving…' : 'Save'}
                    </button>
                </div>
            </form>
        </div>
    </div>
{/if}

<style>
    .backdrop {
        position: fixed;
        inset: 0;
        z-index: 80;
        background: rgba(15, 23, 42, 0.28);
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding: 8vh 16px 16px;
    }
    .modal {
        width: min(560px, 100%);
        max-height: 84vh;
        display: flex;
        flex-direction: column;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 10px;
        box-shadow: 0 20px 50px rgba(15, 23, 42, 0.24);
        overflow: hidden;
    }
    .header {
        display: flex;
        align-items: baseline;
        gap: 8px;
        padding: 12px 16px;
        border-bottom: 1px solid var(--border);
        font-size: 14px;
    }
    .repo { color: var(--muted); font-size: 12px; font-family: var(--mono); }
    .close {
        margin-left: auto;
        border: none;
        background: none;
        font-size: 18px;
        line-height: 1;
        color: var(--muted);
        cursor: pointer;
    }
    .body {
        display: flex;
        flex-direction: column;
        gap: 16px;
        padding: 16px;
        overflow-y: auto;
    }
    .field { display: flex; flex-direction: column; gap: 6px; }
    .label { font-size: 12.5px; font-weight: 600; }
    .hint { margin: 0; font-size: 12px; color: var(--muted); font-weight: 400; }
    .mono {
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface);
        font: 12.5px/1.45 var(--mono);
        color: var(--text);
        min-width: 0;
    }
    .preview {
        margin: 0;
        padding: 6px 10px;
        border-radius: var(--radius);
        background: #ddf4ff;
        color: #0a3069;
        font-size: 12.5px;
    }
    .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
    .row-main { display: flex; align-items: center; gap: 6px; }
    .row-main .mono { flex: 1; }
    .row.invalid .mono { border-color: var(--danger); }
    .count {
        flex: none;
        font-size: 11.5px;
        color: var(--accent);
        font-variant-numeric: tabular-nums;
        min-width: 48px;
        text-align: right;
    }
    .count.zero { color: var(--muted); }
    .remove {
        flex: none;
        width: 24px;
        height: 24px;
        border: none;
        border-radius: var(--radius);
        background: none;
        color: var(--muted);
        font-size: 16px;
        cursor: pointer;
    }
    .remove:hover { background: var(--hover); color: var(--text); }
    .row-error, .error { margin: 2px 0 0; font-size: 12px; color: var(--danger); }
    .none { margin: 0; font-size: 12px; color: var(--muted); font-style: italic; }
    .add-row { display: flex; gap: 6px; }
    .add-row .mono { flex: 1; }
    .presets { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
    .preset { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .preset-label {
        border: none;
        background: none;
        padding: 0 4px 0 0;
        font-size: 11.5px;
        font-weight: 600;
        color: var(--muted);
        cursor: pointer;
        min-width: 120px;
        text-align: left;
    }
    .preset-label:hover { color: var(--accent); }
    .chip {
        display: inline-flex;
        gap: 4px;
        align-items: center;
        padding: 1px 8px;
        border: 1px solid var(--border);
        border-radius: 999px;
        background: var(--surface-muted);
        font: 11.5px/1.6 var(--mono);
        color: var(--text);
        cursor: pointer;
    }
    .chip:hover { background: var(--hover); }
    .chip.active { background: #ddf4ff; border-color: #54aeff; color: var(--accent); }
    .toggle { display: flex; gap: 8px; align-items: flex-start; font-size: 12.5px; cursor: pointer; }
    .toggle input { margin-top: 3px; }
    .toggle > span { display: flex; flex-direction: column; gap: 2px; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; }
    .btn {
        display: inline-flex;
        align-items: center;
        height: 28px;
        padding: 0 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--surface-muted);
        color: var(--text);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }
    .btn:hover:not(:disabled) { background: var(--hover); }
    .btn:disabled { opacity: 0.6; cursor: default; }
    .btn.primary { border-color: transparent; background: var(--open); color: #fff; }
</style>
