# opencode-prompt-suggest

OpenCode Desktop plugin for fast, reliable Codex-style next-prompt ghost-text suggestions in the composer. Press `Tab` to accept into your draft without sending.

![Next-prompt ghost text suggestion with Tab hint in the OpenCode Desktop composer](assets/composer-ghost.png)

## Features

- **Native inline ghost text + `Tab` to accept:** After each assistant reply, displays a concise suggested next prompt via OpenCode Desktop's native `Composer.SetGhostText` API. Press `Tab` to insert it into your draft (never auto-sends), `Esc` to dismiss, or just start typing.
- **Exact model selection (no groups, no re-ranking, no Save button):** Pick any enabled model in **Settings > General > Prompt suggest**, or leave it on **Auto (fastest small model)** to pick a fast model from your connected providers. Changes take effect immediately.
- **Reliable plain-text parsing:** Uses OpenCode's stateless `POST /api/experimental/generate/text` API with plain-text output (gracefully stripping accidental fences, quotes, or JSON wrappers) and surfaces clear error toasts if a chosen model fails.
- **Works on local and remote servers:** Pure Desktop GUI plugin (`./gui/plugin.toml`, contract `1.22`) with zero extra server setup or sidecar files.
- **Manual trigger:** Press `Option+Shift+P` (`Alt+Shift+P`) or run **Suggest next prompt** from the command palette at any time, including mid-turn.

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

OpenCode Desktop loads `gui/plugin.toml` and its TypeScript modules directly (run `opencode-desktop --plugin-dir packages/prompt-suggest/gui --plugin-hot` for live reload while editing).
