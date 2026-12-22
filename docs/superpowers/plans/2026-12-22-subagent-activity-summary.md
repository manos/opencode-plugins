# Subagent Activity and Finished Summaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make collapsed subagent cards immediately legible by showing live human-readable activity while running, clean lead-line fallbacks plus cached fast-model one-sentence summaries when finished, and two-line wrapping for titles and preview text.

**Architecture:** Split pure preview extraction (`gui/subagents.ts`) and pure finished-summary prompt/model/cache helpers (`gui/summary.ts`) from the Rune UI rendering (`gui/subagent-list.ts`) and host/server orchestration (`gui/init.ts`). Running cards update synchronously from live message/session state with zero model calls; visible finished cards render an immediate markdown-stripped lead takeaway and upgrade in place once a concurrency-limited fast-model summary completes and persists to plugin storage.

**Tech Stack:** TypeScript, Bun (`bun test`, `tsc --noEmit`), OpenCode Desktop Rune GUI plugin API (`@opencode/plugin` contract `1.22`, `@opencode/client`).

**Spec:** `docs/superpowers/specs/2026-12-22-subagent-activity-summary-design.md`

## Global Constraints

- Stay within `@opencode/plugin` contract `1.22` (`UiTextProps.maxLines` and `wrap` are supported since `1.15`).
- No em dashes in user-facing copy or generated summary instructions.
- Running subagent previews must never trigger LLM calls; fast-model calls happen only for finished (`done` / `interrupted`) visible subagents with loaded messages.
- Summary generation failures must fail silently to the deterministic fallback with no error toasts.
- Keep `packages/subagent-preview/src/subagents.ts` exporting pure functions testable under `bun test` without host globals.
- Release `opencode-subagent-preview@0.3.0` (matching `package.json`, `gui/plugin.toml`, and `bun.lock`) and pass `bun install --frozen-lockfile && bun run check`.

## Review Focus

- Streaming tool calls (`state.status === "streaming"`) arrive with partial JSON strings (`input: string`), not parsed objects; malformed/truncated JSON must never throw and should still extract known targets (`command`, `path`, `pattern`, `description`, `code`) when present.
- `execute` (Code Mode) calls contain multi-line JavaScript in `input.code`; comments or boilerplate shouldn't hide the actual `tools.<ns>.<fn>` call or first meaningful statement.
- Finished responses that start with markdown headings (`# Summary`), horizontal rules, code fences, raw file-path bullets (``- `/Users/...` ``), or end with `Confidence: 9/10` / `**Validation:** ...` must produce a clean human-readable takeaway instead of raw markdown or trailing metadata.
- Re-opened or resumed subagents that gain new messages after finishing must invalidate any previously cached summary via the message anchor rather than showing a stale summary forever.
- Opening a session with dozens of finished subagents must summarize only visible rows with bounded concurrency (max 2) and deduplication so it never stampedes `/api/experimental/generate/text`.

---

### Task 1: Readable Live Activity and Lead-Line Fallback (`gui/subagents.ts`)

**Files:**
- Modify: `packages/subagent-preview/gui/subagents.ts`
- Test: `packages/subagent-preview/test/subagents.test.ts`

**Interfaces:**
- Consumes: existing `SubagentMessageInfo`, `SubagentDataSource`, `SubagentPreview` types in `packages/subagent-preview/gui/subagents.ts`.
- Produces:
  - `export type SubagentWaitingState = "permission" | "question"`
  - `export type SubagentActivityKind = "prose" | "code"`
  - `SubagentPreview` gains `readonly activityKind: SubagentActivityKind`
  - `SubagentDataSource` gains optional `waiting?(sessionId: string): SubagentWaitingState | undefined` and `summary?(sessionId: string): string | undefined`
  - `export function formatToolActivity(name: string, rawInput: unknown): { readonly text: string; readonly kind: SubagentActivityKind }`
  - `export function extractReasoningActivity(raw: string): string | undefined`
  - `export function extractLeadSummary(raw: string): string | undefined`
  - `export function extractSubagentPreview(messages: readonly SubagentMessageInfo[], state: SubagentState, options?: { readonly waiting?: SubagentWaitingState; readonly summary?: string }): SubagentPreview`

- [ ] **Step 1: Write failing tests in `packages/subagent-preview/test/subagents.test.ts`**

