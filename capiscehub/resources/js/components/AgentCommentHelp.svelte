<script lang="ts">
    // "?" next to the private agent comment option: explains where these comments go.
    let { placement = 'bottom' }: { placement?: 'top' | 'bottom' } = $props();
    const tip_id = $props.id();
</script>

<span class="agent-help">
    <button type="button" class="help-btn" aria-label="About private agent comments" aria-describedby={tip_id}>?</button>
    <span id={tip_id} role="tooltip" class="help-tip {placement}">
        Private agent comments are saved in Capisce and are <strong>not posted to GitHub</strong>. Your coding
        agents can read, reply to, and resolve them through Capisce's MCP server with the
        <code>list_comments</code>, <code>reply_to_comment</code>, and <code>resolve_comment</code> tools.
    </span>
</span>

<style>
    .agent-help {
        position: relative;
        display: inline-flex;
        align-items: center;
    }
    .help-btn {
        display: inline-grid;
        place-items: center;
        width: 16px;
        height: 16px;
        padding: 0;
        border: 1px solid var(--border);
        border-radius: 50%;
        background: var(--surface);
        color: var(--muted);
        font: 600 10.5px/1 var(--sans);
        cursor: help;
    }
    .help-btn:hover,
    .help-btn:focus-visible {
        border-color: var(--accent);
        color: var(--accent);
    }
    .help-tip {
        position: absolute;
        left: -8px;
        z-index: 30;
        display: none;
        width: 280px;
        padding: 8px 10px;
        border-radius: 6px;
        background: #1f2328;
        color: #fff;
        font: 400 12px/1.45 var(--sans);
        text-align: left;
        white-space: normal;
        box-shadow: 0 4px 12px rgba(15, 23, 42, 0.25);
    }
    .help-tip.top {
        bottom: calc(100% + 6px);
    }
    .help-tip.bottom {
        top: calc(100% + 6px);
    }
    .help-tip code {
        padding: 0 3px;
        border-radius: 3px;
        background: rgba(255, 255, 255, 0.15);
        font-size: 11px;
    }
    .agent-help:hover .help-tip,
    .agent-help:focus-within .help-tip {
        display: block;
    }
</style>
