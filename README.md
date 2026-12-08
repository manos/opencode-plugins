# opencode-plugins

Personal OpenCode Desktop V2 plugins, each published as an independent npm package.

## Plugins

| Plugin | npm | What it does |
| --- | --- | --- |
| [archive-on-close](packages/archive-on-close/README.md) | [`opencode-archive-on-close`](https://www.npmjs.com/package/opencode-archive-on-close) | Automatically archives sessions when you close their sidebar tab (and unarchives on reopen). |
| [tab-pr-status](packages/tab-pr-status/README.md) | [`opencode-tab-pr-status`](https://www.npmjs.com/package/opencode-tab-pr-status) | Colored GitHub PR merge/CI status icons on sidebar tabs with a multi-PR hover popover. |
| [prompt-suggest](packages/prompt-suggest/README.md) | [`opencode-prompt-suggest`](https://www.npmjs.com/package/opencode-prompt-suggest) | Fast Codex-style next-prompt ghost-text suggestions in the Desktop composer (`Tab` to accept). |
| [subagent-preview](packages/subagent-preview/README.md) | [`opencode-subagent-preview`](https://www.npmjs.com/package/opencode-subagent-preview) | Collapsible live preview of parallel subagents above the composer and in a dockable panel. |

## Install

Install only the plugins you want:

```bash
opencode plugin add opencode-archive-on-close@latest
opencode plugin add opencode-tab-pr-status@latest
opencode plugin add opencode-prompt-suggest@latest
opencode plugin add opencode-subagent-preview@latest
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
