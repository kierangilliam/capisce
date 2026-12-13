<script lang="ts">
    import Icon from '@/components/focus/Icon.svelte';
    import { flavor } from '@/lib/flavor.svelte';
</script>

{#if flavor.error}
    <div class="flavor-notice" role="alert">
        <Icon name="warn" size={15} />
        <span>{flavor.error}</span>
        <button type="button" onclick={() => (flavor.error = null)}>Dismiss</button>
    </div>
{/if}

<style>
    .flavor-notice {
        position: fixed;
        left: 50%;
        bottom: calc(24px + env(safe-area-inset-bottom, 0px));
        z-index: 80;
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: min(520px, calc(100vw - 32px));
        padding: 8px 12px;
        border-radius: 9px;
        background: #ffebe9;
        color: var(--danger);
        box-shadow: 0 8px 24px #0b0c0e1f;
        font-size: 13px;
        font-weight: 600;
        transform: translateX(-50%);
    }
    button {
        flex: none;
        padding: 0;
        border: 0;
        background: none;
        color: inherit;
        font-size: 13px;
        text-decoration: underline;
    }
</style>
