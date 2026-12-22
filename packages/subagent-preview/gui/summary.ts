import {
  formatToolSummary,
  SEPARATOR_LINE_RE,
  stripInlineMarkdown,
  type SubagentMessageAssistant,
  type SubagentMessageInfo,
} from "./subagents"

export interface SummaryModelRef {
  readonly providerID: string
  readonly id: string
}

export interface SummaryCatalogModel {
  readonly providerID: string
  readonly id: string
  readonly name?: string
  readonly enabled?: boolean
  readonly status?: string
  readonly capabilities?: {
    readonly input?: readonly string[]
    readonly output?: readonly string[]
  }
}

export interface CachedSummaryEntry {
  readonly text: string
  readonly anchor: string
  readonly updatedAt: number
}

const FAST_MODEL_PATTERNS: readonly RegExp[] = [
  /gemini.*hydrogen/i,
  /gemini.*argon/i,
  /gemini.*flash-lite/i,
  /gemini.*flash/i,
  /claude.*haiku/i,
  /gpt.*luna/i,
  /gpt.*nano/i,
  /gpt.*mini/i,
  /(?:^|[^a-z])(?:haiku|flash|lite|mini|nano|small|fast)(?:$|[^a-z])/i,
]

const MAX_TITLE_CHARS = 160
const MAX_AGENT_CHARS = 64
const MAX_USER_PROMPT_CHARS = 450
const MAX_RECENT_TOOLS = 8
const MAX_TOOLS_SECTION_CHARS = 600
const MAX_ASSISTANT_OUTPUT_CHARS = 1_800
const MAX_TOTAL_PROMPT_CHARS = 4_000
const MAX_SUMMARY_OUTPUT_CHARS = 140
const DEFAULT_MAX_CACHE_ENTRIES = 200

const NON_CHAT_MODEL_RE =
  /(?:^|[^a-z])(?:embeddings?|tts|whisper|audio|image|video|moderation|rerank(?:er)?|transcribe|realtime|speech)(?:$|[^a-z])/i

function isEligibleSummaryModel(model: SummaryCatalogModel): boolean {
  if (!model.providerID || !model.id) return false
  if (model.enabled === false) return false
  if (model.status && model.status !== "active") return false
  if (model.capabilities?.output && !model.capabilities.output.includes("text")) return false
  if (model.capabilities?.input && !model.capabilities.input.includes("text")) return false
  if (NON_CHAT_MODEL_RE.test(model.id) || (model.name && NON_CHAT_MODEL_RE.test(model.name))) {
    return false
  }
  return true
}

function isLatestAlias(id: string): boolean {
  return /-latest$/i.test(id)
}

function rankConcreteFirst(models: readonly SummaryCatalogModel[]): SummaryCatalogModel[] {
  // Prefer concrete model IDs over "-latest" aliases, which some providers reject on generate.text
  return [...models].sort((a, b) => {
    const aAlias = isLatestAlias(a.id) ? 1 : 0
    const bAlias = isLatestAlias(b.id) ? 1 : 0
    if (aAlias !== bAlias) return aAlias - bAlias
    return b.id.localeCompare(a.id)
  })
}

function matchFastPattern(models: readonly SummaryCatalogModel[]): SummaryModelRef | null {
  for (const pattern of FAST_MODEL_PATTERNS) {
    const hit = models.find((m) => pattern.test(m.id) || pattern.test(m.name ?? ""))
    if (hit) {
      return { providerID: hit.providerID, id: hit.id }
    }
  }
  return null
}

function pickBestFast(models: readonly SummaryCatalogModel[]): SummaryModelRef | null {
  const ranked = rankConcreteFirst(models)
  const concrete = ranked.filter((m) => !isLatestAlias(m.id))
  const concreteHit = matchFastPattern(concrete)
  if (concreteHit) return concreteHit

  const aliases = ranked.filter((m) => isLatestAlias(m.id))
  return matchFastPattern(aliases)
}

