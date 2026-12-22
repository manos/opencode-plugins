import { describe, expect, test } from "bun:test"
import type { SubagentMessageInfo } from "../src/subagents"
import {
  buildFinishedSummaryPrompt,
  getSummaryAnchor,
  parseFinishedSummary,
  pickFastSummaryModel,
  pruneSummaryCache,
  type CachedSummaryEntry,
  type SummaryCatalogModel,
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
