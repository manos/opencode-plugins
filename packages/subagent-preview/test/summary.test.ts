import { describe, expect, test } from "bun:test"
import type { SubagentMessageInfo } from "../src/subagents"
import {
  buildFinishedSummaryPrompt,
  createSummaryQueue,
  getSummaryAnchor,
  parseFinishedSummary,
  pickFastSummaryModel,
  pruneSummaryCache,
  resolveActivePreviewRoot,
  type CachedSummaryEntry,
  type SummaryCatalogModel,
  type SummaryModelRef,
  type SummaryQueueJob,
} from "../src/summary"

describe("pickFastSummaryModel", () => {
  const catalog: SummaryCatalogModel[] = [
    { providerID: "openai", id: "gpt-6.1-sol", name: "GPT-6.1 Sol", enabled: true, status: "active" },
    { providerID: "google", id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", enabled: true, status: "active" },
    { providerID: "google", id: "gemini-4-argon", name: "Gemini 4 Argon", enabled: true, status: "active" },
    { providerID: "anthropic", id: "claude-haiku-5-5", name: "Claude Haiku 5.5", enabled: true, status: "active" },
    { providerID: "azure", id: "gpt-6-luna", name: "GPT-6 Luna", enabled: true, status: "active" },
  ]

  test("prefers a fast model on preferredProviderID", () => {
    expect(pickFastSummaryModel(catalog, "anthropic")).toEqual({
      providerID: "anthropic",
      id: "claude-haiku-5-5",
    })
    expect(pickFastSummaryModel(catalog, "google")).toEqual({
      providerID: "google",
      id: "gemini-4-hydrogen",
    })
    expect(pickFastSummaryModel(catalog, "azure")).toEqual({
      providerID: "azure",
      id: "gpt-6-luna",
    })
  })

  test("prefers concrete model IDs over -latest aliases", () => {
    const withAliases: SummaryCatalogModel[] = [
      { providerID: "anthropic", id: "claude-haiku-latest", name: "Claude Haiku Latest", enabled: true, status: "active" },
      { providerID: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", enabled: true, status: "active" },
      { providerID: "google", id: "gemini-flash-latest", name: "Gemini Flash Latest", enabled: true, status: "active" },
      { providerID: "google", id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", enabled: true, status: "active" },
    ]

    expect(pickFastSummaryModel(withAliases, "anthropic")).toEqual({
      providerID: "anthropic",
      id: "claude-haiku-4-5",
    })
    expect(pickFastSummaryModel(withAliases, "google")).toEqual({
      providerID: "google",
      id: "gemini-2.5-flash",
    })
  })

  test("prefers concrete fast models over -latest aliases even across different fast-model patterns", () => {
    const crossPattern: SummaryCatalogModel[] = [
      { providerID: "google", id: "gemini-flash-lite-latest", name: "Gemini Flash Lite Latest", enabled: true, status: "active" },
      { providerID: "google", id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-5-nano-latest", name: "GPT-5 Nano Latest", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-5-mini", name: "GPT-5 Mini", enabled: true, status: "active" },
    ]

    expect(pickFastSummaryModel(crossPattern, "google")).toEqual({
      providerID: "google",
      id: "gemini-2.5-flash",
    })
    expect(pickFastSummaryModel(crossPattern, "openai")).toEqual({
      providerID: "openai",
      id: "gpt-5-mini",
    })

    // Still falls back to a -latest fast model when no concrete fast model exists on that provider
    expect(
      pickFastSummaryModel(
        [
          { providerID: "google", id: "gemini-flash-lite-latest", enabled: true, status: "active" },
          { providerID: "google", id: "gemini-2.5-pro", enabled: true, status: "active" },
        ],
        "google",
      ),
    ).toEqual({
      providerID: "google",
      id: "gemini-flash-lite-latest",
    })
  })

  test("skips disabled, non-active, and non-text models", () => {
    const mixed: SummaryCatalogModel[] = [
      { providerID: "google", id: "gemini-4-hydrogen", enabled: false, status: "active" },
      { providerID: "google", id: "gemini-4-argon", enabled: true, status: "deprecated" },
      {
        providerID: "google",
        id: "gemini-4-flash-image",
        enabled: true,
        status: "active",
        capabilities: { input: ["text"], output: ["image"] },
      },
      {
        providerID: "google",
        id: "gemini-4-flash-audio",
        enabled: true,
        status: "active",
        capabilities: { input: ["audio"], output: ["text"] },
      },
      {
        providerID: "anthropic",
        id: "claude-haiku-4-5",
        enabled: true,
        status: "active",
        capabilities: { input: ["text", "image"], output: ["text"] },
      },
    ]

    expect(pickFastSummaryModel(mixed, "google")).toEqual({
      providerID: "anthropic",
      id: "claude-haiku-4-5",
    })
  })

  test("falls back across providers when preferredProviderID has no fast model", () => {
    expect(pickFastSummaryModel(catalog, "openai")).toEqual({
      providerID: "google",
      id: "gemini-4-hydrogen",
    })
  })

  test("falls back to an eligible non-fast model when no fast pattern matches", () => {
    const slowOnly: SummaryCatalogModel[] = [
      { providerID: "openai", id: "gpt-6-latest", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-6-pro", enabled: true, status: "active" },
    ]
    expect(pickFastSummaryModel(slowOnly, "openai")).toEqual({
      providerID: "openai",
      id: "gpt-6-pro",
    })
  })

  test("rejects non-chat utility models by ID or name even when capabilities metadata is omitted", () => {
    const fallbackLikeCatalog: SummaryCatalogModel[] = [
      { providerID: "openai", id: "gpt-5-mini-tts", name: "GPT-5 Mini TTS", enabled: true, status: "active" },
      { providerID: "openai", id: "text-embedding-3-small", name: "Text Embedding 3 Small", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-4o-mini-audio-preview", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-4o-mini-transcribe", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-4o-mini-realtime-preview", enabled: true, status: "active" },
      { providerID: "openai", id: "whisper-1", enabled: true, status: "active" },
      { providerID: "openai", id: "omni-moderation-latest", enabled: true, status: "active" },
      { providerID: "openai", id: "gpt-image-1-mini", enabled: true, status: "active" },
      { providerID: "google", id: "veo-video-fast", enabled: true, status: "active" },
      { providerID: "cohere", id: "cohere-rerank-fast", enabled: true, status: "active" },
      { providerID: "azure", id: "azure-speech-mini", enabled: true, status: "active" },
      { providerID: "custom", id: "fast-helper", name: "Fast Speech Synth", enabled: true, status: "active" },
    ]

    expect(pickFastSummaryModel(fallbackLikeCatalog, "openai")).toBeNull()

    const withChatModel: SummaryCatalogModel[] = [
      ...fallbackLikeCatalog,
      { providerID: "openai", id: "gpt-5-mini", name: "GPT-5 Mini", enabled: true, status: "active" },
    ]

    expect(pickFastSummaryModel(withChatModel, "openai")).toEqual({
      providerID: "openai",
      id: "gpt-5-mini",
    })
  })

  test("returns null when catalog is empty or has no eligible models", () => {
    expect(pickFastSummaryModel([])).toBeNull()
    expect(
      pickFastSummaryModel([
        { providerID: "google", id: "gemini-4-hydrogen", enabled: false, status: "active" },
        { providerID: "google", id: "imagen-4", capabilities: { input: ["text"], output: ["image"] } },
      ]),
    ).toBeNull()
  })
})

describe("getSummaryAnchor", () => {
  test("stays stable for identical messages and ignores finishedAt when assistant ID is present", () => {
    const messages: SubagentMessageInfo[] = [
      { type: "user", text: "Check tests" } as SubagentMessageInfo,
      {
        id: "msg_a1",
        type: "assistant",
        content: [{ type: "text", text: "All tests pass." }],
      },
    ]

    const a1 = getSummaryAnchor(messages, 1_000)
    const a2 = getSummaryAnchor(messages, 9_999)
    expect(a1.length).toBeGreaterThan(0)
    expect(a1).toBe(a2)
  })

  test("changes when a new assistant message arrives after resuming", () => {
    const initial: SubagentMessageInfo[] = [
      {
        id: "msg_a1",
        type: "assistant",
        content: [{ type: "text", text: "Initial pass complete." }],
      },
    ]
    const resumed: SubagentMessageInfo[] = [
      ...initial,
      { type: "user", text: "Also fix lint" } as SubagentMessageInfo,
      {
        id: "msg_a2",
        type: "assistant",
        content: [{ type: "text", text: "Fixed lint warnings too." }],
      },
    ]

    expect(getSummaryAnchor(resumed)).not.toBe(getSummaryAnchor(initial))
  })

  test("changes when an extra part arrives on the latest assistant message", () => {
    const before: SubagentMessageInfo[] = [
      {
        id: "msg_a1",
        type: "assistant",
        content: [
          { type: "tool", id: "t1", name: "read", state: { status: "completed", input: { path: "src/a.ts" } } },
        ],
      },
    ]
    const after: SubagentMessageInfo[] = [
      {
        id: "msg_a1",
        type: "assistant",
        content: [
          { type: "tool", id: "t1", name: "read", state: { status: "completed", input: { path: "src/a.ts" } } },
          { type: "text", text: "Inspected src/a.ts and found the bug." },
        ],
      },
    ]

    expect(getSummaryAnchor(after)).not.toBe(getSummaryAnchor(before))
  })

  test("falls back to finishedAt when message IDs are missing", () => {
    const noIds: SubagentMessageInfo[] = [
      {
        type: "assistant",
        content: [{ type: "text", text: "Finished task." }],
      },
    ]

    const anchorEarly = getSummaryAnchor(noIds, 10_000)
    const anchorLate = getSummaryAnchor(noIds, 20_000)
    expect(anchorEarly).not.toBe(anchorLate)
    expect(getSummaryAnchor([], 10_000)).not.toBe(getSummaryAnchor([], 20_000))
  })
})

describe("buildFinishedSummaryPrompt", () => {
  test("returns null when neither assistant text nor tools exist", () => {
    expect(
      buildFinishedSummaryPrompt({
        title: "Empty task",
        state: "done",
        messages: [],
      }),
    ).toBeNull()

    expect(
      buildFinishedSummaryPrompt({
        title: "User only",
        state: "done",
        messages: [
          { type: "user", text: "Inspect auth.ts" } as SubagentMessageInfo,
          { id: "a1", type: "assistant", content: [{ type: "reasoning", text: "Thinking..." }] },
        ],
      }),
    ).toBeNull()
  })

  test("includes title, user prompt excerpt, recent tool trail, final output, and formatting rules without em dashes", () => {
    const prompt = buildFinishedSummaryPrompt({
      title: "Audit auth middleware",
      agent: "explore",
      state: "done",
      messages: [
        { type: "user", text: "Find why token refresh fails on concurrent requests." } as SubagentMessageInfo,
        {
          id: "a1",
          type: "assistant",
          content: [
            {
              type: "tool",
              id: "t1",
              name: "read",
              state: { status: "completed", input: { path: "/Users/charlie/repo/src/auth/refresh.ts" } },
            },
            {
              type: "tool",
              id: "t2",
              name: "shell",
              state: { status: "completed", input: { command: "bun test auth.test.ts" } },
            },
            {
              type: "text",
              text: "Found a race condition in refresh.ts where parallel 401s invalidated each other.",
            },
          ],
        },
      ],
    })

    expect(prompt).not.toBeNull()
    expect(prompt!).toContain("Audit auth middleware")
    expect(prompt!).toContain("Find why token refresh fails on concurrent requests.")
    expect(prompt!).toContain("read auth/refresh.ts")
    expect(prompt!).toContain("shell: bun test auth.test.ts")
    expect(prompt!).toContain("Found a race condition in refresh.ts")
    expect(prompt!.toLowerCase()).toContain("one")
    expect(prompt!.toLowerCase()).toContain("plain-text")
    expect(prompt!.toLowerCase()).toContain("no markdown")
    expect(prompt!.toLowerCase()).toContain("quotes")
    expect(prompt!.toLowerCase()).toContain("em dashes")
    expect(prompt!).not.toContain("\u2014")
  })

  test("builds a prompt when only tool calls exist (for example when interrupted)", () => {
    const prompt = buildFinishedSummaryPrompt({
      title: "Run migration checks",
      state: "interrupted",
      messages: [
        {
          id: "a1",
          type: "assistant",
          content: [
            {
              type: "tool",
              id: "t1",
              name: "shell",
              state: { status: "completed", input: { command: "pytest tests/migrations" } },
            },
          ],
        },
      ],
    })

    expect(prompt).not.toBeNull()
    expect(prompt!).toContain("interrupted")
    expect(prompt!).toContain("shell: pytest tests/migrations")
  })

  test("preserves head and tail of long final assistant output while bounding total prompt size", () => {
    const headMarker = "HEAD_TAKEAWAY: Updated retry backoff in worker.ts."
    const middleFiller = "middle detail line ".repeat(600)
    const tailMarker = "TAIL_CONCLUSION: All 42 integration tests passed."
    const longOutput = `${headMarker}\n${middleFiller}\n${tailMarker}`

    const prompt = buildFinishedSummaryPrompt({
      title: "Fix worker retries",
      state: "done",
      messages: [
        { type: "user", text: "user context ".repeat(200) } as SubagentMessageInfo,
        {
          id: "a1",
          type: "assistant",
          content: [{ type: "text", text: longOutput }],
        },
      ],
    })

    expect(prompt).not.toBeNull()
    expect(prompt!).toContain(headMarker)
    expect(prompt!).toContain(tailMarker)
    expect(prompt!.length).toBeLessThanOrEqual(4_000)
  })
})

describe("parseFinishedSummary", () => {
  test("strips quotes, markdown syntax, leading prefixes, and collapses newlines", () => {
    expect(parseFinishedSummary("Fixed the refresh race condition in auth.ts.")).toBe(
      "Fixed the refresh race condition in auth.ts.",
    )
    expect(parseFinishedSummary('"Fixed the refresh race condition in auth.ts."')).toBe(
      "Fixed the refresh race condition in auth.ts.",
    )
    expect(parseFinishedSummary("Summary: **Fixed** `auth.ts` [race condition](https://example.com).")).toBe(
      "Fixed auth.ts race condition.",
    )
    expect(parseFinishedSummary("Result:\n- Added retry guard\nand verified unit tests pass.")).toBe(
      "Added retry guard and verified unit tests pass.",
    )
    expect(parseFinishedSummary("```text\n> - Updated parser to handle partial JSON.\n```")).toBe(
      "Updated parser to handle partial JSON.",
    )
    expect(parseFinishedSummary("- **Result:** Migrated schema to v2.")).toBe(
      "Migrated schema to v2.",
    )
    expect(parseFinishedSummary("Fixed auth \u2014 added unit tests.")).toBe("Fixed auth - added unit tests.")
  })

  test("truncates cleanly at 140 characters", () => {
    const long =
      "Updated the subagent preview panel to render live streaming tool actions, strip markdown noise from finished responses, and cache fast-model summaries across reloads."
    const parsed = parseFinishedSummary(long)
    expect(parsed).not.toBeNull()
    expect(parsed!.length).toBeLessThanOrEqual(140)
    expect(parsed!.endsWith("…")).toBe(true)
    // Should break on a word boundary instead of splitting "across" mid-word
    expect(parsed!).not.toMatch(/\s…$/)

    const unbroken = "a".repeat(200)
    const parsedUnbroken = parseFinishedSummary(unbroken)
    expect(parsedUnbroken).not.toBeNull()
    expect(parsedUnbroken!.length).toBe(140)
    expect(parsedUnbroken!.endsWith("…")).toBe(true)
  })

  test("returns null on empty or stripped-empty output", () => {
    expect(parseFinishedSummary("")).toBeNull()
    expect(parseFinishedSummary("   \n\t  ")).toBeNull()
    expect(parseFinishedSummary('Summary: ""')).toBeNull()
    expect(parseFinishedSummary("-   ")).toBeNull()
    expect(parseFinishedSummary("---")).toBeNull()
  })

  test("handles JSON responses safely and returns null when no non-empty summary field exists", () => {
    expect(parseFinishedSummary('{"summary":"Fixed the token refresh race."}')).toBe(
      "Fixed the token refresh race.",
    )
    expect(parseFinishedSummary('{"result":"Updated retry tests."}')).toBe("Updated retry tests.")
    expect(parseFinishedSummary('{"summary":null}')).toBeNull()
    expect(parseFinishedSummary('{"result":null}')).toBeNull()
    expect(parseFinishedSummary("{}")).toBeNull()
    expect(parseFinishedSummary('{"text":""}')).toBeNull()
    expect(parseFinishedSummary('{"other":"value"}')).toBeNull()
    expect(parseFinishedSummary("[]")).toBeNull()
    expect(parseFinishedSummary('["Fixed auth."]')).toBeNull()
    expect(parseFinishedSummary('```json\n{"summary":null}\n```')).toBeNull()
  })

  test("preserves internal quotes, glob patterns, and handles pathological bracket lines", () => {
    expect(parseFinishedSummary("'Fixed' the parser's handling of 'quotes'")).toBe(
      "'Fixed' the parser's handling of 'quotes'",
    )
    expect(parseFinishedSummary('"Fixed" the "auth" bug')).toBe('"Fixed" the "auth" bug')
    expect(parseFinishedSummary('"Fixed the parser\'s bug."')).toBe("Fixed the parser's bug.")
    expect(parseFinishedSummary("Updated src/*.ts and test/*.ts files")).toBe(
      "Updated src/*.ts and test/*.ts files",
    )
    expect(parseFinishedSummary("Fixed *critical* retry bug in src/*.ts")).toBe(
      "Fixed critical retry bug in src/*.ts",
    )
    const pathological = "[".repeat(10_000)
    const parsed = parseFinishedSummary(pathological)
    expect(parsed).not.toBeNull()
    expect(parsed!.length).toBeLessThanOrEqual(140)
  })
})

describe("pruneSummaryCache", () => {
  test("retains newest maxEntries by updatedAt and drops oldest without mutating input", () => {
    const input: Record<string, CachedSummaryEntry> = {
      a: { text: "Oldest", anchor: "id:1", updatedAt: 100 },
      b: { text: "Newest", anchor: "id:2", updatedAt: 400 },
      c: { text: "Second", anchor: "id:3", updatedAt: 300 },
      d: { text: "Third", anchor: "id:4", updatedAt: 200 },
    }
    const snapshot = { ...input }

    const pruned = pruneSummaryCache(input, 2)
    expect(Object.keys(pruned).sort()).toEqual(["b", "c"])
    expect(pruned.b).toEqual(input.b)
    expect(pruned.c).toEqual(input.c)
    // Input must not be mutated
    expect(input).toEqual(snapshot)
  })

  test("returns a fresh copy when already within maxEntries and handles zero limit", () => {
    const input: Record<string, CachedSummaryEntry> = {
      a: { text: "One", anchor: "id:1", updatedAt: 100 },
    }

    const kept = pruneSummaryCache(input, 5)
    expect(kept).toEqual(input)
    expect(kept).not.toBe(input)

    expect(pruneSummaryCache(input, 0)).toEqual({})
    expect(pruneSummaryCache(input, -3)).toEqual({})
  })
})

describe("resolveActivePreviewRoot", () => {
  const routed = { serverId: "local", sessionId: "root_1" }

  test("returns routed session when side panel is visible", () => {
    expect(
      resolveActivePreviewRoot({
        routed,
        panelVisible: true,
        lastPopover: null,
        now: 10_000,
        popoverActiveWindowMs: 2_500,
      }),
    ).toEqual(routed)
  })

  test("returns routed session only when popover belongs to routed session and is fresh", () => {
    expect(
      resolveActivePreviewRoot({
        routed,
        panelVisible: false,
        lastPopover: { serverId: "local", sessionId: "root_1", renderedAt: 9_000 },
        now: 10_000,
        popoverActiveWindowMs: 2_500,
      }),
    ).toEqual(routed)

    // Popover expired (closed)
    expect(
      resolveActivePreviewRoot({
        routed,
        panelVisible: false,
        lastPopover: { serverId: "local", sessionId: "root_1", renderedAt: 7_000 },
        now: 10_000,
        popoverActiveWindowMs: 2_500,
      }),
    ).toBeUndefined()

    // Switched to another routed session while old popover timestamp is still recent
    expect(
      resolveActivePreviewRoot({
        routed: { serverId: "local", sessionId: "root_2" },
        panelVisible: false,
        lastPopover: { serverId: "local", sessionId: "root_1", renderedAt: 9_800 },
        now: 10_000,
        popoverActiveWindowMs: 2_500,
      }),
    ).toBeUndefined()

    // No routed session (e.g. navigated away to settings)
    expect(
      resolveActivePreviewRoot({
        routed: null,
        panelVisible: true,
        lastPopover: { serverId: "local", sessionId: "root_1", renderedAt: 9_800 },
        now: 10_000,
        popoverActiveWindowMs: 2_500,
      }),
    ).toBeUndefined()
  })
})

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

describe("createSummaryQueue", () => {
  const fastCatalog: SummaryCatalogModel[] = [
    { providerID: "google", id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", enabled: true, status: "active" },
  ]

  function makeMessages(id: string, text: string): SubagentMessageInfo[] {
    return [
      {
        id,
        type: "assistant",
        content: [{ type: "text", text }],
      },
    ]
  }

  function makeJob(sessionId: string, messages: readonly SubagentMessageInfo[]): SummaryQueueJob {
    return {
      serverId: "local",
      sessionId,
      anchor: getSummaryAnchor(messages, 1_000),
      finishedAt: 1_000,
      title: `Task ${sessionId}`,
      agent: "explore",
      state: "done",
    }
  }

  test("aborts before calling generate when subagent resumes during loadCatalog", async () => {
    const msgs = makeMessages("msg_1", "Audited auth routes and fixed cookie SameSite flag.")
    const job = makeJob("ses_1", msgs)
    const catalogDeferred = createDeferred<SummaryCatalogModel[]>()

    let running = false
    let generateCalls = 0
    const saved: Array<{ sessionId: string; text: string }> = []

    const queue = createSummaryQueue({
      maxConcurrent: 2,
      isEligible: () => !running,
      hasCachedSummary: () => false,
      getMessages: () => msgs,
      loadCatalog: () => catalogDeferred.promise,
      generate: async () => {
        generateCalls += 1
        return "Audited auth routes."
      },
      onSummary: (j, text) => saved.push({ sessionId: j.sessionId, text }),
    })

    expect(queue.enqueue(job)).toBe(true)
    expect(queue.inflightCount).toBe(1)

    // Subagent resumes while catalog request is still in flight
    running = true
    catalogDeferred.resolve(fastCatalog)
    await flushMicrotasks()

    expect(generateCalls).toBe(0)
    expect(saved).toEqual([])
    expect(queue.inflightCount).toBe(0)
    expect(queue.pendingCount).toBe(0)

    // After finishing again with a new anchor, it can be summarized cleanly
    running = false
    const resumedMsgs = [
      ...msgs,
      ...makeMessages("msg_2", "Verified follow-up CSRF checks pass across all routes."),
    ]
    const nextJob = makeJob("ses_1", resumedMsgs)
    expect(queue.enqueue(nextJob)).toBe(true)
    await flushMicrotasks()

    expect(generateCalls).toBe(1)
    expect(saved).toEqual([{ sessionId: "ses_1", text: "Audited auth routes." }])
  })

  test("does not persist summary if anchor changes or subagent resumes while generate is in flight", async () => {
    const msgs = makeMessages("msg_1", "Initial finished output.")
    const job = makeJob("ses_1", msgs)
    const generateDeferred = createDeferred<string>()

    let currentAnchor = job.anchor
    const saved: Array<{ sessionId: string; text: string }> = []

    const queue = createSummaryQueue({
      maxConcurrent: 2,
      isEligible: (j) => j.anchor === currentAnchor,
      hasCachedSummary: () => false,
      getMessages: () => msgs,
      loadCatalog: async () => fastCatalog,
      generate: () => generateDeferred.promise,
      onSummary: (j, text) => saved.push({ sessionId: j.sessionId, text }),
    })

    expect(queue.enqueue(job)).toBe(true)
    await flushMicrotasks()

    // Anchor advances while generate is in flight
    currentAnchor = "id:msg_2:changed"
    generateDeferred.resolve("Stale summary for msg_1.")
    await flushMicrotasks()

    expect(saved).toEqual([])
    expect(queue.inflightCount).toBe(0)
  })

  test("drops queued jobs without generating when preview closes and allows re-enqueue on reopen", async () => {
    let previewOpen = true
    const messagesById = new Map<string, SubagentMessageInfo[]>()
    const catalogDeferreds = new Map<string, ReturnType<typeof createDeferred<SummaryCatalogModel[]>>>()
    const loadCatalogCalls: string[] = []
    const generateCalls: string[] = []
    const saved = new Map<string, string>()

    const queue = createSummaryQueue({
      maxConcurrent: 2,
      isEligible: () => previewOpen,
      hasCachedSummary: (j) => saved.has(j.sessionId),
      getMessages: (j) => messagesById.get(j.sessionId),
      loadCatalog: (j) => {
        loadCatalogCalls.push(j.sessionId)
        const d = catalogDeferreds.get(j.sessionId)
        return d ? d.promise : Promise.resolve(fastCatalog)
      },
      generate: async (j) => {
        generateCalls.push(j.sessionId)
        return `Summary for ${j.sessionId}.`
      },
      onSummary: (j, text) => {
        saved.set(j.sessionId, text)
      },
    })

    const jobs: SummaryQueueJob[] = []
    for (let i = 1; i <= 5; i += 1) {
      const id = `ses_${i}`
      const msgs = makeMessages(`msg_${i}`, `Completed work item ${i}.`)
      messagesById.set(id, msgs)
      if (i <= 2) {
        catalogDeferreds.set(id, createDeferred<SummaryCatalogModel[]>())
      }
      const job = makeJob(id, msgs)
      jobs.push(job)
      expect(queue.enqueue(job)).toBe(true)
    }

    expect(queue.inflightCount).toBe(2)
    expect(queue.pendingCount).toBe(3)
    expect(loadCatalogCalls).toEqual(["ses_1", "ses_2"])

    // Close preview while 2 are awaiting catalog and 3 are queued
    previewOpen = false
    catalogDeferreds.get("ses_1")!.resolve(fastCatalog)
    catalogDeferreds.get("ses_2")!.resolve(fastCatalog)
    await flushMicrotasks()

    // Neither the 2 inflight jobs nor the 3 queued jobs should have called generate or loaded catalog
    expect(loadCatalogCalls).toEqual(["ses_1", "ses_2"])
    expect(generateCalls).toEqual([])
    expect(saved.size).toBe(0)
    expect(queue.inflightCount).toBe(0)
    expect(queue.pendingCount).toBe(0)

    // Reopening preview lets all 5 jobs run cleanly (closing did not poison attempted state)
    previewOpen = true
    catalogDeferreds.clear()
    for (const job of jobs) {
      expect(queue.enqueue(job)).toBe(true)
    }
    await flushMicrotasks(12)

    expect(generateCalls).toEqual(["ses_1", "ses_2", "ses_3", "ses_4", "ses_5"])
    expect(saved.size).toBe(5)
  })

  test("enforces maxConcurrent = 2, drains FIFO, deduplicates, and does not retry failed or empty attempts", async () => {
    const messagesById = new Map<string, SubagentMessageInfo[]>()
    const generateDeferreds = new Map<string, ReturnType<typeof createDeferred<string>>>()
    const startedOrder: string[] = []
    const saved = new Map<string, { text: string; anchor: string }>()
    let activeGenerates = 0
    let maxObservedConcurrent = 0

    const queue = createSummaryQueue({
      maxConcurrent: 2,
      isEligible: () => true,
      hasCachedSummary: (j) => saved.get(j.sessionId)?.anchor === j.anchor,
      getMessages: (j) => messagesById.get(j.sessionId),
      loadCatalog: async () => fastCatalog,
      generate: async (j, _model: SummaryModelRef) => {
        startedOrder.push(j.sessionId)
        activeGenerates += 1
        maxObservedConcurrent = Math.max(maxObservedConcurrent, activeGenerates)
        try {
          const d = generateDeferreds.get(j.sessionId)
          if (!d) return `Done ${j.sessionId}.`
          return await d.promise
        } finally {
          activeGenerates -= 1
        }
      },
      onSummary: (j, text) => {
        saved.set(j.sessionId, { text, anchor: j.anchor })
      },
    })

    const jobs: SummaryQueueJob[] = []
    for (let i = 1; i <= 4; i += 1) {
      const id = `ses_${i}`
      const msgs = makeMessages(`msg_${i}`, `Output for ${id}.`)
      messagesById.set(id, msgs)
      generateDeferreds.set(id, createDeferred<string>())
      const job = makeJob(id, msgs)
      jobs.push(job)
      expect(queue.enqueue(job)).toBe(true)
    }

    // Duplicate enqueue while inflight or queued is rejected
    expect(queue.enqueue(jobs[0])).toBe(false)
    expect(queue.enqueue(jobs[2])).toBe(false)

    await flushMicrotasks()
    expect(maxObservedConcurrent).toBe(2)
    expect(startedOrder).toEqual(["ses_1", "ses_2"])
    expect(queue.inflightCount).toBe(2)
    expect(queue.pendingCount).toBe(2)

    // Complete ses_1 with valid summary, ses_2 with error, ses_3 with empty string, ses_4 with valid summary
    generateDeferreds.get("ses_1")!.resolve("Finished first task.")
    await flushMicrotasks()
    expect(startedOrder).toEqual(["ses_1", "ses_2", "ses_3"])
    expect(maxObservedConcurrent).toBe(2)

    generateDeferreds.get("ses_2")!.reject(new Error("503 upstream failure"))
    await flushMicrotasks()
    expect(startedOrder).toEqual(["ses_1", "ses_2", "ses_3", "ses_4"])

    generateDeferreds.get("ses_3")!.resolve("   ")
    generateDeferreds.get("ses_4")!.resolve("Finished fourth task.")
    await flushMicrotasks()

    expect(queue.inflightCount).toBe(0)
    expect(queue.pendingCount).toBe(0)
    expect(saved.get("ses_1")?.text).toBe("Finished first task.")
    expect(saved.has("ses_2")).toBe(false)
    expect(saved.has("ses_3")).toBe(false)
    expect(saved.get("ses_4")?.text).toBe("Finished fourth task.")

    // Re-enqueuing failed (ses_2), empty (ses_3), or already-cached (ses_1) anchors must not retry
    expect(queue.enqueue(jobs[0])).toBe(false)
    expect(queue.enqueue(jobs[1])).toBe(false)
    expect(queue.enqueue(jobs[2])).toBe(false)

    // Clearing attempted state on session eviction allows a fresh enqueue if recreated
    queue.removeSession("local", "ses_2", { clearAttempted: true })
    generateDeferreds.delete("ses_2")
    expect(queue.enqueue(jobs[1])).toBe(true)
    await flushMicrotasks()
    expect(saved.get("ses_2")?.text).toBe("Done ses_2.")
  })

  test("cancels active handles and drops pending jobs on dispose", async () => {
    const msgs1 = makeMessages("msg_1", "Work 1.")
    const msgs2 = makeMessages("msg_2", "Work 2.")
    const d1 = createDeferred<SummaryCatalogModel[]>()
    let cancelled = 0

    const queue = createSummaryQueue({
      maxConcurrent: 1,
      isEligible: () => true,
      hasCachedSummary: () => false,
      getMessages: (j) => (j.sessionId === "ses_1" ? msgs1 : msgs2),
      loadCatalog: () => d1.promise,
      generate: async () => "Summary.",
      onSummary: () => {},
      spawn: (fn) => {
        void fn()
        return {
          cancel: () => {
            cancelled += 1
          },
        }
      },
    })

    expect(queue.enqueue(makeJob("ses_1", msgs1))).toBe(true)
    expect(queue.enqueue(makeJob("ses_2", msgs2))).toBe(true)
    expect(queue.inflightCount).toBe(1)
    expect(queue.pendingCount).toBe(1)

    queue.dispose()
    expect(cancelled).toBe(1)
    expect(queue.inflightCount).toBe(0)
    expect(queue.pendingCount).toBe(0)
    expect(queue.enqueue(makeJob("ses_2", msgs2))).toBe(false)

    d1.resolve(fastCatalog)
    await flushMicrotasks()
    expect(queue.inflightCount).toBe(0)
  })

  test("confirmVisible returning false aborts dismissed popover jobs before generate and clears queue", async () => {
    const messagesById = new Map<string, SubagentMessageInfo[]>()
    const catalogDeferred = createDeferred<SummaryCatalogModel[]>()
    let popoverMounted = true
    let staleWindowStillActive = true
    const confirmDeferred = createDeferred<boolean>()
    let useDeferredConfirm = false
    const loadCatalogCalls: string[] = []
    const generateCalls: string[] = []
    const saved = new Map<string, string>()

    const queue = createSummaryQueue({
      maxConcurrent: 1,
      isEligible: () => staleWindowStillActive,
      canPersist: () => true,
      confirmVisible: async () => {
        if (useDeferredConfirm) return confirmDeferred.promise
        if (!popoverMounted) {
          staleWindowStillActive = false
          queue.clearPending()
          return false
        }
        return true
      },
      hasCachedSummary: (j) => saved.has(j.sessionId),
      getMessages: (j) => messagesById.get(j.sessionId),
      loadCatalog: (j) => {
        loadCatalogCalls.push(j.sessionId)
        return j.sessionId === "ses_1" ? catalogDeferred.promise : Promise.resolve(fastCatalog)
      },
      generate: async (j) => {
        generateCalls.push(j.sessionId)
        return `Summary for ${j.sessionId}.`
      },
      onSummary: (j, text) => {
        saved.set(j.sessionId, text)
      },
    })

    const msgs1 = makeMessages("msg_1", "Completed audit 1.")
    const msgs2 = makeMessages("msg_2", "Completed audit 2.")
    messagesById.set("ses_1", msgs1)
    messagesById.set("ses_2", msgs2)
    const job1 = makeJob("ses_1", msgs1)
    const job2 = makeJob("ses_2", msgs2)

    expect(queue.enqueue(job1)).toBe(true)
    expect(queue.enqueue(job2)).toBe(true)
    await flushMicrotasks()
    expect(loadCatalogCalls).toEqual(["ses_1"])

    // User clicks outside to dismiss popover while ses_1 is awaiting loadCatalog
    // Even though staleWindowStillActive is still true, confirmVisible detects unmount
    popoverMounted = false
    catalogDeferred.resolve(fastCatalog)
    await flushMicrotasks()

    expect(generateCalls).toEqual([])
    expect(loadCatalogCalls).toEqual(["ses_1"])
    expect(saved.size).toBe(0)
    expect(queue.inflightCount).toBe(0)
    expect(queue.pendingCount).toBe(0)

    // Also verify dequeue-time confirmVisible returning false blocks loadCatalog and generate
    staleWindowStillActive = true
    useDeferredConfirm = true
    expect(queue.enqueue(job2)).toBe(true)
    await flushMicrotasks()
    confirmDeferred.resolve(false)
    await flushMicrotasks()

    expect(loadCatalogCalls).toEqual(["ses_1"])
    expect(generateCalls).toEqual([])
    expect(saved.size).toBe(0)

    // Reopening the popover allows both jobs to run cleanly
    useDeferredConfirm = false
    popoverMounted = true
    staleWindowStillActive = true
    expect(queue.enqueue(job1)).toBe(true)
    expect(queue.enqueue(job2)).toBe(true)
    await flushMicrotasks(12)

    expect(generateCalls).toEqual(["ses_1", "ses_2"])
    expect(saved.get("ses_1")).toBe("Summary for ses_1.")
    expect(saved.get("ses_2")).toBe("Summary for ses_2.")
  })

  test("persists completed generation even if preview closes mid-request so reopening does not repeat paid call", async () => {
    const msgs1 = makeMessages("msg_1", "Refactored session cache.")
    const msgs2 = makeMessages("msg_2", "Checked migrations.")
    const job1 = makeJob("ses_1", msgs1)
    const job2 = makeJob("ses_2", msgs2)
    const gen1 = createDeferred<string>()
    const gen2 = createDeferred<string>()

    let previewOpen = true
    let running = false
    let currentAnchor1 = job1.anchor
    let generateCalls1 = 0
    let generateCalls2 = 0
    const saved = new Map<string, { text: string; anchor: string }>()

    const queue = createSummaryQueue({
      maxConcurrent: 2,
      isEligible: (j) =>
        previewOpen && !running && (j.sessionId !== "ses_1" || j.anchor === currentAnchor1),
      canPersist: (j) =>
        !running && (j.sessionId !== "ses_1" || j.anchor === currentAnchor1),
      hasCachedSummary: (j) => saved.get(j.sessionId)?.anchor === j.anchor,
      getMessages: (j) => (j.sessionId === "ses_1" ? msgs1 : msgs2),
      loadCatalog: async () => fastCatalog,
      generate: (j) => {
        if (j.sessionId === "ses_1") {
          generateCalls1 += 1
          return gen1.promise
        }
        generateCalls2 += 1
        return gen2.promise
      },
      onSummary: (j, text) => {
        saved.set(j.sessionId, { text, anchor: j.anchor })
      },
    })

    expect(queue.enqueue(job1)).toBe(true)
    expect(queue.enqueue(job2)).toBe(true)
    await flushMicrotasks()
    expect(generateCalls1).toBe(1)
    expect(generateCalls2).toBe(1)

    // Preview closes while both generate calls are already in flight
    previewOpen = false
    gen1.resolve("Refactored session cache cleanly.")
    gen2.resolve("   ")
    await flushMicrotasks()

    // Valid summary for ses_1 must be cached despite preview closing mid-request
    expect(saved.get("ses_1")).toEqual({
      text: "Refactored session cache cleanly.",
      anchor: job1.anchor,
    })
    // Empty output for ses_2 was not saved, and must be marked attempted
    expect(saved.has("ses_2")).toBe(false)

    // Reopening the preview must NOT trigger another paid generate for ses_1 or ses_2
    previewOpen = true
    expect(queue.enqueue(job1)).toBe(false)
    expect(queue.enqueue(job2)).toBe(false)
    expect(generateCalls1).toBe(1)
    expect(generateCalls2).toBe(1)

    // Meanwhile, if subagent resumes or anchor changes during generate, persistence is still rejected
    const msgs3 = makeMessages("msg_3", "Initial pass.")
    const job3 = makeJob("ses_3", msgs3)
    const gen3 = createDeferred<string>()
    let running3 = false
    const saved3: string[] = []
    const queue3 = createSummaryQueue({
      maxConcurrent: 1,
      isEligible: () => !running3,
      canPersist: () => !running3,
      hasCachedSummary: () => false,
      getMessages: () => msgs3,
      loadCatalog: async () => fastCatalog,
      generate: () => gen3.promise,
      onSummary: (_j, text) => saved3.push(text),
    })

    expect(queue3.enqueue(job3)).toBe(true)
    await flushMicrotasks()
    running3 = true
    gen3.resolve("Stale summary after resume.")
    await flushMicrotasks()
    expect(saved3).toEqual([])
  })

  test("caps repeated confirmVisible failures per dedup key to prevent probe retry loops", async () => {
    const msgs = makeMessages("msg_1", "Audited retry logic.")
    const job = makeJob("ses_1", msgs)
    let confirmCalls = 0
    let generateCalls = 0
    let visible = false
    const saved: string[] = []

    const queue = createSummaryQueue({
      maxConcurrent: 2,
      maxVisibilityFailures: 2,
      isEligible: () => true,
      confirmVisible: async () => {
        confirmCalls += 1
        return visible
      },
      hasCachedSummary: () => saved.length > 0,
      getMessages: () => msgs,
      loadCatalog: async () => fastCatalog,
      generate: async () => {
        generateCalls += 1
        return "Audited retry logic."
      },
      onSummary: (_j, text) => saved.push(text),
    })

    // First failure stays below cap so a single dismissal + reopen still works
    expect(queue.enqueue(job)).toBe(true)
    await flushMicrotasks()
    expect(confirmCalls).toBe(1)
    expect(generateCalls).toBe(0)

    // Resetting visibility failures before the cap clears the partial failure count
    queue.resetVisibilityFailures()
    expect(queue.enqueue(job)).toBe(true)
    await flushMicrotasks()
    expect(confirmCalls).toBe(2)

    // Second consecutive failure reaches cap (2) and marks dedup key as attempted
    expect(queue.enqueue(job)).toBe(true)
    await flushMicrotasks()
    expect(confirmCalls).toBe(3)
    expect(generateCalls).toBe(0)

    // Further enqueues for the same dedup key are rejected immediately (loop broken)
    expect(queue.enqueue(job)).toBe(false)
    expect(confirmCalls).toBe(3)
    expect(generateCalls).toBe(0)

    // Clearing attempted state on explicit eviction allows summarizing again once visible
    queue.removeSession("local", "ses_1", { clearAttempted: true })
    visible = true
    expect(queue.enqueue(job)).toBe(true)
    await flushMicrotasks()
    expect(generateCalls).toBe(1)
    expect(saved).toEqual(["Audited retry logic."])
  })
})
