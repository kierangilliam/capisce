import type { GitHubPullRequest } from './types';

export type PullListRow =
    | { kind: 'pull'; pull: GitHubPullRequest }
    | { kind: 'stack'; key: string; base_ref: string; pulls: GitHubPullRequest[] };

/**
 * Groups open pull requests that build on each other (one's base branch is another's head branch) into
 * a single stack row, ordered parent before child. The stack takes the place of its first member in
 * the list, so the list keeps GitHub's ordering. Closed and merged pull requests are never grouped.
 */
export function group_pull_stacks(pulls: GitHubPullRequest[]): PullListRow[] {
    const open = pulls.filter((pull) => pull.state === 'open' && !pull.merged);
    const by_head = new Map<string, GitHubPullRequest>();
    for (const pull of open) if (!by_head.has(pull.head_ref)) by_head.set(pull.head_ref, pull);

    const parent_of = (pull: GitHubPullRequest) => {
        const parent = by_head.get(pull.base_ref);
        return parent && parent.number !== pull.number ? parent : undefined;
    };
    const children = new Map<number, GitHubPullRequest[]>();
    for (const pull of open) {
        const parent = parent_of(pull);
        if (parent) children.set(parent.number, [...(children.get(parent.number) ?? []), pull]);
    }

    const root_of = (pull: GitHubPullRequest) => {
        const seen = new Set([pull.number]);
        let root = pull;
        for (let parent = parent_of(root); parent && !seen.has(parent.number); parent = parent_of(root)) {
            seen.add(parent.number);
            root = parent;
        }
        return root;
    };

    const members_from = (root: GitHubPullRequest) => {
        const ordered: GitHubPullRequest[] = [];
        const seen = new Set<number>();
        const visit = (pull: GitHubPullRequest) => {
            if (seen.has(pull.number)) return;
            seen.add(pull.number);
            ordered.push(pull);
            for (const child of children.get(pull.number) ?? []) visit(child);
        };
        visit(root);
        return ordered;
    };

    const rows: PullListRow[] = [];
    const placed = new Set<number>();
    for (const pull of pulls) {
        if (placed.has(pull.number)) continue;
        const is_open = pull.state === 'open' && !pull.merged;
        const members = is_open ? members_from(root_of(pull)) : [pull];
        for (const member of members) placed.add(member.number);
        if (members.length < 2) {
            rows.push({ kind: 'pull', pull });
        } else {
            rows.push({
                kind: 'stack',
                key: `stack-${members[0].number}`,
                base_ref: members[0].base_ref,
                pulls: members,
            });
        }
    }
    return rows;
}

/** When a row last changed: the pull request's update, or a stack's most recent member update. */
export function row_updated_at(row: PullListRow): string {
    if (row.kind === 'pull') return row.pull.updated_at;
    return row.pulls.map((pull) => pull.updated_at).reduce((a, b) => (a > b ? a : b));
}

export type PullDay = { key: string; label: string; rows: PullListRow[] };

/**
 * Orders rows newest-updated first and splits them into local calendar days, labelled like "Dec 12"
 * (with the year once it isn't the current one).
 */
export function group_rows_by_day(rows: PullListRow[], now: Date = new Date()): PullDay[] {
    const sorted = rows
        .map((row) => ({ row, at: new Date(row_updated_at(row)) }))
        .sort((a, b) => b.at.getTime() - a.at.getTime());

    const days: PullDay[] = [];
    for (const { row, at } of sorted) {
        const valid = !Number.isNaN(at.getTime());
        const key = valid ? `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}` : 'unknown';
        const last = days[days.length - 1];
        if (last?.key === key) {
            last.rows.push(row);
            continue;
        }
        const label = valid
            ? at.toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
              })
            : '—';
        days.push({ key, label, rows: [row] });
    }
    return days;
}