/**
 * Selects a fast, lightweight text model for finished subagent summaries.
 * Prefers a fast model on `preferredProviderID`, then any fast model globally,
 * then falls back to an eligible concrete text model.
 */
export function pickFastSummaryModel(
  catalog: readonly SummaryCatalogModel[],
  preferredProviderID?: string,
): SummaryModelRef | null {
  const eligible = catalog.filter(isEligibleSummaryModel)
  if (eligible.length === 0) return null

  const sameProvider = preferredProviderID
    ? eligible.filter((m) => m.providerID === preferredProviderID)
    : []

  if (sameProvider.length > 0) {
    const fastLocal = pickBestFast(sameProvider)
    if (fastLocal) return fastLocal
  }

  const fastGlobal = pickBestFast(eligible)
  if (fastGlobal) return fastGlobal

  const fallbackPool = sameProvider.length > 0 ? sameProvider : eligible
  const fallback = rankConcreteFirst(fallbackPool)[0]
  return { providerID: fallback.providerID, id: fallback.id }
}

function isAssistantMessage(msg: SubagentMessageInfo): msg is SubagentMessageAssistant {
  return msg.type === "assistant" && Array.isArray((msg as SubagentMessageAssistant).content)
}

function extractUserText(msg: SubagentMessageInfo): string | undefined {
  if (msg.type !== "user") return undefined
  const record = msg as { readonly text?: unknown; readonly content?: unknown }
  if (typeof record.text === "string" && record.text.trim().length > 0) {
    return record.text.trim()
  }
  if (Array.isArray(record.content)) {
    const parts: string[] = []
    for (const item of record.content) {
      if (
        item &&
        typeof item === "object" &&
        (item as { readonly type?: unknown }).type === "text" &&
        typeof (item as { readonly text?: unknown }).text === "string"
      ) {
        const trimmed = (item as { readonly text: string }).text.trim()
        if (trimmed) parts.push(trimmed)
      }
    }
    if (parts.length > 0) return parts.join("\n")
  }
  return undefined
}

/**
 * Produces a stable cache-invalidation anchor for a subagent's current messages.
 * Changes whenever a new assistant message or extra part arrives, and falls back
 * to `finishedAt` when assistant message IDs are missing.
 */
export function getSummaryAnchor(
  messages: readonly SubagentMessageInfo[],
  finishedAt?: number,
): string {
  let assistantCount = 0
  let totalToolCount = 0
  let lastAssistant: SubagentMessageAssistant | undefined
  let lastAnyId: string | undefined

  for (const msg of messages) {
    const rawId = (msg as { readonly id?: unknown }).id
    if (typeof rawId === "string" && rawId.trim().length > 0) {
      lastAnyId = rawId.trim()
    }
    if (isAssistantMessage(msg)) {
      assistantCount += 1
      lastAssistant = msg
      for (const part of msg.content) {
        if (part.type === "tool") totalToolCount += 1
      }
    }
  }

  let partCount = 0
  let textLen = 0
  let lastPartSig = ""

  if (lastAssistant) {
    partCount = lastAssistant.content.length
    for (const part of lastAssistant.content) {
      if (part.type === "text") {
        textLen += part.text.length
      }
    }
    const lastPart = lastAssistant.content[lastAssistant.content.length - 1]
    if (lastPart) {
      if (lastPart.type === "tool") {
        lastPartSig = `tool:${lastPart.id}:${lastPart.state.status}`
      } else if (lastPart.type === "text") {
        lastPartSig = `text:${lastPart.text.length}`
      } else {
        lastPartSig = `reasoning:${lastPart.text?.length ?? 0}`
      }
    }
  }

  const lastAssistantId =
    lastAssistant && typeof lastAssistant.id === "string" && lastAssistant.id.trim().length > 0
      ? lastAssistant.id.trim()
      : undefined

  const structural = `m${messages.length}:a${assistantCount}:p${partCount}:t${textLen}:u${totalToolCount}:${lastPartSig}`

  if (lastAssistantId) {
    return `id:${lastAssistantId}:${structural}`
  }

  if (typeof finishedAt === "number" && Number.isFinite(finishedAt)) {
    return `ts:${Math.floor(finishedAt)}:${structural}`
  }

  if (lastAnyId) {
    return `id:${lastAnyId}:${structural}`
  }

  return `ts:0:${structural}`
}

