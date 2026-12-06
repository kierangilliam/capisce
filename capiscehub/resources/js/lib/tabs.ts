export type TabState = {
    tabs: string[];
    active: string | undefined;
};

export type TabLabel = {
    name: string;
    folder?: string;
};

export function open_tab(state: TabState, path: string): TabState {
    if (state.tabs.includes(path)) {
        return state.active === path ? state : { tabs: state.tabs, active: path };
    }
    return { tabs: [...state.tabs, path], active: path };
}

export function close_tab(state: TabState, path: string): TabState {
    const index = state.tabs.indexOf(path);
    if (index < 0) return state;
    const tabs = state.tabs.filter((entry) => entry !== path);
    if (state.active !== path) return { tabs, active: state.active };
    return { tabs, active: tabs[index] ?? tabs[index - 1] };
}

export function tab_labels(paths: string[]): Map<string, TabLabel> {
    const by_name = new Map<string, string[]>();
    for (const path of paths) {
        const slash = path.lastIndexOf('/');
        const name = slash < 0 ? path : path.slice(slash + 1);
        const group = by_name.get(name) ?? [];
        group.push(path);
        by_name.set(name, group);
    }
    const labels = new Map<string, TabLabel>();
    for (const [name, group] of by_name) {
        if (group.length === 1) {
            labels.set(group[0] as string, { name });
            continue;
        }
        const parts_list = group.map((path) => path.split('/').slice(0, -1));
        for (let i = 0; i < group.length; i++) {
            const path = group[i] as string;
            const parts = parts_list[i] as string[];
            let folder: string | undefined;
            for (let depth = 1; depth <= parts.length; depth++) {
                const candidate = parts.slice(-depth).join('/');
                if (parts_list.every((other, j) => j === i || other.slice(-depth).join('/') !== candidate)) {
                    folder = candidate;
                    break;
                }
            }
            labels.set(path, folder ? { name, folder } : { name });
        }
    }
    return labels;
}
