import { describe, expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import {
  buildPillSummary,
  collectSubagents,
  computeElapsedMs,
  extractSubagentPreview,
  formatDuration,
  formatToolSummary,
  isSubagentSort,
  partitionVisibleSubagents,
  resolveInitialExpanded,
  subagentTimestamp,
  type BackgroundTask,
  type SubagentDataSource,
} from "../src/subagents"
import { getSubagentListLayout } from "../gui/layout"

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    projectID: "proj_1",
    cost: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    time: {
      created: 1_000,
      updated: 2_000,
    },
    location: {
      directory: "/tmp/repo",
      kind: "local",
    } as SessionInfo["location"],
    ...overrides,
  }
}

function makeSource(opts: {
  sessions?: SessionInfo[]
  family?: string[]
  statuses?: Record<string, "idle" | "running">
  messages?: Record<string, SessionMessageInfo[]>
}): SubagentDataSource {
  const map = new Map((opts.sessions ?? []).map((s) => [s.id, s]))
  return {
    family: () => opts.family ?? [],
    list: () => opts.sessions ?? [],
    get: (id) => map.get(id),
    status: (id) => opts.statuses?.[id] ?? "idle",
    messages: (id) => opts.messages?.[id] ?? [],
  }
}

describe("formatDuration", () => {
  test("formats sub-second, seconds, minutes, and hours", () => {
    expect(formatDuration(-500)).toBe("0s")
    expect(formatDuration(400)).toBe("0s")
    expect(formatDuration(12_400)).toBe("12s")
    expect(formatDuration(125_000)).toBe("2m 5s")
    expect(formatDuration(3_780_000)).toBe("1h 3m")
  })
})

describe("formatToolSummary", () => {
  test("extracts meaningful target from common tool inputs", () => {
    expect(formatToolSummary("read", { path: "/Users/charlie/code/app/src/gui.tsx" })).toBe(
      "read src/gui.tsx",
    )
    expect(formatToolSummary("grep", { pattern: "ComposerPill" })).toBe('grep "ComposerPill"')
    expect(formatToolSummary("shell", { command: "bun test --watch\nsecond line" })).toBe(
      "shell: bun test --watch",
    )
    expect(formatToolSummary("webfetch", { url: "https://opencode.ai/docs/plugins/" })).toBe(
      "webfetch opencode.ai/docs/plugins/",
    )
    expect(formatToolSummary("custom_tool", {})).toBe("custom_tool")
  })
})

