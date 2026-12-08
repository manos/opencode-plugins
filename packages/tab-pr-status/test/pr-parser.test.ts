import { describe, expect, test } from "bun:test"
import {
  aggregatePrState,
  classifyPrState,
  extractCreatedPrUrlsFromMessages,
  extractPrRefsFromText,
  extractPrUrlsFromUnknown,
  extractSessionIdFromHref,
  isPrCreateShellCommand,
  parsePrUrl,
} from "../src/pr-parser"

describe("parsePrUrl & extractPrRefsFromText", () => {
  test("extracts deduplicated PR refs from prose, markdown links, and sub-paths", () => {
    const text = `
      Opened https://github.com/acme/widgets/pull/123 and also checked
      [PR #124](https://github.com/acme/widgets/pull/124/files#diff-abc).
      Duplicate in different case: https://github.com/Acme/Widgets/pull/123/checks?foo=1.
      Trailing punctuation: (https://github.com/other/repo-2.js/pull/9).
    `
    expect(extractPrRefsFromText(text)).toEqual([
      { owner: "acme", repo: "widgets", number: 123 },
      { owner: "acme", repo: "widgets", number: 124 },
      { owner: "other", repo: "repo-2.js", number: 9 },
    ])
  })

  test("ignores non-PR GitHub URLs and invalid numbers", () => {
    const text = `
      https://github.com/acme/widgets/issues/42
      https://github.com/acme/widgets/pull/0
      https://github.com/acme/widgets/pull/notanumber
      https://gitlab.com/acme/widgets/pull/55
    `
    expect(extractPrRefsFromText(text)).toEqual([])
    expect(parsePrUrl("https://github.com/acme/widgets/issues/42")).toBeNull()
  })

  test("extracts PR URLs recursively from nested message payloads", () => {
    const payload = [
      { role: "user", parts: [{ type: "text", text: "Check https://github.com/a/b/pull/1" }] },
      {
        role: "assistant",
        parts: [
          {
            type: "tool",
            output: { stdout: "Created https://github.com/a/b/pull/2\nUpdated https://github.com/a/b/pull/1/files" },
          },
        ],
      },
    ]
    expect(extractPrUrlsFromUnknown(payload)).toEqual([
      "https://github.com/a/b/pull/1",
      "https://github.com/a/b/pull/2",
    ])
  })
})

describe("classifyPrState", () => {
  const base = {
    number: 10,
    title: "Fix retry",
    url: "https://github.com/acme/app/pull/10",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: null,
  }

  test("classifies merged, closed, and draft states", () => {
    expect(classifyPrState({ ...base, state: "MERGED" })).toEqual({ state: "merged", statusLabel: "Merged" })
    expect(classifyPrState({ ...base, state: "CLOSED" })).toEqual({ state: "closed", statusLabel: "Closed" })
    expect(classifyPrState({ ...base, isDraft: true })).toEqual({ state: "draft", statusLabel: "Draft" })
  })

  test("classifies open PR checks, conflicts, and review decisions", () => {
    expect(
      classifyPrState({
        ...base,
        statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }],
      }),
    ).toEqual({ state: "failing", statusLabel: "Checks failing" })

    expect(
      classifyPrState({
        ...base,
        mergeable: "CONFLICTING",
      }),
    ).toEqual({ state: "failing", statusLabel: "Conflicts" })

    expect(
      classifyPrState({
        ...base,
        reviewDecision: "CHANGES_REQUESTED",
      }),
    ).toEqual({ state: "failing", statusLabel: "Changes requested" })

    expect(
      classifyPrState({
        ...base,
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: "PENDING",
                  contexts: {
                    nodes: [{ status: "IN_PROGRESS", conclusion: null }],
                  },
                },
              },
            },
          ],
        },
      }),
    ).toEqual({ state: "pending", statusLabel: "Checks running" })

    expect(
      classifyPrState({
        ...base,
        reviewDecision: "APPROVED",
        statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
      }),
    ).toEqual({ state: "open", statusLabel: "Approved" })

    expect(classifyPrState(base)).toEqual({ state: "open", statusLabel: "Open" })
  })

  test("handles GraphQL rollup state fallback when contexts list is empty", () => {
    expect(
      classifyPrState({
        ...base,
        commits: {
          nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [] } } } }],
        },
      }),
    ).toEqual({ state: "failing", statusLabel: "Checks failing" })
  })
})

