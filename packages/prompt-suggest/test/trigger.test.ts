import { describe, expect, test } from "bun:test"
import {
  canShowGhostForSession,
  canTriggerSuggestion,
  selectDescMessages,
  shouldTriggerPendingAutoSuggest,
} from "../src/trigger"

const baseShowState = {
  enabled: true,
  isComposing: false,
  hasSession: true,
  pending: false,
  hasComposer: true,
  quotable: true,
  draft: "",
}

const baseTriggerState = {
  enabled: true,
  autoSuggest: true,
  manual: false,
  hasSession: true,
  pending: false,
  hasComposer: true,
  quotable: true,
  draft: "",
  connected: true,
  status: "idle" as const,
}

describe("canShowGhostForSession", () => {
  test("allows showing ghost when composer is empty and ready", () => {
    expect(canShowGhostForSession(baseShowState)).toBe(true)
  })

  test("hides ghost when disabled, composing, non-empty draft, or composer not quotable", () => {
    expect(canShowGhostForSession({ ...baseShowState, enabled: false })).toBe(false)
    expect(canShowGhostForSession({ ...baseShowState, isComposing: true })).toBe(false)
    expect(canShowGhostForSession({ ...baseShowState, hasSession: false })).toBe(false)
    expect(canShowGhostForSession({ ...baseShowState, pending: true })).toBe(false)
    expect(canShowGhostForSession({ ...baseShowState, hasComposer: false })).toBe(false)
    expect(canShowGhostForSession({ ...baseShowState, quotable: false })).toBe(false)
    expect(canShowGhostForSession({ ...baseShowState, draft: "hello" })).toBe(false)
  })
})

describe("canTriggerSuggestion", () => {
  test("allows manual shortcut trigger in the middle of a running agent turn", () => {
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: true, status: "running" })).toBe(true)
  })

  test("allows manual shortcut trigger mid-turn even when autoSuggest is turned off", () => {
    expect(
      canTriggerSuggestion({ ...baseTriggerState, manual: true, autoSuggest: false, status: "running" }),
    ).toBe(true)
  })

  test("blocks automatic suggestions while the agent turn is running", () => {
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: false, status: "running" })).toBe(false)
  })

  test("allows automatic suggestions when idle and enabled", () => {
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: false, status: "idle" })).toBe(true)
  })

  test("blocks triggers when disconnected, disabled, pending, or composer has text", () => {
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: true, connected: false })).toBe(false)
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: true, enabled: false })).toBe(false)
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: true, pending: true })).toBe(false)
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: true, draft: "typing" })).toBe(false)
    expect(canTriggerSuggestion({ ...baseTriggerState, manual: true, quotable: false })).toBe(false)
  })
})

describe("selectDescMessages", () => {
  test("returns the newest live messages in descending order without mutating the input array", () => {
    const liveAsc = [{ id: "m1" }, { id: "m2" }, { id: "m3" }, { id: "m4" }]
    const snapshot = [...liveAsc]

    expect(selectDescMessages(liveAsc, 3)).toEqual([{ id: "m4" }, { id: "m3" }, { id: "m2" }])
    expect(liveAsc).toEqual(snapshot)
  })

  test("returns null when no live messages are loaded yet so caller falls back to API", () => {
    expect(selectDescMessages([])).toBeNull()
  })
})

describe("shouldTriggerPendingAutoSuggest", () => {
  test("only runs pending post-turn auto-suggest when session is idle", () => {
    expect(shouldTriggerPendingAutoSuggest("idle", true)).toBe(true)
    expect(shouldTriggerPendingAutoSuggest("running", true)).toBe(false)
    expect(shouldTriggerPendingAutoSuggest("idle", false)).toBe(false)
    expect(shouldTriggerPendingAutoSuggest(undefined, true)).toBe(false)
  })
})
