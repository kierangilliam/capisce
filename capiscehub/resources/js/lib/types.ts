export type User = {
    id: number;
    name: string;
    email: string;
    github_login: string | null;
    avatar_url: string | null;
};

export type Repository = {
    id: number;
    owner: string;
    name: string;
    default_branch: string;
};

export type FileComprehension = {
    path: string;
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

export type Comment = {
    id: number;
    repository_id: number;
    user_id: number;
    pull_number: number | null;
    branch: string;
    path: string;
    item_key: string | null;
    line: number;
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
    transformed: string | null;
    transform_error: string | null;
};
