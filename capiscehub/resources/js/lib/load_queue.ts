// Runs keyed async jobs a few at a time, lowest priority number first. Priorities can change while jobs wait
// (e.g. as files scroll in and out of view). Jobs at or above `idle_from` are background work: they start only
// when no foreground job is running or waiting, and at most `idle_concurrency` of them at once.

export type LoadQueueOptions = {
    concurrency: number;
    idle_from?: number;
    idle_concurrency?: number;
    // Defers starting jobs so callers (e.g. Svelte effects) never run them synchronously.
    schedule?: (pump: () => void) => void;
};

type Entry = { key: string; priority: number; run: () => Promise<void> };

export type LoadQueue = {
    want: (key: string, priority: number, run: () => Promise<void>) => void;
    reprioritize: (priority_of: (key: string) => number) => void;
    is_queued: (key: string) => boolean;
    clear: () => void;
};

export function create_load_queue({
    concurrency,
    idle_from = Number.POSITIVE_INFINITY,
    idle_concurrency = 1,
    schedule = (pump) => queueMicrotask(pump),
}: LoadQueueOptions): LoadQueue {
    const pending = new Map<string, Entry>();
    const running = new Map<string, boolean>();
    let pump_scheduled = false;

    function running_count(idle: boolean): number {
        let count = 0;
        for (const is_idle of running.values()) if (is_idle === idle) count++;
        return count;
    }

    function next_entry(): Entry | undefined {
        let best: Entry | undefined;
        for (const entry of pending.values()) {
            if (!best || entry.priority < best.priority) best = entry;
        }
        return best;
    }

    function pump() {
        pump_scheduled = false;
        while (running.size < concurrency) {
            const entry = next_entry();
            if (!entry) return;
            const idle = entry.priority >= idle_from;
            if (idle && (running_count(false) > 0 || running_count(true) >= idle_concurrency)) return;
            pending.delete(entry.key);
            running.set(entry.key, idle);
            void entry
                .run()
                .catch(() => {})
                .finally(() => {
                    running.delete(entry.key);
                    request_pump();
                });
        }
    }

    function request_pump() {
        if (pump_scheduled) return;
        pump_scheduled = true;
        schedule(pump);
    }

    return {
        want(key, priority, run) {
            if (running.has(key)) return;
            const existing = pending.get(key);
            if (existing) {
                existing.priority = priority;
                existing.run = run;
            } else {
                pending.set(key, { key, priority, run });
            }
            request_pump();
        },
        reprioritize(priority_of) {
            for (const entry of pending.values()) entry.priority = priority_of(entry.key);
            request_pump();
        },
        is_queued(key) {
            return pending.has(key) || running.has(key);
        },
        clear() {
            pending.clear();
        },
    };
}
