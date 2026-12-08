import type { PrInfo, PrRef, PrState, RawGitHubPr, RawStatusCheckNode } from "./types"

const PR_URL_REGEX = /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)(?=$|[/#?)\s"'`.,;:>\]}])/g
const SAFE_SEGMENT = /^[A-Za-z0-9_.-]+$/

const FAILING_CONCLUSIONS = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
])

const PENDING_STATUSES = new Set([
  "PENDING",
  "IN_PROGRESS",
  "QUEUED",
  "EXPECTED",
  "WAITING",
  "REQUESTED",
])

const STATE_PRIORITY: Record<PrState, number> = {
  failing: 0,
  pending: 1,
  open: 2,
  draft: 3,
  merged: 4,
  closed: 5,
}

export function prRefKey(ref: PrRef): string {
  return `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}#${ref.number}`
}

export function prRefToUrl(ref: PrRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`
}

export function parsePrUrl(url: string): PrRef | null {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)(?:[/?#].*)?$/.exec(
    url.trim(),
  )
  if (!match) return null
  const [, owner, repo, numStr] = match
  if (!SAFE_SEGMENT.test(owner) || !SAFE_SEGMENT.test(repo)) return null
  const number = Number.parseInt(numStr, 10)
  if (!Number.isSafeInteger(number) || number <= 0) return null
  return { owner, repo, number }
}

export function extractPrRefsFromText(text: string): PrRef[] {
  const seen = new Set<string>()
  const refs: PrRef[] = []
  PR_URL_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PR_URL_REGEX.exec(text)) !== null) {
    const [, owner, repo, numStr] = match
    const number = Number.parseInt(numStr, 10)
    if (!Number.isSafeInteger(number) || number <= 0) continue
    const ref: PrRef = { owner, repo, number }
    const key = prRefKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    refs.push(ref)
  }
  return refs
}

export function extractPrUrlsFromUnknown(value: unknown, maxUrls = 40): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }]

  while (stack.length > 0 && urls.length < maxUrls) {
    const current = stack.pop()
    if (!current || current.depth > 12) continue
    const { node, depth } = current

    if (typeof node === "string") {
      if (!node.includes("github.com/") || !node.includes("/pull/")) continue
      for (const ref of extractPrRefsFromText(node)) {
        const key = prRefKey(ref)
        if (seen.has(key)) continue
        seen.add(key)
        urls.push(prRefToUrl(ref))
        if (urls.length >= maxUrls) break
      }
      continue
    }

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        stack.push({ node: node[i], depth: depth + 1 })
      }
      continue
    }

    if (node && typeof node === "object") {
      const values = Object.values(node as Record<string, unknown>)
      for (let i = values.length - 1; i >= 0; i--) {
        stack.push({ node: values[i], depth: depth + 1 })
      }
    }
  }

  return urls
}

function extractCheckSummary(raw: RawGitHubPr): {
  readonly rollupState: string | null
  readonly checks: readonly RawStatusCheckNode[]
} {
  const rollup = raw.statusCheckRollup
  if (Array.isArray(rollup)) {
    return { rollupState: null, checks: rollup }
  }
  if (rollup && typeof rollup === "object" && !Array.isArray(rollup)) {
    const obj = rollup as {
      readonly state?: string | null
      readonly contexts?: { readonly nodes?: readonly (RawStatusCheckNode | null)[] }
    }
    const nodes = obj.contexts?.nodes?.filter((n): n is RawStatusCheckNode => n != null) ?? []
    return { rollupState: obj.state ?? null, checks: nodes }
  }
  const commitRollup = raw.commits?.nodes?.[0]?.commit?.statusCheckRollup
  if (commitRollup) {
    const nodes = commitRollup.contexts?.nodes?.filter((n): n is RawStatusCheckNode => n != null) ?? []
    return { rollupState: commitRollup.state ?? null, checks: nodes }
  }
  return { rollupState: null, checks: [] }
}

export function classifyPrState(raw: RawGitHubPr): { readonly state: PrState; readonly statusLabel: string } {
  const upperState = raw.state.toUpperCase()
  if (upperState === "MERGED") {
    return { state: "merged", statusLabel: "Merged" }
  }
  if (upperState === "CLOSED") {
    return { state: "closed", statusLabel: "Closed" }
  }
  if (raw.isDraft) {
    return { state: "draft", statusLabel: "Draft" }
  }

  const { rollupState, checks } = extractCheckSummary(raw)

  let hasFailing = false
  let hasPending = false

  for (const check of checks) {
    const conclusion = check.conclusion?.toUpperCase()
    const status = check.status?.toUpperCase()
    const state = check.state?.toUpperCase()

    if ((conclusion && FAILING_CONCLUSIONS.has(conclusion)) || (state && FAILING_CONCLUSIONS.has(state))) {
      hasFailing = true
    } else if (
      (status && PENDING_STATUSES.has(status)) ||
      (state && PENDING_STATUSES.has(state)) ||
      (status && status !== "COMPLETED" && !conclusion)
    ) {
      hasPending = true
    }
  }

  if (!hasFailing && checks.length === 0 && rollupState) {
    const upperRollup = rollupState.toUpperCase()
    if (FAILING_CONCLUSIONS.has(upperRollup)) hasFailing = true
    else if (PENDING_STATUSES.has(upperRollup)) hasPending = true
  }

  if (hasFailing) {
    return { state: "failing", statusLabel: "Checks failing" }
  }
  if (raw.mergeable?.toUpperCase() === "CONFLICTING") {
    return { state: "failing", statusLabel: "Conflicts" }
  }
  if (raw.reviewDecision?.toUpperCase() === "CHANGES_REQUESTED") {
    return { state: "failing", statusLabel: "Changes requested" }
  }
  if (hasPending) {
    return { state: "pending", statusLabel: "Checks running" }
  }
  if (raw.reviewDecision?.toUpperCase() === "APPROVED") {
    return { state: "open", statusLabel: "Approved" }
  }
  return { state: "open", statusLabel: "Open" }
}

export function toPrInfo(raw: RawGitHubPr): PrInfo | null {
  const parsed = parsePrUrl(raw.url)
  const owner = raw.owner ?? parsed?.owner
  const repo = raw.repo ?? parsed?.repo
  if (!owner || !repo) return null

  const { state, statusLabel } = classifyPrState(raw)
  return {
    owner,
    repo,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    state,
    statusLabel,
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    headBranch: raw.headRefName ?? "",
    updatedAt: raw.updatedAt ?? "",
  }
}

export function aggregatePrState(prs: readonly Pick<PrInfo, "state">[]): PrState | null {
  if (prs.length === 0) return null
  let best: PrState = prs[0].state
  for (let i = 1; i < prs.length; i++) {
    const candidate = prs[i].state
    if (STATE_PRIORITY[candidate] < STATE_PRIORITY[best]) {
      best = candidate
    }
  }
  return best
}

export function extractSessionIdFromHref(href: string | null): string | null {
  if (!href) return null
  const match = /\/session\/([^/?#]+)/.exec(href)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

const PR_CREATE_SHELL_REGEX =
  /(?:^|[\n;&|(])\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+)*(?:gh\s+pr\s+create\b|gh\s+api\b[^\n;|&]*\/pulls\b[^\n;|&]*(?:-X\s*POST|--method[=\s]+POST|-f\b|-F\b)|gt\s+(?:submit|ss)\b|hub\s+pull-request\b)/

const PR_CREATE_TOOL_NAME_REGEX =
  /(?:^|[_.:/-])(?:create[_-]?pull[_-]?request|createPullRequest|create[_-]?pr|open[_-]?pull[_-]?request)$/i

const PR_CREATE_CODE_REGEX = /\.(?:create_pull_request|createPullRequest|create_pr)\s*\(/

export function isPrCreateShellCommand(command: string): boolean {
  return PR_CREATE_SHELL_REGEX.test(command)
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function isSuccessfulToolState(state: Record<string, unknown>): boolean {
  const status = typeof state.status === "string" ? state.status.toLowerCase() : null
  if (status && status !== "completed" && status !== "success" && status !== "succeeded") {
    return false
  }
  const meta = getRecord(state.metadata)
  if (meta && typeof meta.exit === "number" && meta.exit !== 0) {
    return false
  }
  return true
}

/**
 * Extracts GitHub PR URLs that were created during a session (e.g., via `gh pr create`,
 * `gt submit`, or a GitHub MCP `create_pull_request` tool call), ignoring PRs merely
 * viewed, listed, or discussed in prose.
 */
export function extractCreatedPrUrlsFromMessages(messages: unknown, maxUrls = 40): string[] {
  if (!Array.isArray(messages)) return []

  const seen = new Set<string>()
  const urls: string[] = []

  const collectFrom = (payload: unknown) => {
    for (const url of extractPrUrlsFromUnknown(payload, maxUrls)) {
      const ref = parsePrUrl(url)
      if (!ref) continue
      const key = prRefKey(ref)
      if (seen.has(key)) continue
      seen.add(key)
      urls.push(prRefToUrl(ref))
      if (urls.length >= maxUrls) break
    }
  }

  for (const rawMsg of messages) {
    if (urls.length >= maxUrls) break
    const msg = getRecord(rawMsg)
    if (!msg) continue

    // Direct shell message (user `!gh pr create ...`)
    if (msg.type === "shell" && typeof msg.command === "string" && isPrCreateShellCommand(msg.command)) {
      if (typeof msg.exit === "number" && msg.exit !== 0) continue
      collectFrom(msg.output ?? msg.content ?? msg.text)
      continue
    }

    const blocks = Array.isArray(msg.content) ? msg.content : Array.isArray(msg.parts) ? msg.parts : null
    if (!blocks) continue

    for (const rawBlock of blocks) {
      if (urls.length >= maxUrls) break
      const block = getRecord(rawBlock)
      if (!block || block.type !== "tool") continue

      const toolName =
        typeof block.name === "string"
          ? block.name
          : typeof block.tool === "string"
            ? block.tool
            : ""
      const state = getRecord(block.state)
      if (!state || !isSuccessfulToolState(state)) continue

      const input = getRecord(state.input)
      const output = state.content ?? state.output

      if (toolName === "shell" || toolName === "bash") {
        const command = typeof input?.command === "string" ? input.command : ""
        if (isPrCreateShellCommand(command)) {
          collectFrom(output)
        }
        continue
      }

      if (PR_CREATE_TOOL_NAME_REGEX.test(toolName)) {
        collectFrom(output)
        continue
      }

      if (toolName === "execute") {
        const code = typeof input?.code === "string" ? input.code : ""
        if (PR_CREATE_CODE_REGEX.test(code)) {
          collectFrom(output)
        }
      }
    }
  }

  return urls
}
