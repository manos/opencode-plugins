# Subagent activity and finished summaries

Collapsed subagent rows currently fail to explain what an agent is doing or accomplished: running cards show generic "Thinking...", bare tool names (`execute`), or stale earlier text between tool calls and ignore waiting-for-approval states; finished cards show the raw last line of markdown output (footers, confidence scores, file paths); and both titles and preview lines are single-line truncated in the narrow panel.

## Approaches

1. **Direct live extraction only:** Instant and zero extra model calls, but complex finished reports still depend on heuristic first-line extraction.
2. **Fast-model summaries for both running and finished:** Plain English everywhere, but lags 1-2s behind live tool calls and spends tokens repeatedly during long runs.
3. **Picked (hybrid):** Instant deterministic live activity while running, clean lead-line fallback for finished runs, fast-model one-sentence summaries once an agent finishes, and readable two-line wrapping on cards.

## Design

- **Running activity (deterministic, live):**
  - Surface blocked states first (`Waiting for approval`, `Waiting for answer`).
  - Format tool calls as readable actions (`Running <cmd>`, `Reading <file>`, `Editing <file>`, `Writing <file>`, `Searching "<pattern>"`, `Finding <pattern>`, `Fetching <url>`, `Searching web for ...`, `Loading skill <id>`, `Running subagent: <desc>`, and extract meaningful targets from `execute` Code Mode scripts and streaming partial inputs instead of showing bare tool names).
  - Extract the latest reasoning heading or meaningful sentence while reasoning instead of generic `Thinking…` (falling back to `Thinking…` when empty).
  - Keep the latest tool action visible between tool calls instead of flashing stale earlier text.
- **Finished summaries (instant fallback + fast-model summary):**
  - Immediate fallback strips markdown syntax and selects the first substantive takeaway line (skipping bare headings, raw file-path bullets, separators, and metadata footers); failed runs keep surfacing the error.
  - Once a visible subagent finishes (`done` or `interrupted`) with messages loaded, generate a concise one-sentence plain-English summary via `POST /api/experimental/generate/text` using an auto-selected fast model (same catalog/selection logic as `prompt-suggest`).
  - Cache finished summaries in memory and persist a bounded LRU map in plugin `Store` keyed by server/session and latest message anchor so reopening or reloading never regenerates existing summaries.
  - Deduplicate in-flight requests, cap concurrency (max 2), summarize only visible finished rows, and fail silently back to the deterministic fallback.
  - Expose a `Summarize finished subagents` toggle in Settings > General > Subagent preview (default on).
- **Card readability:**
  - Allow card titles and preview lines to wrap up to 2 lines (`wrap: true`, `maxLines: 2`) with full tooltips on hover.
  - Render prose previews and summaries in normal sans text; use monospace only when displaying commands or code-like tool targets.
