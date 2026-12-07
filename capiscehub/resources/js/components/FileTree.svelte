<script lang="ts">
    import { ancestor_dir_paths, build_file_tree, type TreeFileItem } from '@/lib/file_tree';
    import FileTreeNode from './FileTreeNode.svelte';

    let {
        items,
        active,
        can_track = true,
        force_expand = false,
        default_expand_all = false,
        storage_key,
        on_select,
        on_pin,
        on_prefetch,
        on_toggle_viewed,
        on_toggle_folder_viewed,
        on_toggle_flag,
    }: {
        items: TreeFileItem[];
        active: string | undefined;
        can_track?: boolean;
        force_expand?: boolean;
        default_expand_all?: boolean;
        storage_key?: string;
        on_select: (path: string) => void;
        on_pin?: (path: string) => void;
        on_prefetch?: (path: string) => void;
        on_toggle_viewed: (path: string) => void;
        on_toggle_folder_viewed: (paths: string[], mark_viewed: boolean) => void;
        on_toggle_flag: (path: string) => void;
    } = $props();

    let expanded = $state<Record<string, boolean>>({});
    let seeded_default = $state(false);

    let tree = $derived(build_file_tree(items));

    $effect(() => {
        if (default_expand_all && !seeded_default && tree.length > 0) {
            let collapsed = new Set<string>();
            if (storage_key && typeof localStorage !== 'undefined') {
                try {
                    const raw = localStorage.getItem(storage_key);
                    if (raw) collapsed = new Set(JSON.parse(raw) as string[]);
                } catch {
                    // ignore storage errors
                }
            }
            const next: Record<string, boolean> = {};
            const walk = (nodes: typeof tree) => {
                for (const node of nodes) {
                    if (node.kind === 'dir') {
                        next[node.path] = !collapsed.has(node.path);
                        walk(node.children);
                    }
                }
            };
            walk(tree);
            expanded = next;
            seeded_default = true;
        }
    });

    $effect(() => {
        if (!active) return;
        const ancestors = ancestor_dir_paths(tree, active);
        if (ancestors.length === 0) return;
        let changed = false;
        const next = { ...expanded };
        for (const dir_path of ancestors) {
            if (!next[dir_path]) {
                next[dir_path] = true;
                changed = true;
            }
        }
        if (changed) expanded = next;
    });

    function toggle_dir(path: string) {
        const next = { ...expanded, [path]: !expanded[path] };
        expanded = next;
        if (storage_key && typeof localStorage !== 'undefined') {
            try {
                const collapsed = Object.entries(next)
                    .filter(([, open]) => !open)
                    .map(([dir]) => dir);
                localStorage.setItem(storage_key, JSON.stringify(collapsed));
            } catch {
                // ignore storage errors
            }
        }
    }
</script>

<ul class="file-list" role="tree">
    {#each tree as node (node.kind + ':' + node.path)}
        <FileTreeNode
            {node}
            depth={0}
            {active}
            {expanded}
            {force_expand}
            {can_track}
            on_toggle_dir={toggle_dir}
            {on_select}
            {on_pin}
            {on_prefetch}
            {on_toggle_viewed}
            {on_toggle_folder_viewed}
            {on_toggle_flag}
        />
    {/each}
</ul>

<style>
    .file-list {
        list-style: none;
        margin: 0;
        padding: 4px 0 24px;
    }
</style>
