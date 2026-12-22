export type SubagentState = "running" | "done" | "failed" | "interrupted"
export type SubagentWaitingState = "permission" | "question"
export type SubagentActivityKind = "prose" | "code"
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
  readonly activityKind: SubagentActivityKind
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
  waiting?(sessionId: string): SubagentWaitingState | undefined
  summary?(sessionId: string): string | undefined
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
const MAX_ACTIVITY_CHARS = 160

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

function readPartialJsonString(
  src: string,
  start: number,
): { readonly value: string; readonly end: number } {
  let i = start + 1
  let out = ""
  while (i < src.length) {
    const ch = src[i]
    if (ch === '"') return { value: out, end: i + 1 }
    if (ch === "\\") {
      if (i + 1 >= src.length) return { value: out, end: src.length }
      const next = src[i + 1]
      switch (next) {
        case '"':
        case "\\":
        case "/":
          out += next
          i += 2
          break
        case "n":
          out += "\n"
          i += 2
          break
        case "r":
          out += "\r"
          i += 2
          break
        case "t":
          out += "\t"
          i += 2
          break
        case "b":
          out += "\b"
          i += 2
          break
        case "f":
          out += "\f"
          i += 2
          break
        case "u": {
          const hex = src.slice(i + 2, i + 6)
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16))
            i += 6
          } else {
            return { value: out, end: src.length }
          }
          break
        }
        default:
          out += next
          i += 2
          break
      }
      continue
    }
    out += ch
    i += 1
  }
  return { value: out, end: i }
}

function skipJsonValue(src: string, start: number): number {
  let i = start
  const ch = src[i]
  if (ch === '"') return readPartialJsonString(src, i).end
  if (ch === "{" || ch === "[") {
    let depth = 0
    while (i < src.length) {
      const cur = src[i]
      if (cur === '"') {
        i = readPartialJsonString(src, i).end
        continue
      }
      if (cur === "{" || cur === "[") depth += 1
      else if (cur === "}" || cur === "]") {
        depth -= 1
        if (depth <= 0) return i + 1
      }
      i += 1
    }
    return i
  }
  while (i < src.length && src[i] !== "," && src[i] !== "}" && src[i] !== "]") {
    i += 1
  }
  return i
}

function extractInputFields(rawInput: unknown): Record<string, unknown> | undefined {
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    return rawInput as Record<string, unknown>
  }
  if (typeof rawInput !== "string") return undefined
  const trimmed = rawInput.trim()
  if (!trimmed) return undefined

  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return undefined
  } catch {
    // Fall through to tolerant partial-JSON scanner for streaming tool inputs.
  }

  const fields: Record<string, unknown> = {}
  let i = 0
  while (i < trimmed.length && (trimmed[i] === "{" || /\s/.test(trimmed[i]))) {
    i += 1
  }
  while (i < trimmed.length) {
    while (i < trimmed.length && (trimmed[i] === "," || /\s/.test(trimmed[i]))) i += 1
    if (i >= trimmed.length || trimmed[i] === "}") break
    if (trimmed[i] !== '"') {
      i += 1
      continue
    }
    const keyToken = readPartialJsonString(trimmed, i)
    i = keyToken.end
    while (i < trimmed.length && /\s/.test(trimmed[i])) i += 1
    if (trimmed[i] !== ":") continue
    i += 1
    while (i < trimmed.length && /\s/.test(trimmed[i])) i += 1
    if (i >= trimmed.length) break
    if (trimmed[i] === '"') {
      const valToken = readPartialJsonString(trimmed, i)
      i = valToken.end
      if (keyToken.value) {
        fields[keyToken.value] = valToken.value
      }
    } else {
      i = skipJsonValue(trimmed, i)
    }
  }
  return Object.keys(fields).length > 0 ? fields : undefined
}

