import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { aggregatePrState, parsePrUrl, prRefKey, toPrInfo } from "./pr-parser"
import type { PrInfo, PrRef, RawGitHubPr, SessionPrQuery, SessionPrStatus } from "./types"

const execFileAsync = promisify(execFile)

export interface CommandResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

export interface CommandOptions {
  readonly cwd?: string
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export type CommandRunner = (cmd: string, args: readonly string[], options?: CommandOptions) => Promise<CommandResult>

export const defaultCommandRunner: CommandRunner = async (cmd, args, options) => {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, [...args], {
      cwd: options?.cwd,
      timeout: options?.timeoutMs ?? 12_000,
      maxBuffer: 4 * 1024 * 1024,
      signal: options?.signal,
    })
    return { ok: true, stdout, stderr }
  } catch (err) {
    const error = err as { stdout?: string; stderr?: string; message?: string }
    return {
      ok: false,
      stdout: typeof error.stdout === "string" ? error.stdout : "",
      stderr: typeof error.stderr === "string" ? error.stderr : (error.message ?? ""),
    }
  }
}

interface CacheEntry<T> {
  readonly value: T
  readonly expiresAt: number
}

export interface GitHubPrServiceOptions {
  readonly cacheTtlMs?: number
  readonly negativeCacheTtlMs?: number
  readonly graphqlBatchSize?: number
  readonly now?: () => number
}

const DEFAULT_BRANCHES = new Set(["main", "master", "develop", "dev", "trunk", "HEAD", ""])

const PR_FIELDS_GRAPHQL = `
  number
  title
  url
  state
  isDraft
  mergeable
  reviewDecision
  additions
  deletions
  headRefName
  updatedAt
  commits(last: 1) {
    nodes {
      commit {
        statusCheckRollup {
          state
          contexts(first: 50) {
            nodes {
              __typename
              ... on CheckRun {
                status
                conclusion
              }
              ... on StatusContext {
                state
              }
            }
          }
        }
      }
    }
  }
`

const BRANCH_PR_JSON_FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "isDraft",
  "mergeable",
  "reviewDecision",
  "additions",
  "deletions",
  "headRefName",
  "updatedAt",
  "statusCheckRollup",
].join(",")

export class GitHubPrService {
  private readonly runner: CommandRunner
  private readonly cacheTtlMs: number
  private readonly negativeCacheTtlMs: number
  private readonly graphqlBatchSize: number
  private readonly now: () => number
  private readonly prCache = new Map<string, CacheEntry<PrInfo | null>>()
  private readonly branchCache = new Map<string, CacheEntry<PrInfo | null>>()

  constructor(runner: CommandRunner = defaultCommandRunner, options: GitHubPrServiceOptions = {}) {
    this.runner = runner
    this.cacheTtlMs = options.cacheTtlMs ?? 45_000
    this.negativeCacheTtlMs = options.negativeCacheTtlMs ?? 30_000
    this.graphqlBatchSize = options.graphqlBatchSize ?? 20
    this.now = options.now ?? (() => Date.now())
  }

  clearCache(): void {
    this.prCache.clear()
    this.branchCache.clear()
  }

  async resolveSessions(
    queries: readonly SessionPrQuery[],
    options: { readonly includeBranchPr: boolean; readonly force?: boolean; readonly signal?: AbortSignal },
  ): Promise<Record<string, SessionPrStatus>> {
    if (options.force) {
      this.clearCache()
    }

    const uniqueRefs = new Map<string, PrRef>()
    const sessionRefs = new Map<string, string[]>()
    const uniqueDirs = new Set<string>()

    for (const q of queries) {
      const refKeys: string[] = []
      const seenForSession = new Set<string>()
      for (const url of q.prUrls) {
        const ref = parsePrUrl(url)
        if (!ref) continue
        const key = prRefKey(ref)
        if (!uniqueRefs.has(key)) uniqueRefs.set(key, ref)
        if (!seenForSession.has(key)) {
          seenForSession.add(key)
          refKeys.push(key)
        }
      }
      sessionRefs.set(q.sessionId, refKeys)
      if (options.includeBranchPr && q.directory) {
        uniqueDirs.add(q.directory)
      }
    }

    const [prMap, branchMap] = await Promise.all([
      this.fetchPrsByRefs([...uniqueRefs.values()], options.signal),
      options.includeBranchPr ? this.fetchBranchPrs([...uniqueDirs], options.signal) : Promise.resolve(new Map()),
    ])

    const results: Record<string, SessionPrStatus> = {}

    for (const q of queries) {
      const byKey = new Map<string, PrInfo>()

      for (const key of sessionRefs.get(q.sessionId) ?? []) {
        const info = prMap.get(key)
        if (info) byKey.set(key, info)
      }

      if (options.includeBranchPr && q.directory) {
        const branchPr = branchMap.get(q.directory)
        if (branchPr) {
          const key = prRefKey(branchPr)
          if (!byKey.has(key)) {
            byKey.set(key, branchPr)
          }
        }
      }

      const prs = [...byKey.values()].sort((a, b) => {
        if (a.updatedAt !== b.updatedAt) {
          return b.updatedAt.localeCompare(a.updatedAt)
        }
        return b.number - a.number
      })

      results[q.sessionId] = {
        sessionId: q.sessionId,
        aggregateState: aggregatePrState(prs),
        prs,
      }
    }

    return results
  }

