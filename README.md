# opencode-plugins

Personal OpenCode Desktop V2 plugins, each published as an independent npm package.

## Plugins

| Plugin | npm | What it does |
| --- | --- | --- |
| [archive-on-close](#archive-on-close) | [`opencode-archive-on-close`](https://www.npmjs.com/package/opencode-archive-on-close) | Automatically archives sessions when you close their sidebar tab (and unarchives on reopen). |
| [tab-pr-status](#tab-pr-status) | [`opencode-tab-pr-status`](https://www.npmjs.com/package/opencode-tab-pr-status) | Colored GitHub PR merge/CI status icons on sidebar tabs with a multi-PR hover popover. |
| [prompt-suggest](#prompt-suggest) | [`opencode-prompt-suggest`](https://www.npmjs.com/package/opencode-prompt-suggest) | Fast Codex-style next-prompt ghost-text suggestions in the Desktop composer (`Tab` to accept). |
| [subagent-preview](#subagent-preview) | [`opencode-subagent-preview`](https://www.npmjs.com/package/opencode-subagent-preview) | Collapsible live preview of parallel subagents above the composer and in a dockable panel. |
| [desktop-notify](#desktop-notify) | [`opencode-desktop-notify`](https://www.npmjs.com/package/opencode-desktop-notify) | Native `desktop_notify` agent tool and RPC with real OpenCode OS notifications and click-to-focus session switching. |

### archive-on-close

Automatically archives root sessions when you close their sidebar tab and restores them if you reopen via `Cmd+Shift+T` or Session Search, with a setting to skip still-running sessions. ([README](packages/archive-on-close/README.md) · [npm](https://www.npmjs.com/package/opencode-archive-on-close))

![Archive on close settings in OpenCode Desktop](packages/archive-on-close/assets/settings.png)

### tab-pr-status

Adds a color-coded GitHub PR status icon (red, yellow, green, grey, or purple) and multi-PR count to each sidebar tab, with a hover popover listing every PR created in the session. ([README](packages/tab-pr-status/README.md) · [npm](https://www.npmjs.com/package/opencode-tab-pr-status))

![Sidebar tabs with colored PR status icons and multi-PR hover popover](packages/tab-pr-status/assets/sidebar-popover.png)

### prompt-suggest

Shows Codex-style next-prompt ghost text in the empty composer after each assistant reply (`Tab` to accept into your draft without sending, `Esc` to dismiss), using auto or any enabled model. ([README](packages/prompt-suggest/README.md) · [npm](https://www.npmjs.com/package/opencode-prompt-suggest))

![Next-prompt ghost text suggestion with Tab hint in the OpenCode Desktop composer](packages/prompt-suggest/assets/composer-ghost.png)

### subagent-preview

Adds a live composer pill and collapsible popover for parallel subagents showing status, elapsed timers, recent tool calls, and output tails, plus a dockable side/bottom panel (`/subagents`). ([README](packages/subagent-preview/README.md) · [npm](https://www.npmjs.com/package/opencode-subagent-preview))

![Subagent preview composer pill and collapsible popover in OpenCode Desktop](packages/subagent-preview/assets/subagent-popover.png)

### desktop-notify

Adds a native `desktop_notify` tool and RPC that posts real OpenCode OS notifications (never Script Editor / `osascript`) and focuses the originating session when clicked, with settings for always-show-when-focused and sound. ([README](packages/desktop-notify/README.md) · [npm](https://www.npmjs.com/package/opencode-desktop-notify))

## Install

Install only the plugins you want:

```bash
opencode plugin add opencode-archive-on-close@latest
opencode plugin add opencode-tab-pr-status@latest
opencode plugin add opencode-prompt-suggest@latest
opencode plugin add opencode-subagent-preview@latest
opencode plugin add opencode-desktop-notify@latest
```

Or install directly from a GitHub subdirectory:

```bash
opencode plugin add 'github:manos/opencode-plugins#main::path:packages/subagent-preview'
```

## Development

```bash
bun install
bun run check
```

## Releasing a package

Bump `version` in `packages/<dir>/package.json`, commit, and push a tag named `<dir>@<version>`:

```bash
git tag 'subagent-preview@0.1.1'
git push origin main 'subagent-preview@0.1.1'
```

GitHub Actions (`.github/workflows/release.yml`) verifies the tag matches the package manifest, runs typecheck/tests/build, and publishes only that package to npm with OIDC provenance.

## License

MIT
