export type TabState = {
    tabs: string[];
    active: string | undefined;
    preview?: string;
};

export type OpenTabOptions = {
    /** Pin the target tab so future single-clicks do not replace it. */
    pin?: boolean;
    /** Pin the currently active tab before opening the target (e.g. jump-to-definition / quick open). */
    pin_current?: boolean;
};

export type TabLabel = {
    name: string;
    folder?: string;
};

export function open_tab(state: TabState, path: string, options: OpenTabOptions = {}): TabState {
    let preview = state.preview;
    if (options.pin_current && preview && preview === state.active) {
        preview = undefined;
    }

    if (state.tabs.includes(path)) {
        const next_preview = options.pin && preview === path ? undefined : preview;
        return { tabs: state.tabs, active: path, preview: next_preview };
    }

    if (options.pin) {
        return { tabs: [...state.tabs, path], active: path, preview };
    }

    if (preview) {
        const preview_index = state.tabs.indexOf(preview);
        if (preview_index >= 0) {
            const tabs = [...state.tabs];
            tabs[preview_index] = path;
            return { tabs, active: path, preview: path };
        }
    }

    return { tabs: [...state.tabs, path], active: path, preview: path };
}

export function pin_tab(state: TabState, path: string): TabState {
    if (state.preview !== path) return state;
    return { tabs: state.tabs, active: state.active, preview: undefined };
}

export function close_tab(state: TabState, path: string): TabState {
    const index = state.tabs.indexOf(path);
    if (index < 0) return state;
    const tabs = state.tabs.filter((entry) => entry !== path);
    const preview = state.preview === path ? undefined : state.preview;
    if (state.active !== path) return { tabs, active: state.active, preview };
    return { tabs, active: tabs[index] ?? tabs[index - 1], preview };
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
