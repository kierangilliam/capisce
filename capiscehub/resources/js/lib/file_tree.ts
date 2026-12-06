import type { FileComprehension } from '@/lib/types';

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
          file: FileComprehension;
      };

export type VisibleRow =
    | {
          kind: 'dir';
          name: string;
          path: string;
          depth: number;
          expanded: boolean;
          file_count: number;
      }
    | {
          kind: 'file';
          name: string;
          path: string;
          depth: number;
          file: FileComprehension;
      };

type MutableDir = {
    name: string;
    path: string;
    dirs: Map<string, MutableDir>;
    files: { name: string; file: FileComprehension }[];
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

    const child_dirs = [...current.dirs.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(compact_dir);

    const child_files: TreeNode[] = [...current.files]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({
            kind: 'file',
            name: entry.name,
            path: entry.file.path,
            file: entry.file,
        }));

    return {
        kind: 'dir',
        name: label,
        path: current.path,
        children: [...child_dirs, ...child_files],
    };
}

export function build_file_tree(files: FileComprehension[]): TreeNode[] {
    const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] };

    for (const file of files) {
        const parts = file.path.split('/').filter(Boolean);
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
        current.files.push({ name: filename, file });
    }

    const top_dirs = [...root.dirs.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(compact_dir);

    const top_files: TreeNode[] = [...root.files]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({
            kind: 'file',
            name: entry.name,
            path: entry.file.path,
            file: entry.file,
        }));

    return [...top_dirs, ...top_files];
}

function count_files(node: TreeNode): number {
    if (node.kind === 'file') return 1;
    let total = 0;
    for (const child of node.children) total += count_files(child);
    return total;
}

export function flatten_tree(
    nodes: TreeNode[],
    expanded_paths: Set<string>,
    force_expand: boolean,
    depth = 0,
): VisibleRow[] {
    const rows: VisibleRow[] = [];

    for (const node of nodes) {
        if (node.kind === 'dir') {
            const expanded = force_expand || expanded_paths.has(node.path);
            rows.push({
                kind: 'dir',
                name: node.name,
                path: node.path,
                depth,
                expanded,
                file_count: count_files(node),
            });
            if (expanded) {
                rows.push(...flatten_tree(node.children, expanded_paths, force_expand, depth + 1));
            }
        } else {
            rows.push({
                kind: 'file',
                name: node.name,
                path: node.path,
                depth,
                file: node.file,
            });
        }
    }

    return rows;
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
