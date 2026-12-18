export type SubagentState = "running" | "done" | "failed" | "interrupted"
export const SUBAGENT_SORTS = ["newest", "oldest", "status", "duration"] as const
export type SubagentSort = (typeof SUBAGENT_SORTS)[number]

export type ComposerPillTone = "success" | "warning" | "danger" | "accent"

export interface BackgroundTask {
  readonly id: string
  readonly type: string
  readonly label?: string
  readonly agent?: string
}

export interface SubagentModelRef {
  readonly id?: string
  readonly modelID?: string
  readonly providerID?: string
  readonly variant?: string
}

export interface SubagentSessionInfo {
  readonly id: string
  readonly parentID?: string
  readonly title?: string
  readonly agent?: string
  readonly model?: SubagentModelRef
  readonly outcome?: "succeeded" | "failed" | "interrupted"
  readonly time?: {
    readonly created: number
    readonly updated: number
    readonly busy?: number
    readonly idle?: number
    readonly archived?: number
  }
}

export type SubagentToolState =
  | { readonly status: "streaming"; readonly input?: unknown }
  | { readonly status: "running"; readonly input?: unknown }
  | { readonly status: "completed"; readonly input?: unknown }
  | { readonly status: "error"; readonly input?: unknown; readonly error?: { readonly message?: string } }

export interface SubagentMessageAssistantTool {
  readonly type: "tool"
  readonly id: string
  readonly name: string
  readonly state: SubagentToolState
}

export interface SubagentMessageAssistantText {
  readonly type: "text"
  readonly text: string
}

export interface SubagentMessageAssistantReasoning {
  readonly type: "reasoning"
  readonly text?: string
}

export type SubagentMessageAssistantPart =
  | SubagentMessageAssistantTool
  | SubagentMessageAssistantText
  | SubagentMessageAssistantReasoning

export interface SubagentMessageAssistant {
  readonly id?: string
  readonly type: "assistant"
  readonly agent?: string
  readonly model?: SubagentModelRef
  readonly content: readonly SubagentMessageAssistantPart[]
  readonly error?: { readonly message?: string }
}

export type SubagentMessageInfo =
  | SubagentMessageAssistant
  | { readonly type: string }

export interface SubagentToolEntry {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly status: "running" | "completed" | "error"
}

export interface SubagentPreview {
  readonly currentActivity: string
  readonly recentTools: readonly SubagentToolEntry[]
  readonly latestText?: string
  readonly error?: string
  readonly toolCount: number
}

export interface SubagentItem {
  readonly id: string
  readonly title: string
  readonly agent?: string
  readonly model?: string
  readonly providerId?: string
  readonly state: SubagentState
  readonly depth: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly preview: SubagentPreview
}

export interface SubagentDataSource {
  family(sessionId: string): readonly string[]
  list(): readonly SubagentSessionInfo[]
  get(sessionId: string): SubagentSessionInfo | undefined
  status(sessionId: string): "idle" | "running"
  messages(sessionId: string): readonly SubagentMessageInfo[]
}

export interface CollectSubagentsInput {
  readonly rootSessionId: string
  readonly background: readonly BackgroundTask[]
  readonly source: SubagentDataSource
  readonly includeCompleted: boolean
  readonly sort?: SubagentSort
  readonly now?: number
}

export interface PillSummaryOptions {
  readonly enabled: boolean
  readonly showWhenSingle: boolean
}

export interface PillSummary {
  readonly label: string
  readonly title: string
  readonly tone?: ComposerPillTone
  readonly runningCount: number
  readonly failedCount: number
  readonly interruptedCount: number
  readonly doneCount: number
  readonly totalCount: number
}

export function isSubagentSort(value: unknown): value is SubagentSort {
  return (
    value === "newest" ||
    value === "oldest" ||
    value === "status" ||
    value === "duration"
  )
}

export function computeElapsedMs(
  item: Pick<SubagentItem, "state" | "startedAt" | "finishedAt">,
  now: number,
): number {
  if (item.startedAt == null) return 0
  const end = item.state === "running" ? now : (item.finishedAt ?? now)
  return Math.max(0, end - item.startedAt)
}

const MAX_RECENT_TOOLS = 4
const MAX_TEXT_LINES = 6
const MAX_TEXT_CHARS = 480
const MAX_SUMMARY_CHARS = 72
const MAX_ACTIVITY_CHARS = 96

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

function shortenPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "")
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length <= 2) return normalized
  return segments.slice(-2).join("/")
}

function firstLine(value: string): string {
  return value.split(/\r?\n/, 1)[0]?.trim() ?? ""
}

function stringField(input: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = input[key]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return undefined
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
}

export function formatToolSummary(name: string, rawInput: unknown): string {
  if (!rawInput || typeof rawInput !== "object") return name
  const input = rawInput as Record<string, unknown>

  const cmd = stringField(input, ["command", "cmd"])
  if (cmd) return truncate(`${name}: ${firstLine(cmd)}`, MAX_SUMMARY_CHARS)

  const path = stringField(input, ["path", "filePath", "file_path", "file"])
  if (path) return truncate(`${name} ${shortenPath(path)}`, MAX_SUMMARY_CHARS)

  const pattern = stringField(input, ["pattern"])
  if (pattern) return truncate(`${name} "${firstLine(pattern)}"`, MAX_SUMMARY_CHARS)

  const url = stringField(input, ["url"])
  if (url) {
    const stripped = url.replace(/^https?:\/\//i, "")
    return truncate(`${name} ${stripped}`, MAX_SUMMARY_CHARS)
  }

  const query = stringField(input, ["query", "description", "q", "prompt"])
  if (query) return truncate(`${name} ${firstLine(query)}`, MAX_SUMMARY_CHARS)

  return name
}

function mapToolStatus(tool: SubagentMessageAssistantTool): "running" | "completed" | "error" {
  switch (tool.state.status) {
    case "streaming":
    case "running":
      return "running"
    case "error":
      return "error"
    case "completed":
      return "completed"
  }
}

function tailText(raw: string): string | undefined {
  const cleaned = raw.trim()
  if (!cleaned) return undefined

  const lines = cleaned.split(/\r?\n/)
  let truncated = false
  let slice = lines

  if (slice.length > MAX_TEXT_LINES) {
    slice = slice.slice(-MAX_TEXT_LINES)
    truncated = true
  }

  let joined = slice.join("\n").trim()
  if (joined.length > MAX_TEXT_CHARS) {
    joined = joined.slice(-MAX_TEXT_CHARS).trimStart()
    truncated = true
  }

  return truncated ? `…${joined}` : joined
}

function lastNonEmptyLine(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines[lines.length - 1] ?? ""
}

function isAssistantMessage(msg: SubagentMessageInfo): msg is SubagentMessageAssistant {
  return msg.type === "assistant" && Array.isArray((msg as SubagentMessageAssistant).content)
}

export function extractSubagentPreview(
  messages: readonly SubagentMessageInfo[],
  state: SubagentState,
): SubagentPreview {
  const assistantMessages = messages.filter(isAssistantMessage)

  const allTools: SubagentToolEntry[] = []
  let activeTool: SubagentToolEntry | undefined
  let latestTextRaw: string | undefined
  let latestError: string | undefined
  let lastPartType: "text" | "reasoning" | "tool" | undefined

  for (const msg of assistantMessages) {
    if (msg.error?.message) {
      latestError = msg.error.message
    }
    for (const part of msg.content) {
      lastPartType = part.type
      if (part.type === "tool") {
        const status = mapToolStatus(part)
        const entry: SubagentToolEntry = {
          id: part.id,
          name: part.name,
          summary: formatToolSummary(
            part.name,
            part.state.status === "streaming" ? undefined : part.state.input,
          ),
          status,
        }
        allTools.push(entry)
        if (status === "running") {
          activeTool = entry
        } else if (part.state.status === "error" && part.state.error?.message) {
          latestError = part.state.error.message
        }
      } else if (part.type === "text" && part.text.trim().length > 0) {
        latestTextRaw = part.text
      }
    }
  }

  const recentTools = allTools.slice(-MAX_RECENT_TOOLS)
  const latestText = latestTextRaw ? tailText(latestTextRaw) : undefined
  const surfacedError = state === "failed" ? latestError : undefined

  let currentActivity = ""
  if (activeTool) {
    currentActivity = activeTool.summary
  } else if (surfacedError) {
    currentActivity = truncate(surfacedError, MAX_ACTIVITY_CHARS)
  } else if (state === "running" && lastPartType === "reasoning") {
    currentActivity = "Thinking…"
  } else if (latestTextRaw) {
    currentActivity = truncate(lastNonEmptyLine(latestTextRaw), MAX_ACTIVITY_CHARS)
  } else if (recentTools.length > 0) {
    currentActivity = recentTools[recentTools.length - 1].summary
  } else if (state === "running") {
    currentActivity = "Starting…"
  } else if (state === "interrupted") {
    currentActivity = "Stopped"
  } else {
    currentActivity = "Completed"
  }

  return {
    currentActivity,
    recentTools,
    latestText,
    error: surfacedError,
    toolCount: allTools.length,
  }
}

function computeDepth(
  sessionId: string,
  rootSessionId: string,
  getSession: (id: string) => SubagentSessionInfo | undefined,
): number {
  let depth = 0
  let cursor = getSession(sessionId)?.parentID
  const visited = new Set<string>([sessionId])
  while (cursor && cursor !== rootSessionId && !visited.has(cursor) && depth < 8) {
    visited.add(cursor)
    depth += 1
    cursor = getSession(cursor)?.parentID
  }
  return depth
}

function isDescendantOf(
  sessionId: string,
  rootSessionId: string,
  getSession: (id: string) => SubagentSessionInfo | undefined,
): boolean {
  let cursor = getSession(sessionId)?.parentID
  const visited = new Set<string>([sessionId])
  let hops = 0
  while (cursor && !visited.has(cursor) && hops < 10) {
    if (cursor === rootSessionId) return true
    visited.add(cursor)
    cursor = getSession(cursor)?.parentID
    hops += 1
  }
  return false
}

function deriveState(
  isRunning: boolean,
  info: SubagentSessionInfo | undefined,
  messages: readonly SubagentMessageInfo[],
): SubagentState {
  if (isRunning) return "running"
  if (info?.outcome === "failed") return "failed"
  if (info?.outcome === "interrupted") return "interrupted"

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (isAssistantMessage(msg)) {
      if (msg.error) return "failed"
      break
    }
  }
  return "done"
}