function stripJsComments(code: string): string {
  let out = ""
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1]
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch
      out += ch
      i += 1
      while (i < code.length) {
        const c = code[i]
        out += c
        i += 1
        if (c === "\\" && i < code.length) {
          out += code[i]
          i += 1
          continue
        }
        if (c === quote) break
      }
      continue
    }
    if (ch === "/" && next === "/") {
      i += 2
      while (i < code.length && code[i] !== "\n") i += 1
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) {
        if (code[i] === "\n") out += "\n"
        i += 1
      }
      if (i < code.length) i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

const BOILERPLATE_LINE_RE =
  /^(?:["']use strict["'];?|[{}()[\];,]+|try\s*\{?|(?:async\s*)?\(\s*\)\s*=>\s*\{?)$/

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch)
}

function isIdentPart(ch: string): boolean {
  return /[\w$]/.test(ch)
}

function findCodeModeToolCall(stripped: string): string | undefined {
  let partialFallback: string | undefined
  let i = 0

  while (i < stripped.length) {
    const ch = stripped[i]

    // Skip string literals so quoted tool references cannot match.
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch
      i += 1
      while (i < stripped.length) {
        const c = stripped[i]
        i += 1
        if (c === "\\" && i < stripped.length) {
          i += 1
          continue
        }
        if (c === quote) break
      }
      continue
    }

    if (isIdentStart(ch)) {
      let prevIdx = i - 1
      while (prevIdx >= 0 && /\s/.test(stripped[prevIdx])) prevIdx -= 1

      const start = i
      while (i < stripped.length && isIdentPart(stripped[i])) i += 1
      const ident = stripped.slice(start, i)

      if (ident !== "tools" || (prevIdx >= 0 && stripped[prevIdx] === ".")) continue

      const segments: string[] = ["tools"]
      let pos = i

      while (pos < stripped.length) {
        let next = pos
        while (next < stripped.length && /\s/.test(stripped[next])) next += 1
        if (stripped[next] === ".") {
          next += 1
          while (next < stripped.length && /\s/.test(stripped[next])) next += 1
          if (next < stripped.length && isIdentStart(stripped[next])) {
            const segStart = next
            while (next < stripped.length && isIdentPart(stripped[next])) next += 1
            segments.push(stripped.slice(segStart, next))
            pos = next
            continue
          }
          break
        }
        if (stripped[next] === "[") {
          next += 1
          while (next < stripped.length && /\s/.test(stripped[next])) next += 1
          const q = stripped[next]
          if (q === '"' || q === "'") {
            next += 1
            const segStart = next
            while (next < stripped.length && stripped[next] !== q) {
              if (stripped[next] === "\\" && next + 1 < stripped.length) next += 2
              else next += 1
            }
            if (next < stripped.length && stripped[next] === q) {
              const seg = stripped.slice(segStart, next)
              next += 1
              while (next < stripped.length && /\s/.test(stripped[next])) next += 1
              if (stripped[next] === "]" && seg) {
                segments.push(seg)
                pos = next + 1
                continue
              }
            }
          }
          break
        }
        break
      }

      i = pos
      if (segments.length < 2) continue

      let after = pos
      while (after < stripped.length && /\s/.test(stripped[after])) after += 1
      if (stripped[after] === "(") {
        return segments.join(".")
      }
      if (after >= stripped.length && segments.length >= 3) {
        partialFallback = segments.join(".")
      }
      continue
    }

    i += 1
  }

  return partialFallback
}

function extractCodeModeTarget(code: string): string | undefined {
  const stripped = stripJsComments(code)

  const toolCall = findCodeModeToolCall(stripped)
  if (toolCall) return toolCall

  for (const rawLine of stripped.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || BOILERPLATE_LINE_RE.test(line)) continue
    return line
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
  const input = extractInputFields(rawInput)
  if (!input) return name

  const normalized = name.toLowerCase()
  if (normalized === "execute") {
    const code = stringField(input, ["code"])
    const target = code ? extractCodeModeTarget(code) : undefined
    if (target) return truncate(`${name}: ${target}`, MAX_SUMMARY_CHARS)
  }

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

  const query = stringField(input, ["query", "description", "q", "prompt", "id"])
  if (query) return truncate(`${name} ${firstLine(query)}`, MAX_SUMMARY_CHARS)

  return name
}

