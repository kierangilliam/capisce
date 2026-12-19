<script lang="ts">
    import { sign_in_href } from '@/lib/sign_in';

    // Shown when GitHub's rate limit runs out. Signed-out readers share the server's small hourly
    // allowance, so for them signing in is the fix, and the button sits right beside the message.
    let { signed_in, banner = false }: { signed_in: boolean; banner?: boolean } = $props();
</script>

<div class="rate-limit" class:banner role="alert">
    {#if signed_in}
        <span>GitHub is limiting requests from your account right now. Try again in a few minutes.</span>
    {:else}
        <span>
            GitHub limits how much signed-out visitors can load, and that allowance has run out for now. Sign in to keep
            reading with your own GitHub account, or try again within the hour.
        </span>
        <a class="sign-in" href={sign_in_href()} onclick={(event) => (event.currentTarget.href = sign_in_href())}>Sign in with GitHub</a>
    {/if}
</div>

<style>
    .rate-limit {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px 14px;
        margin: 12px;
        padding: 10px 14px;
        border: 1px solid #f5d48a;
        border-radius: 8px;
        background: #fff8e1;
        font-size: 13px;
        line-height: 1.45;
        color: var(--text);
    }
    .rate-limit.banner {
        margin: 0;
        border-width: 0 0 1px;
        border-radius: 0;
        padding: 6px 14px;
        font-size: 12.5px;
    }
    .rate-limit span {
        flex: 1 1 260px;
    }
    .sign-in {
        flex: none;
        display: inline-flex;
        align-items: center;
        height: 30px;
        padding: 0 12px;
        border-radius: 8px;
        background: var(--f-ink, #111);
        color: #fff;
        font-weight: 600;
        font-size: 12.5px;
    }
    .sign-in:hover {
        text-decoration: none;
        filter: brightness(1.15);
    }
    .sign-in:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }
</style>
