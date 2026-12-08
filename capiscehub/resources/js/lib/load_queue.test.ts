import { describe, expect, it } from 'vite-plus/test';
import { create_load_queue } from './load_queue';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('create_load_queue', () => {
    it('runs the lowest priorities first, a few at a time', async () => {
        const started: string[] = [];
        const gates = new Map<string, ReturnType<typeof deferred>>();
        const queue = create_load_queue({ concurrency: 2 });
        for (const [key, priority] of [
            ['c', 3],
            ['a', 1],
            ['d', 4],
            ['b', 2],
        ] as const) {
            gates.set(key, deferred());
            queue.want(key, priority, () => {
                started.push(key);
                return gates.get(key)!.promise;
            });
        }

        await flush();
        expect(started).toEqual(['a', 'b']);

        gates.get('b')!.resolve();
        await flush();
        expect(started).toEqual(['a', 'b', 'c']);
    });

    it('never starts jobs synchronously inside want', () => {
        let started = false;
        const queue = create_load_queue({ concurrency: 1 });
        queue.want('a', 0, async () => {
            started = true;
        });
        expect(started).toBe(false);
    });

    it('picks up new priorities for waiting jobs', async () => {
        const started: string[] = [];
        const gate = deferred();
        const queue = create_load_queue({ concurrency: 1 });
        queue.want('busy', 0, () => gate.promise);
        queue.want('far', 1, async () => void started.push('far'));
        queue.want('near', 2, async () => void started.push('near'));
        await flush();

        queue.reprioritize((key) => (key === 'near' ? 0 : 5));
        gate.resolve();
        await flush();
        await flush();
        expect(started).toEqual(['near', 'far']);
    });

    it('holds background jobs until foreground work is done', async () => {
        const started: string[] = [];
        const gate = deferred();
        const queue = create_load_queue({ concurrency: 3, idle_from: 100, idle_concurrency: 1 });
        queue.want('visible', 1, () => {
            started.push('visible');
            return gate.promise;
        });
        queue.want('idle-1', 100, async () => void started.push('idle-1'));
        queue.want('idle-2', 101, async () => void started.push('idle-2'));
        await flush();
        expect(started).toEqual(['visible']);

        gate.resolve();
        await flush();
        await flush();
        expect(started).toEqual(['visible', 'idle-1', 'idle-2']);
    });

    it('ignores a job that is already running and keeps going after a failure', async () => {
        let runs = 0;
        const queue = create_load_queue({ concurrency: 1 });
        const gate = deferred();
        queue.want('a', 0, () => {
            runs++;
            return gate.promise;
        });
        await flush();
        queue.want('a', 0, async () => void runs++);
        queue.want('b', 1, () => Promise.reject(new Error('boom')));
        queue.want('c', 2, async () => void runs++);
        gate.resolve();
        await flush();
        await flush();
        await flush();
        expect(runs).toBe(2);
        expect(queue.is_queued('c')).toBe(false);
    });
});