export function formatToolActivity(
  name: string,
  rawInput: unknown,
): { readonly text: string; readonly kind: SubagentActivityKind } {
  const input = extractInputFields(rawInput) ?? {}
  const normalized = name.toLowerCase()

  switch (normalized) {
    case "shell":
    case "bash": {
      const cmd = stringField(input, ["command", "cmd"])
      if (cmd) return { text: truncate(`Running ${firstLine(cmd)}`, MAX_ACTIVITY_CHARS), kind: "code" }
      const desc = stringField(input, ["description"])
      if (desc) return { text: truncate(`Running ${firstLine(desc)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Running command", kind: "prose" }
    }
    case "execute": {
      const code = stringField(input, ["code"])
      const target = code ? extractCodeModeTarget(code) : undefined
      if (target) return { text: truncate(`Running ${target}`, MAX_ACTIVITY_CHARS), kind: "code" }
      return { text: "Running script", kind: "prose" }
    }
    case "read": {
      const path = stringField(input, ["path", "filePath", "file_path", "file"])
      if (path) return { text: truncate(`Reading ${shortenPath(path)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Reading file", kind: "prose" }
    }
    case "edit":
    case "multiedit":
    case "apply_patch": {
      const path = stringField(input, ["path", "filePath", "file_path", "file"])
      if (path) return { text: truncate(`Editing ${shortenPath(path)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Editing file", kind: "prose" }
    }
    case "write": {
      const path = stringField(input, ["path", "filePath", "file_path", "file"])
      if (path) return { text: truncate(`Writing ${shortenPath(path)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Writing file", kind: "prose" }
    }
    case "grep": {
      const pattern = stringField(input, ["pattern", "query"])
      if (pattern) return { text: truncate(`Searching "${firstLine(pattern)}"`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Searching files", kind: "prose" }
    }
    case "glob": {
      const pattern = stringField(input, ["pattern"])
      if (pattern) return { text: truncate(`Finding ${firstLine(pattern)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Finding files", kind: "prose" }
    }
    case "webfetch": {
      const url = stringField(input, ["url"])
      if (url) {
        return {
          text: truncate(`Fetching ${url.replace(/^https?:\/\//i, "")}`, MAX_ACTIVITY_CHARS),
          kind: "prose",
        }
      }
      return { text: "Fetching page", kind: "prose" }
    }
    case "websearch": {
      const query = stringField(input, ["query", "q"])
      if (query) return { text: truncate(`Searching web: ${firstLine(query)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Searching web", kind: "prose" }
    }
    case "skill": {
      const id = stringField(input, ["id", "name", "skill"])
      if (id) return { text: truncate(`Loading skill ${firstLine(id)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Loading skill", kind: "prose" }
    }
    case "subagent":
    case "task": {
      const desc = stringField(input, ["description", "agent", "prompt"])
      if (desc) return { text: truncate(`Subagent: ${firstLine(desc)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Running subagent", kind: "prose" }
    }
    case "inspect_output": {
      const query = stringField(input, ["pattern", "jsonPath", "question"])
      if (query) return { text: truncate(`Inspecting ${firstLine(query)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      const path = stringField(input, ["path"])
      if (path) return { text: truncate(`Inspecting ${shortenPath(path)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: "Inspecting output", kind: "prose" }
    }
    default: {
      const cmd = stringField(input, ["command", "cmd"])
      if (cmd) return { text: truncate(`${name}: ${firstLine(cmd)}`, MAX_ACTIVITY_CHARS), kind: "code" }
      const path = stringField(input, ["path", "filePath", "file_path", "file"])
      if (path) return { text: truncate(`${name} ${shortenPath(path)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      const pattern = stringField(input, ["pattern"])
      if (pattern) return { text: truncate(`${name} "${firstLine(pattern)}"`, MAX_ACTIVITY_CHARS), kind: "prose" }
      const url = stringField(input, ["url"])
      if (url) {
        return {
          text: truncate(`${name} ${url.replace(/^https?:\/\//i, "")}`, MAX_ACTIVITY_CHARS),
          kind: "prose",
        }
      }
      const query = stringField(input, ["query", "description", "q", "prompt"])
      if (query) return { text: truncate(`${name}: ${firstLine(query)}`, MAX_ACTIVITY_CHARS), kind: "prose" }
      return { text: truncate(name, MAX_ACTIVITY_CHARS), kind: "prose" }
    }
  }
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

const MAX_MARKDOWN_STRIP_CHARS = 2_000

export const SEPARATOR_LINE_RE = /^(?:[-*_]\s*){3,}$/

export function stripInlineMarkdown(text: string): string {
  const bounded =
    text.length > MAX_MARKDOWN_STRIP_CHARS ? text.slice(0, MAX_MARKDOWN_STRIP_CHARS) : text
  return bounded
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(^|[^/])\*\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*\*(?=[^/]|$)/g, "$1$2")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|[^\w*/])\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*(?=$|[^\w*./])/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, "$1$2")
    .replace(/^\*+|\*+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function stripMarkdownLine(line: string): string {
  const withoutPrefix = line
    .trim()
    .replace(/^(?:>\s*)+/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
  return stripInlineMarkdown(withoutPrefix)
}

const BOLD_HEADING_RE = /^\s*(?:#{1,6}\s+)?\*\*([^*\n]+?)\*\*\s*:?\s*$/

export function extractReasoningActivity(raw: string): string | undefined {
  const lines = raw.split(/\r?\n/)
  let latestHeading: string | undefined
  let lastLine: string | undefined

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const headingMatch = trimmed.match(BOLD_HEADING_RE)
    if (headingMatch) {
      const cleanedHeading = stripInlineMarkdown(headingMatch[1]).replace(/:+$/, "").trim()
      if (cleanedHeading) {
        latestHeading = cleanedHeading
      }
    }

    const cleaned = stripMarkdownLine(trimmed)
    if (cleaned) {
      lastLine = cleaned
    }
  }

  const chosen = latestHeading ?? lastLine
  return chosen ? truncate(chosen, MAX_ACTIVITY_CHARS) : undefined
}

const TABLE_DIVIDER_RE = /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/
const FENCE_LINE_RE = /^(?:`{3,}|~{3,})/
const METADATA_LINE_RE =
  /^(?:confidence|validation|verification|status|commit|commits|branch|files?|report|next steps?|evidence|duration|elapsed)\s*:/i
const RAW_PATH_RE =
  /^(?:(?:~|\.\.?|\/)[^\s]*|[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+(?::\d+(?:-\d+)?)?)(?:\s*\(lines?\s+\d+(?:-\d+)?\))?$/i
const BARE_URL_RE = /^https?:\/\/\S+$/i

function isLabelOnlyLine(cleaned: string): boolean {
  if (!cleaned.endsWith(":")) return false
  const words = cleaned.slice(0, -1).trim().split(/\s+/).filter(Boolean)
  return words.length <= 5
}

export function extractLeadSummary(raw: string): string | undefined {
  const lines = raw.split(/\r?\n/)
  let inFence = false

  let shortFallback: string | undefined

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    if (FENCE_LINE_RE.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (SEPARATOR_LINE_RE.test(trimmed) || TABLE_DIVIDER_RE.test(trimmed)) continue

    if (/^#{1,6}\s+/.test(trimmed)) continue

    const cleaned = stripMarkdownLine(trimmed)
    if (!cleaned) continue

    if (
      METADATA_LINE_RE.test(cleaned) ||
      RAW_PATH_RE.test(cleaned) ||
      BARE_URL_RE.test(cleaned) ||
      isLabelOnlyLine(cleaned)
    ) {
      continue
    }

    const wordCount = cleaned.split(/\s+/).filter(Boolean).length
    if (cleaned.length >= 12 || wordCount >= 3) {
      return truncate(cleaned, MAX_ACTIVITY_CHARS)
    }

    if (!shortFallback) shortFallback = cleaned
  }

  return shortFallback ? truncate(shortFallback, MAX_ACTIVITY_CHARS) : undefined
}

function isAssistantMessage(msg: SubagentMessageInfo): msg is SubagentMessageAssistant {
  return msg.type === "assistant" && Array.isArray((msg as SubagentMessageAssistant).content)
}

export function extractSubagentPreview(
  messages: readonly SubagentMessageInfo[],
  state: SubagentState,
  options?: { readonly waiting?: SubagentWaitingState; readonly summary?: string },
): SubagentPreview {
  const assistantMessages = messages.filter(isAssistantMessage)

  const allTools: SubagentToolEntry[] = []
  let activeToolActivity: { readonly text: string; readonly kind: SubagentActivityKind } | undefined
  let lastToolActivity: { readonly text: string; readonly kind: SubagentActivityKind } | undefined
  let latestTextRaw: string | undefined
  let latestReasoningRaw: string | undefined
  let latestError: string | undefined
  let lastPartType: "text" | "reasoning" | "tool" | undefined

  for (const msg of assistantMessages) {
    if (msg.error?.message) {
      latestError = msg.error.message
    }
    for (const part of msg.content) {
      if (part.type === "tool") {
        lastPartType = "tool"
        const status = mapToolStatus(part)
        const entry: SubagentToolEntry = {
          id: part.id,
          name: part.name,
          summary: formatToolSummary(part.name, part.state.input),
          status,
        }
        const activity = formatToolActivity(part.name, part.state.input)
        allTools.push(entry)
        lastToolActivity = activity
        if (status === "running") {
          activeToolActivity = activity
        } else if (part.state.status === "error" && part.state.error?.message) {
          latestError = part.state.error.message
        }
      } else if (part.type === "text") {
        if (part.text.trim().length > 0) {
          lastPartType = "text"
          latestTextRaw = part.text
        }
      } else if (part.type === "reasoning") {
        lastPartType = "reasoning"
        latestReasoningRaw = part.text
      }
    }
  }

  const recentTools = allTools.slice(-MAX_RECENT_TOOLS)
  const latestText = latestTextRaw ? tailText(latestTextRaw) : undefined
  const surfacedError = state === "failed" ? latestError : undefined
  const trimmedSummary = options?.summary?.trim()
  const leadSummary = latestTextRaw ? extractLeadSummary(latestTextRaw) : undefined

  let currentActivity = ""
  let activityKind: SubagentActivityKind = "prose"

  if (options?.waiting === "permission") {
    currentActivity = "Waiting for approval"
  } else if (options?.waiting === "question") {
    currentActivity = "Waiting for answer"
  } else if (surfacedError) {
    currentActivity = truncate(surfacedError, MAX_ACTIVITY_CHARS)
  } else if ((state === "done" || state === "interrupted") && trimmedSummary) {
    currentActivity = truncate(trimmedSummary, MAX_ACTIVITY_CHARS)
  } else if (state === "running" && activeToolActivity) {
    currentActivity = activeToolActivity.text
    activityKind = activeToolActivity.kind
  } else if (state === "running" && lastPartType === "reasoning") {
    currentActivity = (latestReasoningRaw ? extractReasoningActivity(latestReasoningRaw) : undefined) ?? "Thinking…"
  } else if (state === "running" && lastPartType === "tool" && lastToolActivity) {
    currentActivity = truncate(`Last: ${lastToolActivity.text}`, MAX_ACTIVITY_CHARS)
    activityKind = lastToolActivity.kind
  } else if (leadSummary) {
    currentActivity = leadSummary
  } else if (lastToolActivity) {
    currentActivity = truncate(`Last: ${lastToolActivity.text}`, MAX_ACTIVITY_CHARS)
    activityKind = lastToolActivity.kind
  } else if (state === "running") {
    currentActivity = "Starting…"
  } else if (state === "interrupted") {
    currentActivity = "Stopped"
  } else {
    currentActivity = "Completed"
  }

  return {
    currentActivity,
    activityKind,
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
    const preview = extractSubagentPreview(messages, state, {
      waiting: source.waiting?.(id),
      summary: source.summary?.(id),
    })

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