describe("extractSubagentPreview", () => {
  test("captures running tool, recent tool trail, and tool count", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [
          {
            type: "tool",
            id: "t1",
            name: "glob",
            state: { status: "completed", input: { pattern: "src/**/*.ts" }, content: [{ type: "text", text: "ok" }] },
            time: { created: 1_100, completed: 1_200 },
          },
          {
            type: "tool",
            id: "t2",
            name: "read",
            state: { status: "completed", input: { path: "/repo/src/a.ts" }, content: [{ type: "text", text: "ok" }] },
            time: { created: 1_300, completed: 1_400 },
          },
          {
            type: "tool",
            id: "t3",
            name: "read",
            state: { status: "completed", input: { path: "/repo/src/b.ts" }, content: [{ type: "text", text: "ok" }] },
            time: { created: 1_500, completed: 1_600 },
          },
          {
            type: "tool",
            id: "t4",
            name: "grep",
            state: { status: "completed", input: { pattern: "Plugin" }, content: [{ type: "text", text: "ok" }] },
            time: { created: 1_700, completed: 1_800 },
          },
          {
            type: "tool",
            id: "t5",
            name: "shell",
            state: { status: "running", input: { command: "bun test" }, metadata: {} },
            time: { created: 1_900, ran: 1_950 },
          },
        ],
      },
    ]

    const preview = extractSubagentPreview(messages, "running")
    expect(preview.currentActivity).toBe("shell: bun test")
    expect(preview.toolCount).toBe(5)
    expect(preview.recentTools).toHaveLength(4)
    expect(preview.recentTools[0].id).toBe("t2")
    expect(preview.recentTools[3]).toEqual({
      id: "t5",
      name: "shell",
      summary: "shell: bun test",
      status: "running",
    })
  })

  test("extracts latest text tail and truncates long output cleanly", () => {
    const longLines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: findings detail`).join("\n")
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "general",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [{ type: "text", text: longLines }],
      },
    ]

    const preview = extractSubagentPreview(messages, "done")
    expect(preview.latestText).toBeDefined()
    expect(preview.latestText!.startsWith("…")).toBe(true)
    expect(preview.latestText).toContain("Line 12: findings detail")
    expect(preview.currentActivity).toBe("Line 12: findings detail")
  })

  test("reports Thinking when running with reasoning and no active tool", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000 },
        content: [{ type: "reasoning", text: "Checking callers..." }],
      },
    ]

    const preview = extractSubagentPreview(messages, "running")
    expect(preview.currentActivity).toBe("Thinking…")
  })

  test("surfaces assistant error message", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "general",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [],
        error: { type: "api_error", message: "Rate limit exceeded" },
      },
    ]

    const preview = extractSubagentPreview(messages, "failed")
    expect(preview.error).toBe("Rate limit exceeded")
    expect(preview.currentActivity).toBe("Rate limit exceeded")
  })

  test("does not report a stale earlier tool error once the subagent finishes cleanly", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "general",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: {
              status: "error",
              input: { path: "missing.ts" },
              error: { type: "enoent", message: "File not found" },
            },
            time: { created: 1_100, completed: 1_200 },
          },
          {
            type: "text",
            text: "Found the right file and verified everything passes.",
          },
        ],
      },
    ]

    const preview = extractSubagentPreview(messages, "done")
    expect(preview.error).toBeUndefined()
    expect(preview.currentActivity).toBe("Found the right file and verified everything passes.")
  })
})

describe("resolveInitialExpanded", () => {
  const item = (id: string, state: "running" | "done" | "failed" | "interrupted") => ({
    id,
    title: id,
    state,
    depth: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    startedAt: 1_000,
    finishedAt: state === "running" ? undefined : 2_000,
    preview: {
      currentActivity: "",
      recentTools: [],
      toolCount: 0,
    },
  })

  test("expands up to two running subagents by default, or first item if none running", () => {
    const runningSet = resolveInitialExpanded([
      item("r1", "running"),
      item("r2", "running"),
      item("r3", "running"),
      item("d1", "done"),
    ])
    expect([...runningSet]).toEqual(["r1", "r2"])

    const doneSet = resolveInitialExpanded([item("d1", "done"), item("d2", "done")])
    expect([...doneSet]).toEqual(["d1"])

    expect([...resolveInitialExpanded([])]).toEqual([])
  })
})

describe("partitionVisibleSubagents", () => {
  const item = (id: string, state: "running" | "done" | "failed" | "interrupted") => ({
    id,
    title: id,
    state,
    depth: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    startedAt: 1_000,
    finishedAt: state === "running" ? undefined : 2_000,
    preview: {
      currentActivity: "",
      recentTools: [],
      toolCount: 0,
    },
  })

  test("always keeps all running items and caps finished items until expanded", () => {
    const all = [
      item("r1", "running"),
      item("r2", "running"),
      item("r3", "running"),
      item("d1", "done"),
      item("d2", "done"),
      item("d3", "done"),
      item("d4", "failed"),
    ]

    const capped = partitionVisibleSubagents(all, { maxFinished: 2, showAll: false })
    expect(capped.visible.map((i) => i.id)).toEqual(["r1", "r2", "r3", "d1", "d2"])
    expect(capped.hiddenCount).toBe(2)

    const full = partitionVisibleSubagents(all, { maxFinished: 2, showAll: true })
    expect(full.visible.map((i) => i.id)).toEqual(["r1", "r2", "r3", "d1", "d2", "d3", "d4"])
    expect(full.hiddenCount).toBe(0)
  })
})

describe("collectSubagents", () => {
  const history = {
    rootSessionId: "root",
    background: [],
    includeCompleted: true,
    now: 10_000,
    source: makeSource({
      sessions: [
        makeSession({
          id: "failed",
          parentID: "root",
          outcome: "failed",
          time: { created: 1_000, idle: 3_000, updated: 9_000 },
        }),
        makeSession({ id: "recent", parentID: "root", time: { created: 7_000, updated: 8_000 } }),
        makeSession({ id: "first", parentID: "root", time: { created: 1_000, updated: 1_500 } }),
        makeSession({
          id: "stopped",
          parentID: "root",
          outcome: "interrupted",
          time: { created: 1_000, idle: 6_000, updated: 6_000 },
        }),
        makeSession({ id: "active", parentID: "root", time: { created: 500, busy: 9_500, updated: 9_500 } }),
      ],
      statuses: { active: "running" },
    }),
  }

  test("an old failure updated later cannot displace the newest finish from limited history", () => {
    const { visible } = partitionVisibleSubagents(collectSubagents(history), { maxFinished: 1, showAll: false })
    expect(visible.map((row) => row.id)).toEqual(["active", "recent"])
  })

  test("changing sort before session data arrives cannot manufacture a new start time", () => {
    const background: BackgroundTask[] = [{ type: "subagent", id: "pending", label: "Starting" }]
    const pending = { ...history, source: makeSource({}), background }
    expect(subagentTimestamp(collectSubagents(pending)[0])).toBeUndefined()
    expect(subagentTimestamp(collectSubagents({ ...pending, now: 15_000, sort: "duration" })[0])).toBeUndefined()
    const session = makeSession({ id: "pending", time: { created: 8_000, busy: 9_000, updated: 12_000 } })
    const [loaded] = collectSubagents({ ...pending, source: makeSource({ sessions: [session] }) })
    expect(subagentTimestamp(loaded)).toBe(9_000)
    expect(computeElapsedMs(loaded, 15_000)).toBe(6_000)
  })

  test("keeps active runs first while sorting by finish, status or elapsed duration", () => {
    const orders = {
      newest: ["active", "recent", "stopped", "failed", "first"],
      oldest: ["active", "first", "failed", "stopped", "recent"],
      status: ["active", "failed", "stopped", "recent", "first"],
      duration: ["active", "stopped", "failed", "recent", "first"],
    }
    for (const sort of ["newest", "oldest", "status", "duration"] as const) {
      expect(collectSubagents({ ...history, sort }).map((row) => row.id)).toEqual(orders[sort])
    }
  })

  test("sorts active runs by busy time and breaks ties consistently", () => {
    const source = makeSource({
      sessions: [
        makeSession({ id: "b", parentID: "root", time: { created: 100, busy: 500, updated: 800 } }),
        makeSession({ id: "a", parentID: "root", time: { created: 100, busy: 500, updated: 800 } }),
        makeSession({ id: "c", parentID: "root", time: { created: 50, busy: 600, updated: 700 } }),
      ],
      statuses: { a: "running", b: "running", c: "running" },
    })
    expect(collectSubagents({ ...history, source }).map((row) => row.id)).toEqual(["c", "a", "b"])
    expect(collectSubagents({ ...history, source, sort: "duration" }).map((row) => row.id)).toEqual(["a", "b", "c"])
  })

  test("discovers direct, nested, and background subagents while skipping root, archived, and shells", () => {
    const root = makeSession({ id: "ses_root", title: "Root" })
    const childDone = makeSession({
      id: "ses_c1",
      parentID: "ses_root",
      title: "Audit auth",
      agent: "explore",
      outcome: "succeeded",
      time: { created: 1_000, updated: 4_000, idle: 4_000 },
    })
    const childRunning = makeSession({
      id: "ses_c2",
      parentID: "ses_root",
      title: "Run tests",
      agent: "general",
      time: { created: 2_000, updated: 5_000, busy: 2_500 },
    })
    const grandChild = makeSession({
      id: "ses_gc1",
      parentID: "ses_c2",
      title: "Check fixture",
      agent: "explore",
      outcome: "failed",
      time: { created: 3_000, updated: 3_500, idle: 3_500 },
    })
    const archived = makeSession({
      id: "ses_arch",
      parentID: "ses_root",
      title: "Old run",
      time: { created: 500, updated: 600, archived: 700 },
    })

    const background: BackgroundTask[] = [
      { id: "sh_1", type: "shell", label: "bun test" },
      { id: "ses_c2", type: "subagent", label: "Run tests", agent: "general" },
      { id: "ses_bg_only", type: "subagent", label: "Just spawned", agent: "explore" },
    ]

    const source = makeSource({
      sessions: [root, childDone, childRunning, grandChild, archived],
      family: ["ses_root", "ses_c1", "ses_c2", "ses_gc1", "ses_arch"],
      statuses: { ses_c2: "running" },
    })

    const result = collectSubagents({
      rootSessionId: "ses_root",
      background,
      source,
      includeCompleted: true,
      now: 12_500,
    })

    expect(result.map((item) => item.id)).toEqual(["ses_bg_only", "ses_c2", "ses_c1", "ses_gc1"])
    expect(result.find((item) => item.id === "ses_c2")?.state).toBe("running")
    expect(computeElapsedMs(result.find((item) => item.id === "ses_c2")!, 12_500)).toBe(10_000)
    expect(result.find((item) => item.id === "ses_gc1")?.depth).toBe(1)
    expect(result.find((item) => item.id === "ses_gc1")?.state).toBe("failed")
    expect(result.find((item) => item.id === "ses_c1")?.state).toBe("done")
    expect(result.find((item) => item.id === "ses_bg_only")?.state).toBe("running")
  })

  test("excludes parent and sibling sessions returned by family() when inspecting a child session", () => {
    const root = makeSession({ id: "ses_root", title: "Root" })
    const sibling = makeSession({ id: "ses_sib", parentID: "ses_root", title: "Sibling" })
    const child = makeSession({ id: "ses_child", parentID: "ses_root", title: "Current child" })
    const grandChild = makeSession({ id: "ses_gc", parentID: "ses_child", title: "Nested child" })

    const source = makeSource({
      sessions: [root, sibling, child, grandChild],
      family: ["ses_root", "ses_sib", "ses_child", "ses_gc"],
      statuses: { ses_gc: "running" },
    })

    const result = collectSubagents({
      rootSessionId: "ses_child",
      background: [],
      source,
      includeCompleted: true,
    })

    expect(result.map((item) => item.id)).toEqual(["ses_gc"])
    expect(result[0].depth).toBe(0)
  })

  test("omits completed subagents when includeCompleted is false", () => {
    const childDone = makeSession({
      id: "ses_c1",
      parentID: "ses_root",
      title: "Finished",
      outcome: "succeeded",
    })
    const childRunning = makeSession({
      id: "ses_c2",
      parentID: "ses_root",
      title: "Active",
    })

    const source = makeSource({
      sessions: [childDone, childRunning],
      family: ["ses_root", "ses_c1", "ses_c2"],
      statuses: { ses_c2: "running" },
    })

    const result = collectSubagents({
      rootSessionId: "ses_root",
      background: [],
      source,
      includeCompleted: false,
      now: 10_000,
    })

    expect(result.map((item) => item.id)).toEqual(["ses_c2"])
  })
})

describe("buildPillSummary", () => {
  const item = (id: string, state: "running" | "done" | "failed" | "interrupted") => ({
    id,
    title: id,
    state,
    depth: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    startedAt: 1_000,
    finishedAt: state === "running" ? undefined : 2_000,
    preview: {
      currentActivity: "",
      recentTools: [],
      toolCount: 0,
    },
  })

  test("hides pill when disabled or count is below threshold", () => {
    expect(
      buildPillSummary([item("a", "running"), item("b", "running")], {
        enabled: false,
        showWhenSingle: false,
      }),
    ).toBeUndefined()

    expect(
      buildPillSummary([item("a", "running")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toBeUndefined()

    expect(
      buildPillSummary([item("a", "running")], {
        enabled: true,
        showWhenSingle: true,
      })?.label,
    ).toBe("1 subagent")
  })

  test("formats mixed, all-running, all-done, and failed summaries", () => {
    expect(
      buildPillSummary([item("a", "running"), item("b", "running"), item("c", "running")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toMatchObject({ label: "3 subagents", runningCount: 3, totalCount: 3, tone: undefined })

    expect(
      buildPillSummary([item("a", "running"), item("b", "done"), item("c", "done")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toMatchObject({ label: "1/3 subagents", runningCount: 1, totalCount: 3, tone: undefined })

    expect(
      buildPillSummary([item("a", "done"), item("b", "done")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toMatchObject({ label: "2 subagents done", runningCount: 0, totalCount: 2, tone: "success" })

    expect(
      buildPillSummary([item("a", "done"), item("b", "failed")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toMatchObject({ label: "2 subagents · 1 failed", runningCount: 0, totalCount: 2, tone: "danger" })

    expect(
      buildPillSummary([item("a", "done"), item("b", "interrupted")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toMatchObject({
      label: "2 subagents · 1 stopped",
      runningCount: 0,
      interruptedCount: 1,
      doneCount: 1,
      totalCount: 2,
      tone: "warning",
    })

    expect(
      buildPillSummary([item("a", "interrupted"), item("b", "interrupted")], {
        enabled: true,
        showWhenSingle: false,
      }),
    ).toMatchObject({
      label: "2 subagents stopped",
      runningCount: 0,
      interruptedCount: 2,
      doneCount: 0,
      totalCount: 2,
      tone: "warning",
    })
  })
})

describe("isSubagentSort", () => {
  test("validates supported sort keys", () => {
    expect(isSubagentSort("newest")).toBe(true)
    expect(isSubagentSort("oldest")).toBe(true)
    expect(isSubagentSort("status")).toBe(true)
    expect(isSubagentSort("duration")).toBe(true)
    expect(isSubagentSort("alpha")).toBe(false)
    expect(isSubagentSort(undefined)).toBe(false)
  })
})

describe("model metadata extraction", () => {
  test("extracts model from session info or falls back to latest assistant message", () => {
    const withSessionModel = makeSession({
      id: "ses_m1",
      parentID: "root",
      model: { id: "claude-sonnet-4", providerID: "anthropic" },
    })
    const withMessageModel = makeSession({
      id: "ses_m2",
      parentID: "root",
    })
    const source = makeSource({
      sessions: [withSessionModel, withMessageModel],
      messages: {
        ses_m2: [
          {
            id: "msg_1",
            type: "assistant",
            agent: "explore",
            model: { providerID: "google", id: "gemini-4-neon" } as never,
            time: { created: 1_000, completed: 2_000 },
            content: [{ type: "text", text: "Done" }],
          },
        ],
      },
    })

    const result = collectSubagents({
      rootSessionId: "root",
      background: [],
      source,
      includeCompleted: true,
      now: 5_000,
    })

    expect(result.find((i) => i.id === "ses_m1")).toMatchObject({
      model: "claude-sonnet-4",
      providerId: "anthropic",
    })
    expect(result.find((i) => i.id === "ses_m2")).toMatchObject({
      model: "gemini-4-neon",
      providerId: "google",
    })
  })
})

describe("getSubagentListLayout", () => {
  test("popover mode avoids flex-grow/minH collapse inside auto-height popover root", () => {
    const popover = getSubagentListLayout("popover")
    expect(popover.root.h).toBeUndefined()
    expect(popover.list.grow).toBeUndefined()
    expect(popover.list.minH).toBeUndefined()
    expect(popover.list.scrollY).toBe(true)
    expect(popover.list.maxH).toBeGreaterThan(0)
  })

  test("panel mode fills the side panel height and scrolls the list column", () => {
    const panel = getSubagentListLayout("panel")
    expect(panel.root.h).toBe("full")
    expect(panel.list.grow).toBe(1)
    expect(panel.list.minH).toBe(0)
    expect(panel.list.scrollY).toBe(true)
  })
})
