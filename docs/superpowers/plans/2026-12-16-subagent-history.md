# Subagent History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show dated, sortable subagents and full titles on hover.

**Architecture:** Order runs in the existing collector before limiting history. Bind one persisted sort choice to the shared Solid list and its background sync.

**Tech Stack:** TypeScript, Solid, OpenCode GUI, Bun.

**Spec:** [Subagent history](../specs/2026-12-16-subagent-history-design.md)

## Global Constraints

Running first in every mode. Default Newest. Six finished rows until expanded. Both views share the choice.

## Review Focus

- An old failure edited today still sorts by finish.
- Missing idle time falls back to updated time.
- Running times use busy time, including for duration.
- Ties stay deterministic.
- Narrow popovers retain full hover text and usable sorting.

---

### Task 1: Order and display dated runs

**Files:** `packages/subagent-preview/{src/{subagents.ts,definition.ts,gui.tsx,subagent-list.tsx,styles.css},test/subagents.test.ts,README.md,dist/gui-experimental.cjs}`

**Interfaces:** `collectSubagents` accepts optional `sort` (`newest | oldest | status | duration`). `subagentTimestamp(item: SubagentItem): number` supplies the displayed and sorted time.

- [ ] Add collector tests for timestamp precedence, ties and active-first orders. Check `expect(visible.map(row => row.id)).toEqual(["active", "recent"])` with one finished slot.
- [ ] Run `bun test packages/subagent-preview` and expect status-first ordering to fail.
- [ ] Implement ordering and reuse the time for local display. Connect the persisted selector, title hover, wrapping header and neutral history labels in both views. Update README.
- [ ] Run `bun run check` and expect all workspace checks to pass. Exercise the compiled panel and popover with a long title, switching the order and reopening.
- [ ] Commit the verified source, tests, docs and rebuilt plugin together.
