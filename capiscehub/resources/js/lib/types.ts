import type { RenderedFile } from './rendered';

/** The syntax pseudocode is written in, chosen during onboarding. */
export type PseudocodeFlavor = 'python' | 'typescript' | 'php';

export type User = {
    id: number;
    name: string;
    email: string;
    github_login: string | null;
    avatar_url: string | null;
    pseudocode_flavor: PseudocodeFlavor | null;
    /** Where `/` opens for this user, e.g. `/acme/api/pulls`; null for the default home page. */
    home_path?: string | null;
};

export type Repository = {
    id: number | null;
    owner: string;
    name: string;
    default_branch: string;
    description?: string | null;
    html_url?: string;
};

export type GitHubUserRepository = {
    owner: string;
    name: string;
    full_name: string;
    default_branch: string;
    description: string | null;
    private: boolean;
    updated_at: string;
};

export type GitHubPullRequest = {
    number: number;
    title: string;
    state: string;
    draft: boolean;
    merged: boolean;
    html_url: string;
    user_login: string;
    head_ref: string;
    base_ref: string;
    updated_at: string;
};

export type GitHubPullDetail = {
    number: number;
    title: string;
    body: string | null;
    body_html?: string | null;
    state: string;
    draft: boolean;
    merged: boolean;
    mergeable: boolean | null;
    mergeable_state: string | null;
    html_url: string;
    user_login: string;
    head_ref: string;
    head_sha: string;
    base_ref: string;
    base_sha: string;
    additions: number;
    deletions: number;
    changed_files: number;
    updated_at: string;
};

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export type GitHubPullFile = {
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    changes: number;
    patch: string | null;
    previous_filename: string | null;
};

export type GitHubPullComment = {
    id: number;
    path: string;
    line: number | null;
    side: string;
    body: string;
    author: string;
    author_avatar_url: string | null;
    created_at: string;
    in_reply_to_id: number | null;
    html_url: string;
};

export type PullStackEntry = {
    number: number;
    title: string;
    head_ref: string;
    head_sha: string;
    draft: boolean;
};

export type PullStack = {
    position: number;
    base_branch: string;
    pulls: PullStackEntry[];
};

/** Fresh mergeability from GitHub (GET .../merge), used to notice a rebase or retarget since load. */
export type PullMergeState = {
    number: number;
    state: string;
    merged: boolean;
    draft: boolean;
    mergeable: boolean | null;
    mergeable_state: string | null;
    head_sha: string;
    base_ref: string;
    /** Missing when GitHub's open pull requests couldn't be listed, so whether it's stacked is unknown. */
    stack?: PullStack | null;
};

export type StackMergeStatus = 'queued' | 'running' | 'merged' | 'enqueued' | 'failed';
export type StackMergeStepStatus = 'pending' | 'merging' | 'merged' | 'enqueued' | 'failed';

export type StackMergeStep = {
    number: number;
    title: string;
    head_ref: string;
    head_sha: string;
    status: StackMergeStepStatus;
    message: string | null;
};

/** A "Merge stack up to here" run, merged bottom-first into base_branch by a background job. */
export type StackMerge = {
    id: number;
    pull_number: number;
    base_branch: string;
    merge_method: MergeMethod;
    delete_branches: boolean;
    mode: '' | 'native' | 'sequential';
    status: StackMergeStatus;
    message: string | null;
    steps: StackMergeStep[];
    created_at: string;
    updated_at: string;
};

export type FileComprehension = {
    path: string;
    content_hash: string | null;
    auto_viewed: boolean;
    read: boolean;
    changed_since_read: boolean;
};

export type ComprehensionSummary = {
    total_files: number;
    read_files: number;
    auto_viewed_files: number;
    changed_since_read: number;
    percent: number;
    files: FileComprehension[];
};

export type CommentSide = 'LEFT' | 'RIGHT';

/** A private comment for your agent, stored in Capisce (never posted to GitHub). */
export type Comment = {
    id: number;
    repository_id: number;
    user_id: number;
    pull_number: number | null;
    branch: string;
    path: string;
    item_key: string | null;
    line: number;
    /** LEFT: `line` is in the PR base (a deleted line); RIGHT: in `commit_sha`. */
    side: CommentSide;
    commit_sha: string;
    code_snippet: string | null;
    parent_id: number | null;
    author_kind: string;
    body: string;
    carried_to_main: boolean;
    resolved_at: string | null;
    created_at: string;
};

export type BlobResponse = {
    path: string;
    git_ref: string;
    raw: string;
    /** Output of a text-only `.capisce` transform script. */
    transformed: string | null;
    /** Server-rendered pseudocode with line mapping and symbols. */
    rendered: RenderedFile | null;
    transform_error: string | null;
};
