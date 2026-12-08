# opencode-prompt-suggest

OpenCode Desktop V2 plugin for fast, reliable Codex-style next-prompt ghost-text suggestions in the composer. Press `Tab` to accept into your draft without sending.

![Next-prompt ghost text suggestion with Tab hint in the OpenCode Desktop composer](assets/composer-ghost.png)

## Features

- **Inline ghost text + `Tab` to accept:** After each assistant reply, displays a concise suggested next prompt right in the empty composer. Press `Tab` to insert it into your draft (never auto-sends), `Esc` to dismiss, or just start typing.
- **Exact model selection (no groups, no re-ranking, no Save button):** Pick any enabled model in **Settings > General > Prompt suggest**, or leave it on **Auto (fastest small model)** to pick a fast model from your connected providers. Changes take effect immediately.
- **Reliable plain-text parsing:** Uses OpenCode's stateless `experimental.generate.text` API with plain-text output (gracefully stripping accidental fences, quotes, or JSON wrappers) and surfaces clear error toasts if a chosen model fails.
- **Works on local and remote servers:** Pure Desktop GUI plugin with zero extra server setup or sidecar files.
- **Manual trigger:** Press `Option+Shift+P` (`Alt+Shift+P`) or run **Suggest next prompt** from the command palette at any time.

## Install

```sh
opencode plugin add opencode-prompt-suggest
```

Or install directly from GitHub:

```sh
opencode plugin add github:manos/opencode-prompt-suggest
```

Or clone the repo and point `~/.config/opencode/opencode.json(c)` at the local directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-prompt-suggest"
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

> Note: OpenCode Desktop's `./gui-experimental` API does not yet expose a native ghost-text slot in the composer, so this plugin overlays `[data-component="composer-editor"]`. A future Desktop UI change may require updating `src/ghost.ts` and `src/styles.css`.
