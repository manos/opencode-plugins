import { describe, expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import {
  buildPillSummary,
  collectSubagents,
  computeElapsedMs,
  extractLeadSummary,
  extractReasoningActivity,
  extractSubagentPreview,
  formatDuration,
  formatToolActivity,
  formatToolSummary,
  isSubagentSort,
  partitionVisibleSubagents,
  resolveInitialExpanded,
  stripInlineMarkdown,
  subagentTimestamp,
  type BackgroundTask,
  type SubagentDataSource,
  type SubagentWaitingState,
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
  waiting?: Record<string, SubagentWaitingState>
  summaries?: Record<string, string>
}): SubagentDataSource {
  const map = new Map((opts.sessions ?? []).map((s) => [s.id, s]))
  return {
    family: () => opts.family ?? [],
    list: () => opts.sessions ?? [],
    get: (id) => map.get(id),
    status: (id) => opts.statuses?.[id] ?? "idle",
    messages: (id) => opts.messages?.[id] ?? [],
    waiting: opts.waiting ? (id) => opts.waiting?.[id] : undefined,
    summary: opts.summaries ? (id) => opts.summaries?.[id] : undefined,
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

  test("handles execute scripts and partial streaming JSON safely without throwing", () => {
    expect(
      formatToolSummary("execute", {
        code: "// query issues\nconst res = await tools.linear.search({ query: 'auth' })\nreturn res",
      }),
    ).toBe("execute: tools.linear.search")
    expect(
      formatToolSummary("execute", {
        code: 'await tools["slack"]["post-message"]({ channel: "eng" })',
      }),
    ).toBe("execute: tools.slack.post-message")
    expect(formatToolSummary("shell", '{"command":"pytest tests/a.py')).toBe(
      "shell: pytest tests/a.py",
    )
    expect(formatToolSummary("read", '{"path":')).toBe("read")
  })
})

describe("formatToolActivity", () => {
  test("formats built-in tool calls as readable activity with prose or code kind", () => {
    expect(formatToolActivity("shell", { command: "bun test" })).toEqual({
      text: "Running bun test",
      kind: "code",
    })
    expect(formatToolActivity("read", { path: "/Users/charlie/code/app/src/gui.tsx" })).toEqual({
      text: "Reading src/gui.tsx",
      kind: "prose",
    })
    expect(formatToolActivity("edit", { path: "/Users/charlie/code/app/src/gui.tsx" })).toEqual({
      text: "Editing src/gui.tsx",
      kind: "prose",
    })
    expect(formatToolActivity("write", { path: "/Users/charlie/code/app/src/new.ts" })).toEqual({
      text: "Writing src/new.ts",
      kind: "prose",
    })
    expect(formatToolActivity("grep", { pattern: "ComposerPill" })).toEqual({
      text: 'Searching "ComposerPill"',
      kind: "prose",
    })
    expect(formatToolActivity("glob", { pattern: "src/**/*.ts" })).toEqual({
      text: "Finding src/**/*.ts",
      kind: "prose",
    })
    expect(formatToolActivity("webfetch", { url: "https://opencode.ai/docs/plugins/" })).toEqual({
      text: "Fetching opencode.ai/docs/plugins/",
      kind: "prose",
    })
    expect(formatToolActivity("websearch", { query: "temporal retry" })).toEqual({
      text: "Searching web: temporal retry",
      kind: "prose",
    })
    expect(formatToolActivity("skill", { id: "systematic-debugging" })).toEqual({
      text: "Loading skill systematic-debugging",
      kind: "prose",
    })
    expect(formatToolActivity("subagent", { description: "Audit auth" })).toEqual({
      text: "Subagent: Audit auth",
      kind: "prose",
    })
  })

  test("extracts Code Mode targets from execute scripts past comments", () => {
    expect(
      formatToolActivity("execute", {
        code: "const items = await tools.linear.search({ query: 'bug' })\nreturn items",
      }),
    ).toEqual({
      text: "Running tools.linear.search",
      kind: "code",
    })
    expect(
      formatToolActivity("execute", {
        code: '/* block comment\n   about tools.fake.ignored */\n// line comment\nfetch("https://example.com/status")',
      }),
    ).toEqual({
      text: 'Running fetch("https://example.com/status")',
      kind: "code",
    })
    expect(
      formatToolActivity("execute", {
        code: 'await tools["linear"]["search-issues"]({ limit: 5 })',
      }),
    ).toEqual({
      text: "Running tools.linear.search-issues",
      kind: "code",
    })
    expect(
      formatToolActivity("execute", {
        code: "const api = tools.linear; await tools.slack.search({})",
      }),
    ).toEqual({
      text: "Running tools.slack.search",
      kind: "code",
    })
    expect(
      formatToolActivity("execute", {
        code: 'const note = "tools.fake.call()"; await tools.slack.post({})',
      }),
    ).toEqual({
      text: "Running tools.slack.post",
      kind: "code",
    })
    expect(
      formatToolActivity("execute", {
        code: 'await tools.generate_image({ prompt: "logo" })',
      }),
    ).toEqual({
      text: "Running tools.generate_image",
      kind: "code",
    })
  })

  test("extracts known targets from partial streaming JSON strings without throwing", () => {
    expect(formatToolActivity("shell", '{"command":"pytest tests/a.py')).toEqual({
      text: "Running pytest tests/a.py",
      kind: "code",
    })
    expect(formatToolActivity("read", '{"path":')).toEqual({
      text: "Reading file",
      kind: "prose",
    })
    expect(
      formatToolActivity(
        "execute",
        '{"code":"// search\\nconst x = await tools.linear.search({ query: \\"hi',
      ),
    ).toEqual({
      text: "Running tools.linear.search",
      kind: "code",
    })
    expect(
      formatToolActivity("execute", '{"code":"await tools.linear.search'),
    ).toEqual({
      text: "Running tools.linear.search",
      kind: "code",
    })
  })
})

