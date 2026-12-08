# opencode-tab-pr-status

OpenCode Desktop V2 plugin that adds a colored GitHub pull request status icon (and count when a session touches multiple PRs) to the right edge of each sidebar tab, with a hover popover listing every PR.

![Sidebar tabs with colored PR status icons and multi-PR hover popover](assets/sidebar-popover.png)

![Light theme sidebar and PR badge color legend](assets/sidebar-light.png)

## Features

- **Right-edge sidebar badge:** Places a compact GitHub PR/merge icon at the far right of each vertical sidebar tab, fading the tab title cleanly before the icon and shifting neatly left of the unread dot or close button on hover.
- **Multi-PR count & hover popover:** When a session has more than one PR, displays the count next to the icon. Hovering opens a popover listing each PR's title, colored status, `owner/repo #number`, and `+additions -deletions`. Click any PR (or click a single-PR badge) to open it on GitHub.
- **Session-scoped discovery:** Tracks GitHub PRs actually created in each session (`gh pr create`, `gt submit`, GitHub MCP `create_pull_request`), ignoring PRs merely viewed, listed, or mentioned in chat. Optionally also includes the checked-out non-default branch's PR (off by default in Settings). Batched via `gh api graphql` and cached on the server.
- **Priority colors:**
  - **Red:** Failing CI checks, merge conflicts, or changes requested
  - **Yellow:** CI checks running / pending
  - **Green:** Open / passing / approved
  - **Grey:** Draft or closed without merge
  - **Purple:** Merged (shown once all PRs on the session are merged)
  - Tabs with no associated PR show nothing.
- **Settings & manual refresh:** Toggle the plugin or branch-PR detection under **Settings > General > Tab PR status**, or run **Refresh tab PR status** from the command palette.

## Requirements

- OpenCode Desktop V2 (`2.2+`, tested on `2.4.1`)
- `git` and an authenticated GitHub CLI (`gh auth login`) on the OpenCode server's `PATH`

## Install

```sh
opencode plugin add opencode-tab-pr-status
```

Or install directly from GitHub:

```sh
opencode plugin add github:manos/opencode-tab-pr-status
```

Or clone the repo and point `~/.config/opencode/opencode.json(c)` at the local directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-tab-pr-status"
  ]
}
```

## Development

```sh
bun install
bun run typecheck
bun test
bun run build
```

Run `bun run dev` (`vite build --watch`) while editing; OpenCode Desktop reloads the GUI bundle automatically on rebuild.

> Note: OpenCode Desktop's `./gui-experimental` API does not yet expose a native slot on sidebar tab rows, so this plugin injects badges into `[data-titlebar-tab]` DOM elements. A future Desktop UI layout change may require updating the selectors in `src/dom.ts` and `src/styles.css`.