function truncateEnd(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function truncateHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const separator = "\n[...]\n"
  const available = Math.max(20, maxChars - separator.length)
  const headChars = Math.ceil(available * 0.58)
  const tailChars = Math.max(1, available - headChars)
  return `${text.slice(0, headChars).trimEnd()}${separator}${text.slice(-tailChars).trimStart()}`
}

const SUMMARY_DIRECTIVE_LINES = [
  "Summarize what this finished subagent accomplished or found.",
  "Write one concise plain-text sentence describing the concrete outcome, finding, or where it stopped.",
  "Keep it under 140 characters so it reads cleanly on a compact card.",
  "Output ONLY one plain-text sentence with no markdown, no bullets, no surrounding quotes, no leading labels like Summary: or Result:, and no em dashes.",
] as const

export function buildFinishedSummaryPrompt(input: {
  readonly title?: string
  readonly agent?: string
  readonly state: "done" | "interrupted"
  readonly messages: readonly SubagentMessageInfo[]
}): string | null {
  let firstUserPrompt: string | undefined
  let latestUserPrompt: string | undefined
  const toolSummaries: string[] = []
  let finalAssistantText = ""

  for (const msg of input.messages) {
    const userText = extractUserText(msg)
    if (userText) {
      if (!firstUserPrompt) firstUserPrompt = userText
      latestUserPrompt = userText
      continue
    }

    if (!isAssistantMessage(msg)) continue

    const textParts: string[] = []
    for (const part of msg.content) {
      if (part.type === "tool") {
        const base = formatToolSummary(part.name, part.state.input)
        const entry = part.state.status === "error" ? `${base} (error)` : base
        toolSummaries.push(entry)
      } else if (part.type === "text" && part.text.trim().length > 0) {
        textParts.push(part.text.trim())
      }
    }

    if (textParts.length > 0) {
      finalAssistantText = textParts.join("\n\n")
    }
  }

  if (!finalAssistantText && toolSummaries.length === 0) {
    return null
  }

  const sections: string[] = [SUMMARY_DIRECTIVE_LINES.join("\n")]

  const metaLines: string[] = []
  const cleanTitle = input.title?.replace(/\s+/g, " ").trim()
  if (cleanTitle) {
    metaLines.push(`Task: ${truncateEnd(cleanTitle, MAX_TITLE_CHARS)}`)
  }
  const cleanAgent = input.agent?.replace(/\s+/g, " ").trim()
  if (cleanAgent) {
    metaLines.push(`Agent: ${truncateEnd(cleanAgent, MAX_AGENT_CHARS)}`)
  }
  metaLines.push(`State: ${input.state}`)
  sections.push(metaLines.join("\n"))

  if (firstUserPrompt) {
    const combinedUser =
      latestUserPrompt && latestUserPrompt !== firstUserPrompt
        ? `${firstUserPrompt}\nFollow-up: ${latestUserPrompt}`
        : firstUserPrompt
    sections.push(`User prompt:\n${truncateHeadTail(combinedUser, MAX_USER_PROMPT_CHARS)}`)
  }

  if (toolSummaries.length > 0) {
    const recent = toolSummaries.slice(-MAX_RECENT_TOOLS)
    const toolTrail = truncateEnd(recent.map((tool) => `- ${tool}`).join("\n"), MAX_TOOLS_SECTION_CHARS)
    sections.push(`Recent tools:\n${toolTrail}`)
  }

  if (finalAssistantText) {
    const excerpt = truncateHeadTail(finalAssistantText, MAX_ASSISTANT_OUTPUT_CHARS)
    sections.push(`Final assistant output:\n${excerpt}`)
  }

  sections.push("One-sentence summary:")

  const prompt = sections.join("\n\n")
  if (prompt.length <= MAX_TOTAL_PROMPT_CHARS) {
    return prompt
  }
  return truncateHeadTail(prompt, MAX_TOTAL_PROMPT_CHARS)
}