describe("extractReasoningActivity", () => {
  test("prefers the latest bold heading in reasoning text", () => {
    const text = [
      "**Inspecting middleware**",
      "Checking how session cookies are parsed.",
      "",
      "**Verifying token refresh path**",
      "Looking at retries in src/auth.ts.",
    ].join("\n")
    expect(extractReasoningActivity(text)).toBe("Verifying token refresh path")
  })

  test("falls back to the last non-empty stripped line when there is no bold heading", () => {
    expect(extractReasoningActivity("Checking callers...\nInspecting `src/auth.ts` now.")).toBe(
      "Inspecting src/auth.ts now.",
    )
    expect(extractReasoningActivity("I found **no** issues in the first pass.")).toBe(
      "I found no issues in the first pass.",
    )
  })

  test("returns undefined on blank text", () => {
    expect(extractReasoningActivity("")).toBeUndefined()
    expect(extractReasoningActivity("   \n\t  ")).toBeUndefined()
  })
})

describe("extractLeadSummary", () => {
  test("strips markdown and skips headings, separators, fences, raw paths, and metadata", () => {
    const raw = [
      "# Summary",
      "---",
      "```ts",
      "const ignored = true",
      "```",
      "- `/Users/charlie/work/foo.ts`",
      "- Fixed **race condition** in [`auth.ts`](https://example.com/auth) by guarding reconnects.",
      "",
      "**Validation:** bun test passed",
      "Confidence: 9/10",
    ].join("\n")

    expect(extractLeadSummary(raw)).toBe(
      "Fixed race condition in auth.ts by guarding reconnects.",
    )
  })

  test("skips trailing metadata when earlier takeaway exists and falls back cleanly on short lines", () => {
    const withMetadataOnlyAfter = [
      "## Findings",
      "All 4 retry policies now cap backoff at 30 seconds.",
      "**Validation:** 12 tests passed",
      "Confidence: 9/10",
    ].join("\n")
    expect(extractLeadSummary(withMetadataOnlyAfter)).toBe(
      "All 4 retry policies now cap backoff at 30 seconds.",
    )

    expect(extractLeadSummary("Done.")).toBe("Done.")
    expect(extractLeadSummary("# Summary\nDone.\nConfidence: 9/10")).toBe("Done.")
    expect(extractLeadSummary("   \n---\n   ")).toBeUndefined()
  })

  test("returns undefined when response contains only excluded headings, metadata, or raw paths", () => {
    expect(extractLeadSummary("# Summary\nConfidence: 9/10")).toBeUndefined()
    expect(extractLeadSummary("- `/Users/charlie/work/foo.ts`")).toBeUndefined()
    expect(
      extractLeadSummary("## Files\n- `/Users/charlie/work/foo.ts`\n**Validation:** passed"),
    ).toBeUndefined()
  })

  test("preserves glob patterns while stripping valid emphasis and bounding pathological lines", () => {
    expect(extractLeadSummary("Updated src/*.ts and test/*.ts files")).toBe(
      "Updated src/*.ts and test/*.ts files",
    )
    expect(extractLeadSummary("Updated src/**/*.ts and test/**/*.ts files")).toBe(
      "Updated src/**/*.ts and test/**/*.ts files",
    )
    expect(stripInlineMarkdown("Fixed *critical* issue in src/*.ts")).toBe(
      "Fixed critical issue in src/*.ts",
    )
    expect(stripInlineMarkdown("This is *important*. Checked *.ts and *.js")).toBe(
      "This is important. Checked *.ts and *.js",
    )
    expect(stripInlineMarkdown("[".repeat(10_000)).length).toBe(2_000)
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
    expect(preview.currentActivity).toBe("Running bun test")
    expect(preview.activityKind).toBe("code")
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

  test("extracts latest text tail and uses lead summary for finished currentActivity", () => {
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
    expect(preview.currentActivity).toBe("Line 1: findings detail")
    expect(preview.activityKind).toBe("prose")
  })

  test("surfaces reasoning heading while running and falls back to Thinking when blank", () => {
    const withHeading: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000 },
        content: [{ type: "reasoning", text: "**Checking callers**\nReading imports..." }],
      },
    ]

    const headingPreview = extractSubagentPreview(withHeading, "running")
    expect(headingPreview.currentActivity).toBe("Checking callers")
    expect(headingPreview.activityKind).toBe("prose")

    const blankReasoning: SessionMessageInfo[] = [
      {
        id: "msg_2",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000 },
        content: [{ type: "reasoning", text: "   " }],
      },
    ]

    const blankPreview = extractSubagentPreview(blankReasoning, "running")
    expect(blankPreview.currentActivity).toBe("Thinking…")
    expect(blankPreview.activityKind).toBe("prose")
  })

  test("prioritizes waiting states over active tools", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "general",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000 },
        content: [
          {
            type: "tool",
            id: "t1",
            name: "shell",
            state: { status: "running", input: { command: "rm -rf /tmp/x" }, metadata: {} },
            time: { created: 1_100, ran: 1_150 },
          },
        ],
      },
    ]

    const permPreview = extractSubagentPreview(messages, "running", { waiting: "permission" })
    expect(permPreview.currentActivity).toBe("Waiting for approval")
    expect(permPreview.activityKind).toBe("prose")

    const questionPreview = extractSubagentPreview(messages, "running", { waiting: "question" })
    expect(questionPreview.currentActivity).toBe("Waiting for answer")
    expect(questionPreview.activityKind).toBe("prose")
  })

  test("extracts target from streaming tool calls with partial JSON input", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "general",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000 },
        content: [
          {
            type: "tool",
            id: "t1",
            name: "shell",
            state: { status: "streaming", input: '{"command":"pytest tests/a.py' } as never,
            time: { created: 1_100 },
          } as never,
        ],
      },
    ]

    const preview = extractSubagentPreview(messages, "running")
    expect(preview.currentActivity).toBe("Running pytest tests/a.py")
    expect(preview.activityKind).toBe("code")
    expect(preview.recentTools[0]?.summary).toBe("shell: pytest tests/a.py")
  })

  test("keeps latest tool activity visible between tool calls instead of flashing stale earlier text", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000 },
        content: [
          { type: "text", text: "Let me inspect the source files first." },
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: { status: "completed", input: { path: "/repo/src/a.ts" }, content: [{ type: "text", text: "ok" }] },
            time: { created: 1_100, completed: 1_200 },
          },
        ],
      },
    ]

    const preview = extractSubagentPreview(messages, "running")
    expect(preview.currentActivity).toBe("Last: Reading src/a.ts")
    expect(preview.activityKind).toBe("prose")
  })

  test("uses options.summary for finished done and interrupted subagents", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "general",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [{ type: "text", text: "# Summary\nRaw markdown text\nConfidence: 9/10" }],
      },
    ]

    const donePreview = extractSubagentPreview(messages, "done", {
      summary: "Fixed the reconnect race and verified all 14 tests pass.",
    })
    expect(donePreview.currentActivity).toBe("Fixed the reconnect race and verified all 14 tests pass.")
    expect(donePreview.activityKind).toBe("prose")

    const interruptedPreview = extractSubagentPreview(messages, "interrupted", {
      summary: "Stopped after auditing 3 of 5 modules.",
    })
    expect(interruptedPreview.currentActivity).toBe("Stopped after auditing 3 of 5 modules.")
    expect(interruptedPreview.activityKind).toBe("prose")
  })

  test("uses extractLeadSummary for finished subagents without a cached summary", () => {
    const messages: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [
          {
            type: "text",
            text: "# Summary\n- `/Users/charlie/work/foo.ts`\nFound two unused handlers in the router.\n**Validation:** checked references\nConfidence: 8/10",
          },
        ],
      },
    ]

    const preview = extractSubagentPreview(messages, "done")
    expect(preview.currentActivity).toBe("Found two unused handlers in the router.")
    expect(preview.activityKind).toBe("prose")
  })

  test("falls through to tool or state defaults when text contains only excluded headings, paths, or metadata", () => {
    const excludedOnly: SessionMessageInfo[] = [
      {
        id: "msg_1",
        type: "assistant",
        agent: "explore",
        model: { providerID: "openai", modelID: "gpt-6" } as never,
        time: { created: 1_000, completed: 2_000 },
        content: [{ type: "text", text: "# Summary\n- `/Users/charlie/work/foo.ts`\nConfidence: 9/10" }],
      },
    ]

    expect(extractSubagentPreview(excludedOnly, "done").currentActivity).toBe("Completed")
    expect(extractSubagentPreview(excludedOnly, "interrupted").currentActivity).toBe("Stopped")
    expect(extractSubagentPreview(excludedOnly, "running").currentActivity).toBe("Starting…")

    const withPriorTool: SessionMessageInfo[] = [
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
            name: "read",
            state: { status: "completed", input: { path: "/repo/src/a.ts" }, content: [{ type: "text", text: "ok" }] },
            time: { created: 1_100, completed: 1_200 },
          },
          { type: "text", text: "# Summary\nConfidence: 9/10" },
        ],
      },
    ]

    expect(extractSubagentPreview(withPriorTool, "done").currentActivity).toBe("Last: Reading src/a.ts")
  })

  test("surfaces assistant error message on failed runs even without a summary", () => {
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
    expect(preview.activityKind).toBe("prose")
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
      activityKind: "prose" as const,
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
      activityKind: "prose" as const,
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

  test("threads source.waiting and source.summary into subagent previews", () => {
    const waitingChild = makeSession({
      id: "ses_wait",
      parentID: "ses_root",
      title: "Waiting task",
      time: { created: 1_000, busy: 2_000, updated: 2_500 },
    })
    const doneChild = makeSession({
      id: "ses_done",
      parentID: "ses_root",
      title: "Done task",
      outcome: "succeeded",
      time: { created: 1_000, idle: 3_000, updated: 3_000 },
    })

    const source = makeSource({
      sessions: [waitingChild, doneChild],
      family: ["ses_root", "ses_wait", "ses_done"],
      statuses: { ses_wait: "running" },
      waiting: { ses_wait: "permission" },
      summaries: { ses_done: "Audited auth routes and confirmed CSRF guards are active." },
    })

    const result = collectSubagents({
      rootSessionId: "ses_root",
      background: [],
      source,
      includeCompleted: true,
      now: 5_000,
    })

    expect(result.find((item) => item.id === "ses_wait")?.preview).toMatchObject({
      currentActivity: "Waiting for approval",
      activityKind: "prose",
    })
    expect(result.find((item) => item.id === "ses_done")?.preview).toMatchObject({
      currentActivity: "Audited auth routes and confirmed CSRF guards are active.",
      activityKind: "prose",
    })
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
      activityKind: "prose" as const,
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
