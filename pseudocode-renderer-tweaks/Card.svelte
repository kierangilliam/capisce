<script lang="ts">
    let { name, active }: { name: string; active: boolean } = $props();

    function greet(who: string): string {
        return `hi ${who}`;
    }
</script>

<div class="card rounded-lg p-4" id="greeting">
    <p class:active class:wide={active && name.length > 3} class="text-sm">{greet(name)}</p>
</div>

<style>
    .card { color: red; }
</style>
