# opencode-native-notify (Deprecated)

> **Deprecated:** Native OS notifications with click-to-focus session switching are now fixed and built into the new non-Electron OpenCode Desktop (Rune) app, so this plugin is no longer needed. Its legacy Electron `.cjs` GUI bundle also no longer loads in OpenCode Desktop.

OpenCode Desktop V2 plugin that adds a native `desktop_notify` agent tool and RPC so notifications come directly from OpenCode Desktop instead of `osascript` / Script Editor. Clicking a notification brings OpenCode Desktop to the front and opens the exact session that sent it.

## Features

- **Native `desktop_notify` tool:** Registers a direct tool (`desktop_notify`) that agents can call with `title`, optional `message`, `subtitle` (macOS), and `sound` override. Automatically attaches the calling `sessionID`.
- **Real OpenCode OS notifications:** Fires Electron's native `Notification` from the Desktop main process (`ai.opencode.desktop`), so clicking focuses OpenCode and switches straight to the originating session tab instead of launching Script Editor.
- **Always-show support:** Displays OS banners even when automatic per-turn banners are off in OpenCode's Settings > Notifications, and optionally even while OpenCode is already focused.
- **Multi-window deduplication:** Deduplicates notifications in the main process by event ID so multiple OpenCode windows never double-notify.
- **Configurable in Settings:** Toggle enabled state, always-show-when-focused, default sound, and send a test notification under **Settings > General > Desktop notifications** (or via Command Palette: `Send test desktop notification`).
- **Scriptable via RPC:** Exposes the `native-notify` RPC `send` method so external scripts or background jobs can also trigger native OpenCode notifications.

## Install

```sh
opencode plugin add opencode-native-notify@latest
```

Or install directly from GitHub:

```sh
opencode plugin add 'github:manos/opencode-plugins#main::path:packages/native-notify'
```

Or clone the monorepo and point `~/.config/opencode/opencode.json(c)` at the local directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-plugins/packages/native-notify"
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

> Note: On macOS, make sure **System Settings > Notifications > OpenCode** has **Allow Notifications** enabled, or macOS will silently drop banners.
>
> Note: OpenCode's `./gui-experimental` plugin API is experimental and may change between Desktop releases.
