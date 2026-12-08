import { describe, expect, test } from "bun:test"
import { GitHubPrService, type CommandResult, type CommandRunner } from "../src/github"

function makeRunner(handler: (cmd: string, args: readonly string[], cwd?: string) => CommandResult): CommandRunner {
  return async (cmd, args, opts) => handler(cmd, args, opts?.cwd)
}

describe("GitHubPrService", () => {
  test("batches PR URLs across repositories into a single GraphQL call and caches results", async () => {
    let graphqlCalls = 0
    const runner = makeRunner((cmd, args) => {
      if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
        graphqlCalls++
        return {
          ok: true,
          stdout: JSON.stringify({
            data: {
              pr0: {
                pullRequest: {
                  number: 12,
                  title: "Add sidebar PR badge",
                  url: "https://github.com/acme/one/pull/12",
                  state: "MERGED",
                  isDraft: false,
                  mergeable: "UNKNOWN",
                  reviewDecision: "APPROVED",
                  additions: 120,
                  deletions: 14,
                  headRefName: "feat/badge",
                  updatedAt: "2026-12-02T10:00:00Z",
                  commits: { nodes: [] },
                },
              },
              pr1: {
                pullRequest: {
                  number: 44,
                  title: "Fix flaky worker",
                  url: "https://github.com/acme/two/pull/44",
                  state: "OPEN",
                  isDraft: false,
                  mergeable: "MERGEABLE",
                  reviewDecision: null,
                  additions: 8,
                  deletions: 2,
                  headRefName: "fix/worker",
                  updatedAt: "2026-12-02T11:00:00Z",
                  commits: {
                    nodes: [
                      {
                        commit: {
                          statusCheckRollup: {
                            state: "FAILURE",
                            contexts: { nodes: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
          stderr: "",
        }
      }
      return { ok: false, stdout: "", stderr: "unexpected" }
    })

    const svc = new GitHubPrService(runner, { cacheTtlMs: 60_000 })
    const res1 = await svc.resolveSessions(
      [
        {
          sessionId: "ses_1",
          prUrls: ["https://github.com/acme/one/pull/12", "https://github.com/acme/two/pull/44"],
        },
      ],
      { includeBranchPr: false },
    )

    expect(graphqlCalls).toBe(1)
    expect(res1.ses_1.aggregateState).toBe("failing")
    expect(res1.ses_1.prs).toHaveLength(2)
    expect(res1.ses_1.prs[0].number).toBe(44) // newest updatedAt first
    expect(res1.ses_1.prs[0].state).toBe("failing")
    expect(res1.ses_1.prs[1].number).toBe(12)
    expect(res1.ses_1.prs[1].state).toBe("merged")

    // Second call hits cache without another GraphQL call
    const res2 = await svc.resolveSessions(
      [
        {
          sessionId: "ses_1",
          prUrls: ["https://github.com/acme/one/pull/12", "https://github.com/acme/two/pull/44"],
        },
      ],
      { includeBranchPr: false },
    )
    expect(graphqlCalls).toBe(1)
    expect(res2.ses_1.prs).toHaveLength(2)
  })

  test("resolves current branch PR and skips default branches", async () => {
    const calls: string[] = []
    const runner = makeRunner((cmd, args, cwd) => {
      calls.push(`${cmd} ${args.join(" ")} @${cwd ?? ""}`)
      if (cmd === "git" && args.includes("rev-parse")) {
        if (cwd === "/repos/on-main") return { ok: true, stdout: "main\n", stderr: "" }
        if (cwd === "/repos/on-develop") return { ok: true, stdout: "develop\n", stderr: "" }
        return { ok: true, stdout: "feat/retry\n", stderr: "" }
      }
      if (cmd === "git" && args.includes("symbolic-ref")) {
        return { ok: false, stdout: "", stderr: "" }
      }
      if (cmd === "gh" && args[0] === "pr" && args[1] === "list") {
        return {
          ok: true,
          stdout: JSON.stringify([
            {
              number: 77,
              title: "Retry on timeout",
              url: "https://github.com/acme/core/pull/77",
              state: "MERGED",
              isDraft: false,
              mergeable: "UNKNOWN",
              reviewDecision: "APPROVED",
              additions: 45,
              deletions: 12,
              headRefName: "feat/retry",
              updatedAt: "2026-12-02T09:00:00Z",
              statusCheckRollup: [],
            },
          ]),
          stderr: "",
        }
      }
      return { ok: false, stdout: "", stderr: "" }
    })

    const svc = new GitHubPrService(runner, { cacheTtlMs: 60_000 })
    const res = await svc.resolveSessions(
      [
        { sessionId: "ses_main", directory: "/repos/on-main", prUrls: [] },
        { sessionId: "ses_develop", directory: "/repos/on-develop", prUrls: [] },
        { sessionId: "ses_feat", directory: "/repos/on-feat", prUrls: [] },
      ],
      { includeBranchPr: true },
    )

    expect(res.ses_main).toEqual({ sessionId: "ses_main", aggregateState: null, prs: [] })
    expect(res.ses_develop).toEqual({ sessionId: "ses_develop", aggregateState: null, prs: [] })
    expect(res.ses_feat.aggregateState).toBe("merged")
    expect(res.ses_feat.prs).toHaveLength(1)
    expect(res.ses_feat.prs[0].owner).toBe("acme")
    expect(res.ses_feat.prs[0].repo).toBe("core")
    expect(calls.filter((c) => c.startsWith("gh pr list"))).toHaveLength(1)
  })

  test("degrades gracefully when gh is unavailable", async () => {
    const runner = makeRunner(() => ({ ok: false, stdout: "", stderr: "gh: not logged in" }))
    const svc = new GitHubPrService(runner)
    const res = await svc.resolveSessions(
      [{ sessionId: "ses_err", directory: "/repos/x", prUrls: ["https://github.com/acme/x/pull/1"] }],
      { includeBranchPr: true },
    )
    expect(res.ses_err).toEqual({ sessionId: "ses_err", aggregateState: null, prs: [] })
  })
})
