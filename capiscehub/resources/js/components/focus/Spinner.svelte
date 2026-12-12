<script lang="ts">
    let { size = 14, label }: { size?: number; label?: string } = $props();
</script>

<span class="f-spin" style="width:{size}px;height:{size}px" role={label ? 'status' : undefined} aria-label={label}></span>

<style>
    .f-spin {
        display: inline-block;
        flex: none;
        border: 2px solid currentColor;
        border-right-color: transparent;
        border-radius: 50%;
        opacity: 0.85;
        animation: f-spin 0.7s linear infinite;
    }
    @keyframes f-spin {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .f-spin {
            animation-duration: 2s;
        }
    }
</style>