describe("aggregatePrState", () => {
  test("returns null for empty list", () => {
    expect(aggregatePrState([])).toBeNull()
  })

  test("prioritizes active issues over open, draft, merged, closed", () => {
    expect(aggregatePrState([{ state: "merged" }, { state: "open" }])).toBe("open")
    expect(aggregatePrState([{ state: "open" }, { state: "pending" }])).toBe("pending")
    expect(aggregatePrState([{ state: "pending" }, { state: "failing" }])).toBe("failing")
    expect(aggregatePrState([{ state: "merged" }, { state: "merged" }])).toBe("merged")
    expect(aggregatePrState([{ state: "closed" }, { state: "merged" }])).toBe("merged")
    expect(aggregatePrState([{ state: "closed" }])).toBe("closed")
  })
})

describe("extractSessionIdFromHref", () => {
  test("parses session ID from OpenCode Desktop tab link href", () => {
    expect(extractSessionIdFromHref("/server/sidecar/session/ses_abc123")).toBe("ses_abc123")
    expect(extractSessionIdFromHref("http://localhost:4096/server/http%3A%2F%2F127.0.0.1%3A4096/session/ses_xyz-9?tab=1")).toBe(
      "ses_xyz-9",
    )
    expect(extractSessionIdFromHref("/draft/123")).toBeNull()
    expect(extractSessionIdFromHref(null)).toBeNull()
  })
})

describe("isPrCreateShellCommand & extractCreatedPrUrlsFromMessages", () => {
  test("recognizes actual PR-creation shell commands and rejects inspection/quoted mentions", () => {
    expect(isPrCreateShellCommand("gh pr create --fill")).toBe(true)
    expect(isPrCreateShellCommand("git push -u origin feat && gh pr create --title 'Fix'")).toBe(true)
    expect(isPrCreateShellCommand("GH_HOST=github.com gh pr create --draft")).toBe(true)
    expect(isPrCreateShellCommand("gt submit --no-interactive")).toBe(true)

    expect(isPrCreateShellCommand("gh pr list --state open")).toBe(false)
    expect(isPrCreateShellCommand("gh pr view 1788 --repo org/repo")).toBe(false)
    expect(isPrCreateShellCommand('python3 -c "re.search(r\'gh pr create\', cmd)"')).toBe(false)
    expect(isPrCreateShellCommand("grep 'gh pr create' src/parser.ts")).toBe(false)
  })

  test("extracts only PRs created in the session, ignoring gh pr list/view and prose links", () => {
    const messages = [
      {
        type: "user",
        text: "Please look at https://github.com/acme/repo/pull/100 for inspiration",
      },
      {
        type: "assistant",
        content: [
          {
            type: "text",
            text: "Checking existing PR https://github.com/acme/repo/pull/101 and https://github.com/acme/repo/pull/102",
          },
          {
            type: "tool",
            name: "shell",
            state: {
              status: "completed",
              input: { command: "gh pr list --repo acme/repo --json url" },
              content: [
                {
                  type: "text",
                  text: "https://github.com/acme/repo/pull/103\nhttps://github.com/acme/repo/pull/104",
                },
              ],
              metadata: { exit: 0 },
            },
          },
          {
            type: "tool",
            name: "shell",
            state: {
              status: "completed",
              input: { command: "gh pr view 105 --repo acme/repo" },
              content: [{ type: "text", text: "https://github.com/acme/repo/pull/105" }],
              metadata: { exit: 0 },
            },
          },
          {
            type: "tool",
            name: "shell",
            state: {
              status: "completed",
              input: { command: "gh pr create --repo acme/repo --title 'Fix bug'" },
              content: [{ type: "text", text: "https://github.com/acme/repo/pull/201\n" }],
              metadata: { exit: 0 },
            },
          },
          {
            type: "tool",
            name: "shell",
            state: {
              status: "completed",
              input: { command: "gh pr create --repo acme/repo --title 'Failed attempt'" },
              content: [{ type: "text", text: "already exists: https://github.com/acme/repo/pull/999" }],
              metadata: { exit: 1 },
            },
          },
          {
            type: "tool",
            name: "github_create_pull_request",
            state: {
              status: "completed",
              input: { title: "Second PR" },
              content: [{ type: "text", text: '{"html_url":"https://github.com/acme/repo/pull/202"}' }],
            },
          },
        ],
      },
      {
        type: "shell",
        command: "gh pr create --fill",
        output: "https://github.com/acme/other/pull/303\n",
      },
    ]

    expect(extractCreatedPrUrlsFromMessages(messages)).toEqual([
      "https://github.com/acme/repo/pull/201",
      "https://github.com/acme/repo/pull/202",
      "https://github.com/acme/other/pull/303",
    ])
  })
})
