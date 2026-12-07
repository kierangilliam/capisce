import inertia from '@inertiajs/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import laravel from 'laravel-vite-plugin';
import { defineConfig, lazyPlugins } from 'vite-plus';

export default defineConfig({
    lint: {
        ignorePatterns: ['public/**', 'bootstrap/ssr/**', 'storage/**', 'target/**', 'src/**/*.bundle.js'],
        options: { denyWarnings: true, typeAware: true, typeCheck: true },
    },
    fmt: {
        printWidth: 120,
        tabWidth: 4,
        singleQuote: true,
        ignorePatterns: ['**/*.md', 'resources/views/**', 'src/**/*.bundle.js'],
    },
    plugins: lazyPlugins(() => [
        laravel({
            input: 'resources/js/app.ts',
            refresh: ['resources/views/**'],
            detectTls: false,
        }),
        inertia(),
        svelte(),
    ]),
    // ES workers can code-split, so syntax grammars load lazily inside the highlight worker.
    worker: { format: 'es' },
    server: {
        host: 'localhost',
        watch: { ignored: ['**/storage/**', '**/target/**'] },
    },
});
