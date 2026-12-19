/** The sign-in link, bringing the reader back to the page they are on once GitHub lets them in. */
export function sign_in_href(): string {
    if (typeof window === 'undefined') return '/auth/github/redirect';
    const here = window.location.pathname + window.location.search;
    return `/auth/github/redirect?return_to=${encodeURIComponent(here)}`;
}
