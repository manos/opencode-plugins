export interface GhostVisibilityInput {
  readonly enabled: boolean
  readonly isComposing: boolean
  readonly hasSession: boolean
  readonly pending: boolean
  readonly hasComposer: boolean
  readonly quotable: boolean
  readonly draft: string
}

export interface TriggerInput {
  readonly enabled: boolean
  readonly autoSuggest: boolean
  readonly manual: boolean
  readonly hasSession: boolean
  readonly pending: boolean
  readonly hasComposer: boolean
  readonly quotable: boolean
  readonly draft: string
  readonly connected: boolean
  readonly status: "idle" | "running"
}

export function canShowGhostForSession(input: GhostVisibilityInput): boolean {
  if (!input.enabled || input.isComposing) return false
  if (!input.hasSession || input.pending || !input.hasComposer) return false
  if (!input.quotable) return false
  if (input.draft.trim().length > 0) return false
  return true
}

export function canTriggerSuggestion(input: TriggerInput): boolean {
  if (!input.enabled) return false
  if (!input.manual && !input.autoSuggest) return false
  if (!input.hasSession || input.pending || !input.hasComposer) return false
  if (!input.quotable || input.draft.trim().length > 0) return false
  if (!input.connected) return false
  if (!input.manual && input.status === "running") return false
  return true
}

/**
 * Converts live chronological messages (`server.data.session.message.list`, oldest first)
 * into a newest-first window matching `message.list({ order: "desc" })`.
 * Returns `null` when no live messages are loaded so callers can fall back to the API.
 */
export function selectDescMessages<T>(liveAscMessages: readonly T[], limit = 30): T[] | null {
  if (liveAscMessages.length === 0) return null
  return liveAscMessages.slice(-limit).reverse()
}

export function shouldTriggerPendingAutoSuggest(
  status: "idle" | "running" | undefined,
  hasPending: boolean,
): boolean {
  return status === "idle" && hasPending
}