const BARE_LABEL_LINE_RE = /^(?:summary|result|outcome|takeaway|tl;dr|tldr)\s*:?$/i
const LEADING_PREFIX_RE = /^(?:summary|result|outcome|takeaway|tl;dr|tldr)\s*:\s*/i
const LEADING_LIST_RE = /^(?:[-*+•](?:\s+(?:\[[ xX]\](?:\s+|$))?|$)|\d+[.)](?:\s+|$))/

function unwrapOuterQuotes(text: string): string {
  const pairs: readonly [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["\u201c", "\u201d"],
    ["\u2018", "\u2019"],
  ]
  for (const [open, close] of pairs) {
    if (text.length >= 2 && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, text.length - close.length)
      if (!inner.includes(open) && !inner.includes(close)) {
        return inner.trim()
      }
      return text
    }
  }
  return text
}

function truncateCleanly(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const limit = Math.max(1, maxChars - 1)
  const slice = text.slice(0, limit)
  const lastSpace = slice.lastIndexOf(" ")
  const cut =
    lastSpace >= Math.floor(limit * 0.6) && text[limit] !== " "
      ? slice.slice(0, lastSpace)
      : slice
  const cleaned = cut.replace(/[\s.,;:-]+$/, "").trimEnd()
  return `${cleaned || slice.trimEnd()}…`
}

