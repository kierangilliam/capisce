/** One place `/` can open; `path: null` is the default home page. */
export type HomeChoice = { path: string | null; label: string; sub: string };

type RepositoryRef = { owner: string; name: string };

export function repository_pulls_path(repository: RepositoryRef): string {
    return `/${repository.owner}/${repository.name}/pulls`;
}

function describe(path: string): HomeChoice {
    if (path === '/repositories') return { path, label: 'Your repositories', sub: 'Your pinned repositories' };
    const [owner, name, rest] = path.slice(1).split('/');
    const slug = `${owner}/${name}`;
    return rest === 'pulls'
        ? { path, label: `${slug} pull requests`, sub: path }
        : { path, label: `${slug} code`, sub: path };
}

/** The label for the menu row: what `/` opens now. */
export function home_label(current: string | null | undefined): string {
    return current ? describe(current).label : 'Default';
}

/**
 * The choices offered for `/`: the default, Your repositories, the saved page (if it's something
 * else), and the pull requests of the repository being looked at.
 */
export function home_choices(
    current: string | null | undefined,
    repository: RepositoryRef | null | undefined,
): HomeChoice[] {
    const choices: HomeChoice[] = [
        { path: null, label: 'Default', sub: 'The Capisce Hub start page' },
        describe('/repositories'),
    ];
    const add = (path: string) => {
        if (!choices.some((choice) => choice.path === path)) choices.push(describe(path));
    };
    if (current) add(current);
    if (repository?.owner && repository.name) add(repository_pulls_path(repository));
    return choices;
}