Add tests covering:
- `formatToolActivity` for `shell` (`Running bun test`, `kind: "code"`), `read` (`Reading src/gui.tsx`, `kind: "prose"`), `edit` (`Editing src/gui.tsx`), `write` (`Writing src/new.ts`), `grep` (`Searching "ComposerPill"`), `glob` (`Finding src/**/*.ts`), `webfetch` (`Fetching opencode.ai/docs/plugins/`), `websearch` (`Searching web: temporal retry`), `skill` (`Loading skill systematic-debugging`), `subagent` (`Subagent: Audit auth`), `execute` with Code Mode `tools.linear.search` (`Running tools.linear.search`, `kind: "code"`), `execute` with comment-only leading lines before `fetch(...)`, and partial streaming JSON strings (`'{"command":"pytest tests/a.py'`, malformed `'{"path":'`).
- `formatToolSummary` handles `execute` and partial streaming JSON safely without throwing.
- `extractReasoningActivity` prefers the latest `**Bold Heading**` in reasoning text, falls back to the last non-empty stripped line, and returns `undefined` on blank text.
- `extractLeadSummary` strips markdown (`**`, `` ` ``, `[text](url)`, headings, list bullets), skips bare headings (`# Summary`), separator lines, raw file-path bullets (``- `/Users/charlie/work/foo.ts` ``), and trailing metadata (`Confidence: 9/10`, `**Validation:** ...`), picking the first substantive takeaway line; falls back cleanly when only a short line exists.
- `extractSubagentPreview`:
  - `waiting: "permission"` -> `currentActivity: "Waiting for approval"`, `activityKind: "prose"` (takes precedence over active tools).
  - `waiting: "question"` -> `currentActivity: "Waiting for answer"`, `activityKind: "prose"`.
  - Running with `reasoning` text -> surfaces extracted reasoning heading instead of generic `"Thinking…"`, and still returns `"Thinking…"` when reasoning text is blank.
  - Running between tool calls (`lastPartType === "tool"`, tool completed, earlier text exists) -> keeps `"Last: Reading src/a.ts"` instead of flashing stale earlier text.
  - Finished (`done`) without cached summary -> uses `extractLeadSummary` instead of `lastNonEmptyLine`.
  - Finished (`done` / `interrupted`) with `options.summary` -> uses `options.summary` with `activityKind: "prose"`.
  - Finished (`failed`) -> still surfaces the error message even if `options.summary` is absent.
- `collectSubagents` threads `source.waiting?.(id)` and `source.summary?.(id)` into `extractSubagentPreview`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test packages/subagent-preview/test/subagents.test.ts`
Expected: FAIL (missing exports / old `currentActivity` behavior).

- [ ] **Step 3: Implement updates in `packages/subagent-preview/gui/subagents.ts`**

Implement the exact exported types and functions above:
- Increase `MAX_ACTIVITY_CHARS` to `160`.
- Add safe partial-JSON field extractor (`extractInputFields(rawInput)`) so streaming string inputs (`status === "streaming"`) extract targets without throwing.
- Add `extractCodeModeTarget(code)` to detect `tools.<ns>.<fn>` / `tools["ns"]["fn"]` or first meaningful non-comment statement for `execute`.
- Keep `formatToolSummary` compact for the expanded tool trail (preserving existing tests while improving `execute` and partial streaming inputs).
- Add `formatToolActivity`, `extractReasoningActivity`, and `extractLeadSummary`.
- Update `extractSubagentPreview` and `collectSubagents` to support `waiting`, `summary`, and `activityKind`.

- [ ] **Step 4: Run tests and typecheck to verify Task 1 passes**

Run: `bun test packages/subagent-preview/test/subagents.test.ts`
Expected: PASS (all existing + new tests green).

- [ ] **Step 5: Commit Task 1**

```bash
git add packages/subagent-preview/gui/subagents.ts packages/subagent-preview/test/subagents.test.ts
git commit -m "feat(subagent-preview): improve live activity and lead-line extraction"
```

---

### Task 2: Fast-Model Finished Summary Helper Module (`gui/summary.ts`)

**Files:**
- Create: `packages/subagent-preview/gui/summary.ts`
- Create: `packages/subagent-preview/src/summary.ts`
- Create: `packages/subagent-preview/test/summary.test.ts`

**Interfaces:**
- Consumes: `SubagentMessageInfo`, `formatToolSummary` from `packages/subagent-preview/gui/subagents.ts`.
- Produces (exported from `gui/summary.ts` and re-exported by `src/summary.ts`):
  - `export interface SummaryModelRef { readonly providerID: string; readonly id: string }`
  - `export interface SummaryCatalogModel { readonly providerID: string; readonly id: string; readonly name?: string; readonly enabled?: boolean; readonly status?: string; readonly capabilities?: { readonly input?: readonly string[]; readonly output?: readonly string[] } }`
  - `export interface CachedSummaryEntry { readonly text: string; readonly anchor: string; readonly updatedAt: number }`
  - `export function pickFastSummaryModel(catalog: readonly SummaryCatalogModel[], preferredProviderID?: string): SummaryModelRef | null`
  - `export function getSummaryAnchor(messages: readonly SubagentMessageInfo[], finishedAt?: number): string`
  - `export function buildFinishedSummaryPrompt(input: { readonly title?: string; readonly agent?: string; readonly state: "done" | "interrupted"; readonly messages: readonly SubagentMessageInfo[] }): string | null`
  - `export function parseFinishedSummary(raw: string): string | null`
  - `export function pruneSummaryCache(cache: Readonly<Record<string, CachedSummaryEntry>>, maxEntries?: number): Record<string, CachedSummaryEntry>`

- [ ] **Step 1: Write failing tests in `packages/subagent-preview/test/summary.test.ts`**

Cover:
- `pickFastSummaryModel`: prefers fast model on `preferredProviderID`, prefers concrete IDs over `-latest` aliases, skips disabled/non-active/non-text models, falls back across providers, returns `null` when catalog empty.
- `getSummaryAnchor`: changes when a new assistant message or extra part arrives (invalidating stale cached summaries when a subagent is resumed), falls back to `finishedAt` when message IDs are missing.
- `buildFinishedSummaryPrompt`: returns `null` when no assistant text and no tools exist; includes task title, user prompt excerpt, recent tool trail, and head+tail of final assistant output while bounding total prompt size; explicitly instructs one plain-text sentence with no markdown, quotes, or em dashes.
- `parseFinishedSummary`: strips quotes, markdown syntax, leading `Summary:` / `Result:` / `- ` prefixes, collapses newlines, truncates cleanly at 140 chars, and returns `null` on empty output.
- `pruneSummaryCache`: retains newest `maxEntries` entries by `updatedAt` and drops oldest entries without mutating input.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/subagent-preview/test/summary.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `packages/subagent-preview/gui/summary.ts` and `packages/subagent-preview/src/summary.ts`**

Implement the pure helpers matching the exact signatures above.

- [ ] **Step 4: Run tests to verify Task 2 passes**

Run: `bun test packages/subagent-preview/test/summary.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add packages/subagent-preview/gui/summary.ts packages/subagent-preview/src/summary.ts packages/subagent-preview/test/summary.test.ts
git commit -m "feat(subagent-preview): add fast-model finished summary helpers"
```

---

### Task 3: Readable Card Layout, Host Wiring, Persistent Summary Queue & Settings

**Files:**
- Modify: `packages/subagent-preview/gui/subagent-list.ts`
- Modify: `packages/subagent-preview/gui/init.ts`
- Modify: `packages/subagent-preview/gui/plugin.toml`
- Modify: `packages/subagent-preview/gui/locales/en.json`
- Modify: `packages/subagent-preview/test/subagents.test.ts` (update fixture `activityKind` if needed)

**Interfaces:**
- Consumes: Task 1 exports from `./subagents` and Task 2 exports from `./summary`.
- Produces:
  - Updated `renderSubagentList` with 2-line wrapped titles (`wrap: true, maxLines: 2`), prose vs mono 2-line wrapped activity line (`activityKind === "code"` -> mono, else normal sans), top-aligned icons in `ROW_TRIGGER`, and hover tooltips on activity text.
  - Updated `SubagentPrefs` (`summarizeFinished: boolean`, default `true`), `summaries` global store, settings row + `settings_search` entry + locale strings.
  - Wired `waiting` status (`waiting-permission` -> `"permission"`, `waiting-question` -> `"question"`), cached summary lookup by anchor, model catalog loader (`GET /api/model` with `Models.List()` fallback), and bounded concurrency queue (`MAX_CONCURRENT_SUMMARIES = 2`) calling `POST /api/experimental/generate/text` only for visible finished (`done` / `interrupted`) subagents with synced messages.

- [ ] **Step 1: Update `packages/subagent-preview/gui/subagent-list.ts`**

Update:
- `ROW_TRIGGER`: `align: "start"` so chevron, status icon, and duration align cleanly at the top when title/activity wrap to 2 lines (add `mt: 2` to chevron and status icon).
- `TOP_LINE_ROW`: `align: "start"`.
- `ITEM_TITLE_TEXT`: `size: 12, weight: "medium", color: "text-strong", lineHeight: 16, wrap: true, maxLines: 2, grow: 1, shrink: true`.
- Replace single `ACTIVITY_TEXT` with `ACTIVITY_PROSE_TEXT` (`size: 11, lineHeight: 15, color: "text-weak", wrap: true, maxLines: 2`) and `ACTIVITY_CODE_TEXT` (`size: 11, lineHeight: 15, color: "text-weak", mono: true, wrap: true, maxLines: 2`), selecting based on `item.preview.activityKind === "code"` and passing `{ help: item.preview.currentActivity }`.

- [ ] **Step 2: Update `packages/subagent-preview/gui/plugin.toml` and `packages/subagent-preview/gui/locales/en.json`**

- Add `[[stores]]` entry for `name = "summaries"` (`scope = "global"`).
- Add `[[settings_search]]` entry `subagent-preview-summarize`.
- Add locale strings `settings.summarize.title` ("Summarize finished subagents") and `settings.summarize.description` ("Use a fast model to write a one-line summary for finished subagents").

- [ ] **Step 3: Wire waiting state, summary cache, settings, and fast-model queue in `packages/subagent-preview/gui/init.ts`**

- Add `summarizeFinished: true` to `DEFAULT_PREFS`, `getPrefs`, `updatePrefs`, and Settings page.
- Add `summariesStore = Store.Value<Record<string, CachedSummaryEntry>>("summaries", {})`, hydrated into an in-memory map and persisted (pruned to 100 entries via `pruneSummaryCache`) whenever a summary is saved.
- In `makeDataSource`:
  - Provide `waiting(id)` reading host `session.status` (`waiting-permission` -> `"permission"`, `waiting-question` -> `"question"`).
  - Provide `summary(id)` returning cached summary text only when `prefs.summarizeFinished` is true AND the stored `anchor` matches `getSummaryAnchor(cache.messages.get(id) ?? [], finishedAt)`.
- Add `loadCatalog(serverId, directory)` (matching `prompt-suggest`: `GET /api/model`, cached per server/dir, fallback to `Models.List()`).
- Add `queueSummaryIfNeeded(serverId, directory, item)` with:
  - Deduplication by `${serverId}\n${item.id}\n${anchor}` (`inflightSummaries` + `attemptedSummaries` so failed/empty ones aren't retried in a loop).
  - Concurrency cap `MAX_CONCURRENT_SUMMARIES = 2` with a simple FIFO queue (`pendingSummaries`) drained as tasks complete.
  - Abort/cleanup in `ctx.Disposing`.
  - Called from `ensureVisibleSynced` (only for visible finished `done` / `interrupted` items whose messages are already synced) and right after `fetchMessages` completes if the item is finished and still visible.
  - Silent fallback on any network/model error (never calls `Toast.Error`).

- [ ] **Step 4: Run typecheck and full test suite**

Run: `bun install --frozen-lockfile && bun run check`
Expected: PASS (0 TS errors across both `tsconfig.json` and `gui/tsconfig.json`, all tests pass, build succeeds).

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/subagent-preview/gui/subagent-list.ts packages/subagent-preview/gui/init.ts packages/subagent-preview/gui/plugin.toml packages/subagent-preview/gui/locales/en.json packages/subagent-preview/test/subagents.test.ts
git commit -m "feat(subagent-preview): wrap card text and summarize finished subagents"
```

---

### Task 4: Version Bump, Release Prep, Docs & Full Verification

**Files:**
- Modify: `packages/subagent-preview/package.json`
- Modify: `packages/subagent-preview/gui/plugin.toml`
- Modify: `packages/subagent-preview/README.md`
- Modify: `bun.lock`

- [ ] **Step 1: Verify unused npm version and Git tag**

Run: `npm view opencode-subagent-preview versions --registry=https://registry.npmjs.org --prefer-online && git tag -l "subagent-preview@*"`
Confirm `0.3.0` is unused on both npm and Git tags.

- [ ] **Step 2: Bump version to `0.3.0` in `package.json`, `gui/plugin.toml`, and `bun.lock`, and update `README.md`**

- Update `packages/subagent-preview/package.json` `"version": "0.3.0"`.
- Update `packages/subagent-preview/gui/plugin.toml` `version = "0.3.0"`.
- Update the matching workspace version for `opencode-subagent-preview` in `bun.lock` explicitly.
- Update `packages/subagent-preview/README.md` to mention readable live activity, waiting states, and fast-model finished summaries.

- [ ] **Step 3: Run full repo check**

Run: `bun install --frozen-lockfile && bun run check`
Expected: PASS with exit code 0.

- [ ] **Step 4: Commit version bump**

```bash
git add packages/subagent-preview/package.json packages/subagent-preview/gui/plugin.toml packages/subagent-preview/README.md bun.lock
git commit -m "chore(subagent-preview): release v0.3.0"
```
