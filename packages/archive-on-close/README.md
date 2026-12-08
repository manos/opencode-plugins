# opencode-archive-on-close

OpenCode Desktop V2 plugin that automatically archives root sessions when you close their tab from the sidebar, and restores them if you reopen the tab.

![Archive on close settings in OpenCode Desktop](assets/settings.png)

## Features

- **Archive on tab close:** Closing a session tab immediately archives that root session on the server (subagent/child sessions are left alone).
- **Unarchive on reopen:** Reopening a closed tab with `Cmd+Shift+T` or opening an archived session from Session Search (`Cmd+Shift+F`) automatically restores it.
- **Skip running sessions:** Optionally keeps a session unarchived if it is still actively running when you close its tab.
- **Configurable in Settings:** Toggle each behavior under **Settings > General > Archive on close**, or disable the plugin under **Settings > Extensions > Plugins**.

## Install

```sh
opencode plugin add opencode-archive-on-close
```

Or install directly from GitHub:

```sh
opencode plugin add github:manos/opencode-archive-on-close
```

Or clone the repo and point `~/.config/opencode/opencode.json(c)` at the local directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-archive-on-close"
  ]
}
```

## Development

```sh
bun install
bun run typecheck
bun run build
```

Run `bun run dev` (`vite build --watch`) while editing; OpenCode Desktop reloads the GUI bundle automatically on rebuild.

> Note: OpenCode's `./gui-experimental` plugin API is experimental and may change between Desktop releases.
