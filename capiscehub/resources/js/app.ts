import '../css/app.css';
import { createInertiaApp } from '@inertiajs/svelte';
import { mount, type Component } from 'svelte';

const pages = import.meta.glob<{ default: Component }>('./pages/**/*.svelte', { eager: true });

void createInertiaApp({
    resolve: (name) => {
        const page = pages[`./pages/${name}.svelte`];
        if (!page) throw new Error(`Page not found: ${name}`);
        return page;
    },
    setup({ el, App, props }) {
        if (!el) return;
        mount(App, { target: el, props });
    },
});