export function parseFinishedSummary(raw: string): string | null {
  let text = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, " ").trim()
  if (!text) return null

  const fenceMatch = /^```(?:[a-zA-Z0-9_-]+)?\s*\n?([\s\S]*?)\n?```$/.exec(text)
  if (fenceMatch) {
    text = fenceMatch[1].trim()
  }

  if (
    (text.startsWith("{") && text.endsWith("}")) ||
    (text.startsWith("[") && text.endsWith("]"))
  ) {
    let parsedJson: unknown
    let isJson = false
    try {
      parsedJson = JSON.parse(text)
      isJson = true
    } catch {
      // Keep raw text when not valid JSON
    }
    if (isJson && parsedJson !== null && typeof parsedJson === "object") {
      if (Array.isArray(parsedJson)) return null
      const record = parsedJson as Record<string, unknown>
      const candidate =
        typeof record.summary === "string" && record.summary.trim().length > 0
          ? record.summary
          : typeof record.result === "string" && record.result.trim().length > 0
            ? record.result
            : typeof record.text === "string" && record.text.trim().length > 0
              ? record.text
              : null
      if (candidate === null) return null
      text = candidate.trim()
    }
  }

  const lines: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || SEPARATOR_LINE_RE.test(trimmed)) continue
    let cleanedLine = trimmed
      .replace(/^(?:>\s*)+/, "")
      .replace(/^#{1,6}(?:\s+|$)/, "")
      .replace(LEADING_LIST_RE, "")
      .trim()
    cleanedLine = stripInlineMarkdown(cleanedLine).trim()
    if (!cleanedLine || SEPARATOR_LINE_RE.test(cleanedLine)) continue
    lines.push(cleanedLine)
  }

  if (lines.length === 0) return null
  if (lines.length > 1 && BARE_LABEL_LINE_RE.test(lines[0])) {
    lines.shift()
  }

  text = lines.join(" ").replace(/\s+/g, " ").trim()

  for (let i = 0; i < 4; i += 1) {
    const prev = text
    text = unwrapOuterQuotes(text)
    text = text.replace(/^(?:>\s*)+/, "").replace(/^#{1,6}(?:\s+|$)/, "").trim()
    text = text.replace(LEADING_PREFIX_RE, "").trim()
    text = text.replace(LEADING_LIST_RE, "").trim()
    text = stripInlineMarkdown(text).trim()
    if (text === prev) break
  }

  text = text
    .replace(/^\s*\u2014+\s*|\s*\u2014+\s*$/g, "")
    .replace(/\s*\u2014\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim()

  if (!text || SEPARATOR_LINE_RE.test(text)) return null

  return truncateCleanly(text, MAX_SUMMARY_OUTPUT_CHARS)
}

export function pruneSummaryCache(
  cache: Readonly<Record<string, CachedSummaryEntry>>,
  maxEntries = DEFAULT_MAX_CACHE_ENTRIES,
): Record<string, CachedSummaryEntry> {
  const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MAX_CACHE_ENTRIES
  if (limit === 0) return {}

  const entries = Object.entries(cache)
  if (entries.length <= limit) {
    return { ...cache }
  }

  entries.sort((a, b) => {
    const timeDiff = b[1].updatedAt - a[1].updatedAt
    if (timeDiff !== 0) return timeDiff
    return a[0].localeCompare(b[0])
  })

  const pruned: Record<string, CachedSummaryEntry> = {}
  for (const [key, entry] of entries.slice(0, limit)) {
    pruned[key] = entry
  }
  return pruned
}

export interface ActivePreviewSurfaceInput {
  readonly routed?: { readonly serverId: string; readonly sessionId: string } | null
  readonly panelVisible: boolean
  readonly lastPopover?: {
    readonly serverId: string
    readonly sessionId: string
    readonly renderedAt: number
  } | null
  readonly now: number
  readonly popoverActiveWindowMs: number
}

export function resolveActivePreviewRoot(
  input: ActivePreviewSurfaceInput,
): { readonly serverId: string; readonly sessionId: string } | undefined {
  const { routed, panelVisible, lastPopover, now, popoverActiveWindowMs } = input
  if (!routed) return undefined
  if (panelVisible) {
    return { serverId: routed.serverId, sessionId: routed.sessionId }
  }
  if (
    lastPopover &&
    lastPopover.serverId === routed.serverId &&
    lastPopover.sessionId === routed.sessionId &&
    now - lastPopover.renderedAt < popoverActiveWindowMs
  ) {
    return { serverId: routed.serverId, sessionId: routed.sessionId }
  }
  return undefined
}

export interface SummaryQueueJob {
  readonly serverId: string
  readonly sessionId: string
  readonly directory?: string
  readonly anchor: string
  readonly finishedAt?: number
  readonly title?: string
  readonly agent?: string
  readonly state: "done" | "interrupted"
  readonly preferredProviderID?: string
}

export interface SummaryQueueTaskHandle {
  cancel(): void
}

export interface SummaryQueueOptions {
  readonly maxConcurrent?: number
  readonly maxAttempted?: number
  readonly maxVisibilityFailures?: number
  readonly isEligible: (job: SummaryQueueJob) => boolean
  readonly canPersist?: (job: SummaryQueueJob) => boolean
  readonly confirmVisible?: (job: SummaryQueueJob) => Promise<boolean>
  readonly hasCachedSummary: (job: SummaryQueueJob) => boolean
  readonly getMessages: (job: SummaryQueueJob) => readonly SubagentMessageInfo[] | undefined
  readonly getPreferredProviderId?: (job: SummaryQueueJob) => string | undefined
  readonly loadCatalog: (job: SummaryQueueJob) => Promise<readonly SummaryCatalogModel[]>
  readonly generate: (
    job: SummaryQueueJob,
    model: SummaryModelRef,
    prompt: string,
  ) => Promise<string | null | undefined>
  readonly onSummary: (job: SummaryQueueJob, text: string) => void
  readonly spawn?: (fn: () => Promise<void>) => SummaryQueueTaskHandle
}

export interface SummaryQueue {
  enqueue(job: SummaryQueueJob): boolean
  drain(): void
  clearPending(): void
  resetVisibilityFailures(): void
  removeSession(
    serverId: string,
    sessionId: string,
    options?: { readonly clearAttempted?: boolean },
  ): void
  dispose(): void
  readonly pendingCount: number
  readonly inflightCount: number
}

interface QueuedSummaryEntry {
  readonly dedupKey: string
  readonly job: SummaryQueueJob
}

const DEFAULT_MAX_CONCURRENT_SUMMARIES = 2
const DEFAULT_MAX_ATTEMPTED_SUMMARIES = 500
const DEFAULT_MAX_VISIBILITY_FAILURES = 2

function summaryDedupKey(job: Pick<SummaryQueueJob, "serverId" | "sessionId" | "anchor">): string {
  return `${job.serverId}\n${job.sessionId}\n${job.anchor}`
}

export function createSummaryQueue(options: SummaryQueueOptions): SummaryQueue {
  const maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_SUMMARIES))
  const maxAttempted = Math.max(1, Math.floor(options.maxAttempted ?? DEFAULT_MAX_ATTEMPTED_SUMMARIES))
  const maxVisibilityFailures = Math.max(
    1,
    Math.floor(options.maxVisibilityFailures ?? DEFAULT_MAX_VISIBILITY_FAILURES),
  )

  const inflight = new Set<string>()
  const attempted = new Set<string>()
  const visibilityFailures = new Map<string, number>()
  const queued = new Set<string>()
  const pending: QueuedSummaryEntry[] = []
  const activeHandles = new Set<SummaryQueueTaskHandle>()

  let disposed = false

  function recordAttempted(dedupKey: string): void {
    visibilityFailures.delete(dedupKey)
    if (attempted.has(dedupKey)) return
    if (attempted.size >= maxAttempted) {
      const oldest = attempted.values().next().value
      if (oldest !== undefined) {
        attempted.delete(oldest)
      }
    }
    attempted.add(dedupKey)
  }

  function recordVisibilityFailure(dedupKey: string): boolean {
    const next = (visibilityFailures.get(dedupKey) ?? 0) + 1
    if (next >= maxVisibilityFailures) {
      visibilityFailures.delete(dedupKey)
      return true
    }
    if (visibilityFailures.has(dedupKey)) {
      visibilityFailures.delete(dedupKey)
    } else if (visibilityFailures.size >= maxAttempted) {
      const oldest = visibilityFailures.keys().next().value
      if (oldest !== undefined) {
        visibilityFailures.delete(oldest)
      }
    }
    visibilityFailures.set(dedupKey, next)
    return false
  }

  function resetVisibilityFailures(): void {
    visibilityFailures.clear()
  }

  function clearPending(): void {
    pending.length = 0
    queued.clear()
  }

  function removeSession(
    serverId: string,
    sessionId: string,
    opts?: { readonly clearAttempted?: boolean },
  ): void {
    const prefix = `${serverId}\n${sessionId}\n`
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      if (pending[i].dedupKey.startsWith(prefix)) {
        queued.delete(pending[i].dedupKey)
        pending.splice(i, 1)
      }
    }
    if (opts?.clearAttempted) {
      for (const key of attempted) {
        if (key.startsWith(prefix)) {
          attempted.delete(key)
        }
      }
      for (const key of visibilityFailures.keys()) {
        if (key.startsWith(prefix)) {
          visibilityFailures.delete(key)
        }
      }
    }
  }

  function runJob(dedupKey: string, job: SummaryQueueJob): void {
    inflight.add(dedupKey)
    let handle: SummaryQueueTaskHandle | undefined
    let finished = false

    const execute = async (): Promise<void> => {
      let markAttempted = false
      try {
        if (disposed || !options.isEligible(job) || options.hasCachedSummary(job)) {
          return
        }

        if (options.confirmVisible) {
          const visibleAtStart = await options.confirmVisible(job)
          if (disposed || options.hasCachedSummary(job)) {
            return
          }
          if (!visibleAtStart) {
            if (recordVisibilityFailure(dedupKey)) {
              markAttempted = true
            }
            return
          }
          if (!options.isEligible(job)) {
            return
          }
        }

        const messages = options.getMessages(job)
        if (!messages || messages.length === 0) {
          return
        }

        const prompt = buildFinishedSummaryPrompt({
          title: job.title,
          agent: job.agent,
          state: job.state,
          messages,
        })
        if (!prompt) {
          markAttempted = true
          return
        }

        const catalog = await options.loadCatalog(job)

        // Revalidate eligibility and live surface visibility after catalog load and before generating.
        if (disposed || !options.isEligible(job) || options.hasCachedSummary(job)) {
          return
        }
        if (options.confirmVisible) {
          const visibleBeforeGenerate = await options.confirmVisible(job)
          if (disposed || options.hasCachedSummary(job)) {
            return
          }
          if (!visibleBeforeGenerate) {
            if (recordVisibilityFailure(dedupKey)) {
              markAttempted = true
            }
            return
          }
          if (!options.isEligible(job)) {
            return
          }
        }

        visibilityFailures.delete(dedupKey)

        const preferredProviderID =
          options.getPreferredProviderId?.(job) ?? job.preferredProviderID
        const target = pickFastSummaryModel(catalog, preferredProviderID)
        if (!target) {
          markAttempted = true
          return
        }

        const rawText = await options.generate(job, target, prompt)
        if (disposed) {
          return
        }

        // Validate session state and anchor independently of surface visibility so already-generated
        // summaries are cached and recorded even if the user closed the preview mid-request.
        const canSave = options.canPersist ? options.canPersist(job) : options.isEligible(job)
        if (!canSave || options.hasCachedSummary(job)) {
          return
        }

        const parsed = typeof rawText === "string" ? parseFinishedSummary(rawText) : null
        if (!parsed) {
          markAttempted = true
          return
        }

        markAttempted = true
        options.onSummary(job, parsed)
      } catch {
        // Fail silently back to deterministic fallback; mark attempted to prevent retry loops.
        markAttempted = true
      } finally {
        finished = true
        if (markAttempted) {
          recordAttempted(dedupKey)
        }
        inflight.delete(dedupKey)
        if (handle) {
          activeHandles.delete(handle)
        }
        if (!disposed) {
          drain()
        }
      }
    }

    if (options.spawn) {
      handle = options.spawn(execute)
      if (!finished) {
        activeHandles.add(handle)
      }
    } else {
      void execute()
    }
  }

  function drain(): void {
    if (disposed) return
    while (inflight.size < maxConcurrent && pending.length > 0) {
      const next = pending.shift()!
      queued.delete(next.dedupKey)
      if (inflight.has(next.dedupKey) || attempted.has(next.dedupKey)) {
        continue
      }
      if (options.hasCachedSummary(next.job) || !options.isEligible(next.job)) {
        continue
      }
      runJob(next.dedupKey, next.job)
    }
  }

  function enqueue(job: SummaryQueueJob): boolean {
    if (disposed) return false
    if (options.hasCachedSummary(job) || !options.isEligible(job)) {
      return false
    }
    const dedupKey = summaryDedupKey(job)
    if (inflight.has(dedupKey) || queued.has(dedupKey) || attempted.has(dedupKey)) {
      return false
    }
    queued.add(dedupKey)
    pending.push({ dedupKey, job })
    drain()
    return true
  }

  function dispose(): void {
    disposed = true
    clearPending()
    inflight.clear()
    visibilityFailures.clear()
    for (const handle of activeHandles) {
      handle.cancel()
    }
    activeHandles.clear()
  }

  return {
    enqueue,
    drain,
    clearPending,
    resetVisibilityFailures,
    removeSession,
    dispose,
    get pendingCount() {
      return pending.length
    },
    get inflightCount() {
      return inflight.size
    },
  }
}