  private async fetchPrsByRefs(refs: readonly PrRef[], signal?: AbortSignal): Promise<Map<string, PrInfo | null>> {
    const out = new Map<string, PrInfo | null>()
    const missing: PrRef[] = []
    const t = this.now()

    for (const ref of refs) {
      const key = prRefKey(ref)
      const cached = this.prCache.get(key)
      if (cached && cached.expiresAt > t) {
        out.set(key, cached.value)
      } else {
        missing.push(ref)
      }
    }

    for (let i = 0; i < missing.length; i += this.graphqlBatchSize) {
      const batch = missing.slice(i, i + this.graphqlBatchSize)
      const fetched = await this.fetchGraphqlBatch(batch, signal)
      const now = this.now()
      for (const ref of batch) {
        const key = prRefKey(ref)
        const value = fetched.get(key) ?? null
        out.set(key, value)
        this.prCache.set(key, {
          value,
          expiresAt: now + (value ? this.cacheTtlMs : this.negativeCacheTtlMs),
        })
      }
    }

    return out
  }

  private async fetchGraphqlBatch(refs: readonly PrRef[], signal?: AbortSignal): Promise<Map<string, PrInfo | null>> {
    const out = new Map<string, PrInfo | null>()
    if (refs.length === 0) return out

    const fields = refs
      .map(
        (ref, idx) =>
          `pr${idx}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { ${PR_FIELDS_GRAPHQL} } }`,
      )
      .join("\n")

    const query = `query { ${fields} }`
    const res = await this.runner("gh", ["api", "graphql", "-f", `query=${query}`], {
      timeoutMs: 15_000,
      signal,
    })

    if (!res.stdout.trim()) return out

    let parsed: { data?: Record<string, { pullRequest?: RawGitHubPr | null } | null> }
    try {
      parsed = JSON.parse(res.stdout) as { data?: Record<string, { pullRequest?: RawGitHubPr | null } | null> }
    } catch {
      return out
    }

    const data = parsed.data
    if (!data) return out

    for (let idx = 0; idx < refs.length; idx++) {
      const ref = refs[idx]
      const raw = data[`pr${idx}`]?.pullRequest
      if (!raw) {
        out.set(prRefKey(ref), null)
        continue
      }
      const info = toPrInfo({ ...raw, owner: ref.owner, repo: ref.repo })
      out.set(prRefKey(ref), info)
    }

    return out
  }

  private async fetchBranchPrs(
    directories: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, PrInfo | null>> {
    const out = new Map<string, PrInfo | null>()
    const t = this.now()
    const missing: string[] = []

    for (const dir of directories) {
      const cached = this.branchCache.get(dir)
      if (cached && cached.expiresAt > t) {
        out.set(dir, cached.value)
      } else {
        missing.push(dir)
      }
    }

    await Promise.all(
      missing.map(async (dir) => {
        const pr = await this.lookupBranchPr(dir, signal)
        out.set(dir, pr)
        this.branchCache.set(dir, {
          value: pr,
          expiresAt: this.now() + (pr ? this.cacheTtlMs : this.negativeCacheTtlMs),
        })
      }),
    )

    return out
  }

  private async lookupBranchPr(directory: string, signal?: AbortSignal): Promise<PrInfo | null> {
    const branchRes = await this.runner("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: directory,
      timeoutMs: 4_000,
      signal,
    })
    if (!branchRes.ok) return null
    const branch = branchRes.stdout.trim()
    if (DEFAULT_BRANCHES.has(branch)) return null

    const originHead = await this.runner("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
      cwd: directory,
      timeoutMs: 3_000,
      signal,
    })
    if (originHead.ok) {
      const defaultBranch = originHead.stdout.trim().replace(/^origin\//, "")
      if (defaultBranch && branch === defaultBranch) return null
    }

    const prRes = await this.runner(
      "gh",
      ["pr", "list", "--head", branch, "--state", "all", "--limit", "5", "--json", BRANCH_PR_JSON_FIELDS],
      { cwd: directory, timeoutMs: 12_000, signal },
    )
    if (!prRes.ok || !prRes.stdout.trim()) return null

    let rawList: RawGitHubPr[]
    try {
      rawList = JSON.parse(prRes.stdout) as RawGitHubPr[]
    } catch {
      return null
    }
    if (!Array.isArray(rawList) || rawList.length === 0) return null

    const infos = rawList.map(toPrInfo).filter((p): p is PrInfo => p !== null)
    if (infos.length === 0) return null

    const openPr = infos.find((p) => p.state !== "merged" && p.state !== "closed")
    if (openPr) return openPr

    infos.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return infos[0]
  }
}