function resolveModel(
  info: SubagentSessionInfo | undefined,
  messages: readonly SubagentMessageInfo[],
): { readonly model?: string; readonly providerId?: string } {
  const fromInfo = info?.model
  const infoId = fromInfo?.id || fromInfo?.modelID
  if (infoId) {
    return { model: infoId, providerId: fromInfo?.providerID }
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (isAssistantMessage(msg) && msg.model) {
      const msgId = msg.model.id || msg.model.modelID
      if (msgId) return { model: msgId, providerId: msg.model.providerID }
    }
  }
  return {}
}

const STATE_RANK: Record<SubagentState, number> = {
  running: 0,
  failed: 1,
  interrupted: 2,
  done: 3,
}

export function subagentTimestamp(item: SubagentItem): number | undefined {
  return item.finishedAt ?? item.startedAt
}

export function collectSubagents(input: CollectSubagentsInput): SubagentItem[] {
  const { rootSessionId, background, source, includeCompleted, sort = "newest" } = input
  const fallbackNow = input.now ?? Date.now()

  const bgSubagents = new Map<string, BackgroundTask>()
  for (const task of background) {
    if (task.type === "subagent") {
      bgSubagents.set(task.id, task)
    }
  }

  const allSessions = source.list()
  const byId = new Map<string, SubagentSessionInfo>()
  for (const s of allSessions) {
    byId.set(s.id, s)
  }

  const getSession = (id: string): SubagentSessionInfo | undefined => source.get(id) ?? byId.get(id)

  const candidateIds = new Set<string>()
  for (const id of source.family(rootSessionId)) {
    if (id !== rootSessionId && isDescendantOf(id, rootSessionId, getSession)) {
      candidateIds.add(id)
    }
  }
  for (const s of allSessions) {
    if (s.id !== rootSessionId && isDescendantOf(s.id, rootSessionId, getSession)) {
      candidateIds.add(s.id)
    }
  }
  for (const id of bgSubagents.keys()) {
    if (id !== rootSessionId) candidateIds.add(id)
  }

  const items: SubagentItem[] = []
  for (const id of candidateIds) {
    const info = getSession(id)
    if (info?.time?.archived != null) continue

    const bg = bgSubagents.get(id)
    const isRunning = bg != null || source.status(id) === "running"
    const messages = source.messages(id)
    const state = deriveState(isRunning, info, messages)

    if (!includeCompleted && state !== "running") continue

    const createdAt = info?.time?.created ?? fallbackNow
    const updatedAt = info?.time?.updated ?? fallbackNow
    // Background tasks can appear before their session supplies a real start time.
    const startedAt = isRunning ? (info?.time?.busy ?? info?.time?.created) : createdAt
    const finishedAt = isRunning ? undefined : (info?.time?.idle ?? updatedAt)

    const title = info?.title?.trim() || bg?.label?.trim() || info?.agent || bg?.agent || id.slice(0, 12)
    const agent = info?.agent || bg?.agent
    const { model, providerId } = resolveModel(info, messages)
    const depth = info ? computeDepth(id, rootSessionId, getSession) : 0
    const preview = extractSubagentPreview(messages, state)

    items.push({
      id,
      title,
      agent,
      model,
      providerId,
      state,
      depth,
      createdAt,
      updatedAt,
      startedAt,
      finishedAt,
      preview,
    })
  }

  items.sort((a, b) => {
    if (a.state !== b.state && (sort === "status" || a.state === "running" || b.state === "running")) {
      return STATE_RANK[a.state] - STATE_RANK[b.state]
    }
    if (sort === "duration") {
      const elapsed = computeElapsedMs(b, fallbackNow) - computeElapsedMs(a, fallbackNow)
      if (elapsed !== 0) return elapsed
    }
    const byTime = (subagentTimestamp(b) ?? fallbackNow) - (subagentTimestamp(a) ?? fallbackNow)
    if (byTime !== 0) return sort === "oldest" ? -byTime : byTime
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt
    return a.id.localeCompare(b.id)
  })

  return items
}

