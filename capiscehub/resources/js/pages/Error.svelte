<script lang="ts">
    let { status, message }: { status: number; message?: string } = $props();
</script>

<svelte:head>
    <title>{status}</title>
</svelte:head>

<main class="error-page">
    <h1>{status}</h1>
    <p>{message ?? 'Something went wrong.'}</p>
    <a href="/">Go home</a>
</main>

<style>
    .error-page {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        color: var(--muted);
    }
    h1 {
        margin: 0;
        color: var(--text);
        font-size: 40px;
    }
</style>
