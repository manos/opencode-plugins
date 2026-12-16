# opencode-subagent-preview

OpenCode Desktop V2 plugin that adds a collapsible live preview of parallel subagents above the composer (`ComposerPill`) and in a dockable side/bottom panel.

![Subagent preview composer pill and collapsible popover in OpenCode Desktop](assets/subagent-popover.png)

## What it does

- **Composer pill above the prompt:** Appears when a session has 2 or more subagents (configurable to show for 1 too). Shows running/total counts with a pulsing indicator while active, or a done/stopped/failed summary once finished.
- **Collapsible preview popover:** Click the pill to inspect every active subagent plus the first 6 finished runs in your chosen order. Expand the history to see all runs. Each row shows local start time while running or finish time afterward, elapsed duration, and live activity. Hover over a title to read it in full.
- **Run details:** Expand a row or use Expand all to see the last 4 tool calls, latest output tail, and a link to the subagent's tab. Up to 2 active subagents auto-expand on open.
- **Sorting:** Running agents always come first. Choose Newest (default), Oldest, Status (failures first), or Longest duration. The popover and docked panel remember the same choice.
- **Dockable side/bottom panel:** Click the pin icon in the popover (or run `/subagents`) to keep the live collapsible list open beside or below the timeline while you work.
- **Settings:** Configure under **Settings > General > Subagent preview** (enable/disable, keep finished subagents, show for single subagent).

## Install

```bash
opencode plugin add opencode-subagent-preview@latest
```

Or add it to `~/.config/opencode/opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "opencode-subagent-preview@latest"
  ]
}
```

## Development

```bash
bun install
bun run typecheck
bun test
bun run build
```

## License

MIT