export function buildPillSummary(
  items: readonly SubagentItem[],
  options: PillSummaryOptions,
): PillSummary | undefined {
  if (!options.enabled) return undefined

  const totalCount = items.length
  const minCount = options.showWhenSingle ? 1 : 2
  if (totalCount < minCount) return undefined

  let runningCount = 0
  let failedCount = 0
  let interruptedCount = 0
  let doneCount = 0
  for (const item of items) {
    if (item.state === "running") runningCount += 1
    else if (item.state === "failed") failedCount += 1
    else if (item.state === "interrupted") interruptedCount += 1
    else doneCount += 1
  }

  const noun = totalCount === 1 ? "subagent" : "subagents"

  let label: string
  let tone: ComposerPillTone | undefined

  if (runningCount > 0) {
    label = runningCount === totalCount ? `${totalCount} ${noun}` : `${runningCount}/${totalCount} ${noun}`
    tone = undefined
  } else if (failedCount > 0) {
    label = `${totalCount} ${noun} · ${failedCount} failed`
    tone = "danger"
  } else if (interruptedCount > 0) {
    label =
      interruptedCount === totalCount
        ? `${totalCount} ${noun} stopped`
        : `${totalCount} ${noun} · ${interruptedCount} stopped`
    tone = "warning"
  } else {
    label = `${totalCount} ${noun} done`
    tone = "success"
  }

  const parts: string[] = []
  if (runningCount > 0) parts.push(`${runningCount} running`)
  if (failedCount > 0) parts.push(`${failedCount} failed`)
  if (interruptedCount > 0) parts.push(`${interruptedCount} stopped`)
  if (doneCount > 0) parts.push(`${doneCount} done`)

  return {
    label,
    title: `Subagents (${parts.join(", ")})`,
    tone,
    runningCount,
    failedCount,
    interruptedCount,
    doneCount,
    totalCount,
  }
}

export function resolveInitialExpanded(items: readonly SubagentItem[], maxAuto = 2): Set<string> {
  const expanded = new Set<string>()
  const running = items.filter((item) => item.state === "running")
  if (running.length > 0) {
    for (const item of running.slice(0, maxAuto)) {
      expanded.add(item.id)
    }
    return expanded
  }
  if (items.length > 0) {
    expanded.add(items[0].id)
  }
  return expanded
}

export function partitionVisibleSubagents(
  items: readonly SubagentItem[],
  options: { readonly maxFinished: number; readonly showAll: boolean },
): { readonly visible: SubagentItem[]; readonly hiddenCount: number } {
  if (options.showAll) {
    return { visible: [...items], hiddenCount: 0 }
  }

  const visible: SubagentItem[] = []
  let finishedShown = 0
  let hiddenCount = 0

  for (const item of items) {
    if (item.state === "running") {
      visible.push(item)
    } else if (finishedShown < options.maxFinished) {
      visible.push(item)
      finishedShown += 1
    } else {
      hiddenCount += 1
    }
  }

  return { visible, hiddenCount }
}
