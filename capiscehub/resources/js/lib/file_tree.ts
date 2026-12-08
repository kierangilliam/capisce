export type TreeFileItem = {
    path: string;
    viewed: boolean;
    auto_viewed?: boolean;
    changed?: boolean;
    flagged?: boolean;
    status?: string;
    additions?: number;
    deletions?: number;
};

export type TreeNode =
    | {
          kind: 'dir';
          name: string;
          path: string;
          children: TreeNode[];
      }
    | {
          kind: 'file';
          name: string;
          path: string;
          item: TreeFileItem;
      };

type MutableDir = {
    name: string;
    path: string;
    dirs: Map<string, MutableDir>;
    files: { name: string; item: TreeFileItem }[];
};

function compact_dir(dir: MutableDir): TreeNode {
    let current = dir;
    let label = current.name;

    while (current.files.length === 0 && current.dirs.size === 1) {
        const only_child = current.dirs.values().next().value;
        if (!only_child) break;
        current = only_child;
        label = `${label}/${current.name}`;
    }

    const child_dirs = [...current.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(compact_dir);

    const child_files: TreeNode[] = [...current.files]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({
            kind: 'file',
            name: entry.name,
            path: entry.item.path,
            item: entry.item,
        }));

    return {
        kind: 'dir',
        name: label,
        path: current.path,
        children: [...child_dirs, ...child_files],
    };
}

export function build_file_tree(items: TreeFileItem[]): TreeNode[] {
    const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] };

    for (const item of items) {
        const parts = item.path.split('/').filter(Boolean);
        const filename = parts.pop();
        if (!filename) continue;

        let current = root;
        let prefix = '';
        for (const segment of parts) {
            prefix = prefix ? `${prefix}/${segment}` : segment;
            let next = current.dirs.get(segment);
            if (!next) {
                next = { name: segment, path: prefix, dirs: new Map(), files: [] };
                current.dirs.set(segment, next);
            }
            current = next;
        }
        current.files.push({ name: filename, item });
    }

    const top_dirs = [...root.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(compact_dir);

    const top_files: TreeNode[] = [...root.files]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({
            kind: 'file',
            name: entry.name,
            path: entry.item.path,
            item: entry.item,
        }));

    return [...top_dirs, ...top_files];
}

export function collect_dir_files(node: TreeNode): TreeFileItem[] {
    if (node.kind === 'file') return [node.item];
    const items: TreeFileItem[] = [];
    for (const child of node.children) {
        items.push(...collect_dir_files(child));
    }
    return items;
}

export function ancestor_dir_paths(nodes: TreeNode[], target_file: string): string[] {
    const ancestors: string[] = [];

    function walk(list: TreeNode[]): boolean {
        for (const node of list) {
            if (node.kind === 'file') {
                if (node.path === target_file) return true;
            } else if (walk(node.children)) {
                ancestors.push(node.path);
                return true;
            }
        }
        return false;
    }

    walk(nodes);
    return ancestors;
}

/** Paths in the order the file tree lists them: folders before files at every level, each alphabetical. */
export function tree_file_order(paths: string[]): string[] {
    return build_file_tree(paths.map((path) => ({ path, viewed: false })))
        .flatMap(collect_dir_files)
        .map((item) => item.path);
}
