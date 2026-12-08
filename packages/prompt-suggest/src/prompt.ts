export interface ConversationTurn {
  readonly role: "user" | "assistant"
  readonly text: string
}

const MAX_TURN_CHARS = 2400
const MAX_TOTAL_CHARS = 10_000
const MAX_SUGGESTION_CHARS = 220

function getRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const half = Math.floor((maxChars - 16) / 2)
  return `${text.slice(0, half).trimEnd()} [...] ${text.slice(-half).trimStart()}`
}

function extractAssistantText(msg: Record<string, unknown>): string {
  if (!Array.isArray(msg.content)) return ""
  const parts: string[] = []
  for (const item of msg.content) {
    const part = getRecord(item)
    if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
      parts.push(part.text.trim())
    }
  }
  return parts.join("\n\n").trim()
}

/**
 * Collects recent user & assistant text turns from OpenCode's `message.list(order: "desc")`
 * output (newest first), returning them in chronological order up to `maxPairs` user/assistant
 * exchanges and stopping at any completed compaction boundary.
 */
export function collectRecentTurns(descMessages: unknown, maxPairs = 3): ConversationTurn[] {
  if (!Array.isArray(descMessages)) return []

  const collected: ConversationTurn[] = []
  const maxItems = maxPairs * 2

  for (const raw of descMessages) {
    if (collected.length >= maxItems) break
    const msg = getRecord(raw)
    if (!msg) continue

    if (msg.type === "compaction" && msg.status !== "failed") {
      break
    }

    if (msg.type === "user" && typeof msg.text === "string" && msg.text.trim()) {
      collected.push({ role: "user", text: msg.text.trim() })
      continue
    }

    if (msg.type === "assistant") {
      const text = extractAssistantText(msg)
      if (text) {
        collected.push({ role: "assistant", text })
      }
    }
  }

  return collected.reverse()
}

const SYSTEM_DIRECTIVE = [
  "You predict the user's next message in a coding assistant chat.",
  "Write one concise, natural next user prompt (usually 3 to 18 words, single line) that advances the user's current task.",
  "Match the user's casual style and language.",
  "If the assistant asked a question or proposed one clear next step, suggest a brief confirmation or follow-up (e.g. 'Yes, go ahead', 'Commit and push', 'Run the tests').",
  "If there is a clear unfinished step (like running tests, opening a PR, verifying live), suggest that next step.",
  "Output ONLY the raw prompt text: no quotes, no markdown fences, no bullet points, no explanation.",
  "Output NONE only if the conversation is completely wrapped up with zero reasonable next step.",
  "",
  "Recent conversation:",
].join("\n")

export function buildSuggestionPrompt(turns: readonly ConversationTurn[]): string | null {
  if (turns.length === 0) return null

  const formatted: string[] = []
  let budget = MAX_TOTAL_CHARS

  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    const label = turn.role === "user" ? "User" : "Assistant"
    const body = truncateMiddle(turn.text, Math.min(MAX_TURN_CHARS, budget))
    const line = `${label}: ${body}`
    if (formatted.length > 0 && line.length > budget) break
    formatted.unshift(line)
    budget -= line.length + 2
    if (budget <= 120) break
  }

  if (formatted.length === 0) return null
  return `${SYSTEM_DIRECTIVE}\n${formatted.join("\n\n")}\n\nNext user prompt:`
}

export function parseSuggestion(raw: string): string | null {
  let text = raw.trim()
  if (!text) return null

  // Unwrap markdown code fences if a model ignores instructions and adds them
  const fenceMatch = /^```(?:[a-zA-Z0-9_-]+)?\s*\n?([\s\S]*?)\n?```$/.exec(text)
  if (fenceMatch) {
    text = fenceMatch[1].trim()
  }

  // Handle JSON response if a model wraps it in {"prompt": "..."}
  if (text.startsWith("{") && text.endsWith("}")) {
    try {
      const obj = JSON.parse(text) as { prompt?: unknown; suggestion?: unknown }
      const candidate = obj.prompt ?? obj.suggestion
      if (candidate === null || candidate === undefined) return null
      if (typeof candidate === "string") text = candidate.trim()
    } catch {
      // Keep raw text
    }
  }

  // Strip common accidental prefixes
  text = text.replace(/^(?:next(?:\s+user)?\s+prompt|suggested?\s+prompt|prompt|user)\s*:\s*/i, "").trim()

  // Unwrap matching outer quotes
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2) ||
    (text.startsWith("`") && text.endsWith("`") && text.length >= 2)
  ) {
    text = text.slice(1, -1).trim()
  }

  // Collapse whitespace / newlines to a single clean prompt line
  text = text.replace(/\s+/g, " ").trim()

  if (!text) return null
  if (/^(?:none|null|n\/a|nothing)\.?$/i.test(text)) return null
  if (text.length > MAX_SUGGESTION_CHARS) return null
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/u.test(text)) return null

  return text
}
