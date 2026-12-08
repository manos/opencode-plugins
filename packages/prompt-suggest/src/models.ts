export interface ModelRef {
  readonly providerID: string
  readonly id: string
}

export interface CatalogModel {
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

export const AUTO_MODEL_VALUE = "auto"

export function formatModelKey(model: ModelRef): string {
  return `${model.providerID}/${model.id}`
}

export function parseModelKey(value: string): ModelRef | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed === AUTO_MODEL_VALUE) return null
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) return null
  const providerID = trimmed.slice(0, slash)
  const id = trimmed.slice(slash + 1)
  if (!providerID || !id) return null
  return { providerID, id }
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
  /haiku|flash|lite|mini|nano|small|fast/i,
]

export function isEligibleTextModel(model: CatalogModel): boolean {
  if (model.enabled === false) return false
  if (model.status && model.status !== "active") return false
  if (model.capabilities?.output && !model.capabilities.output.includes("text")) return false
  if (model.capabilities?.input && !model.capabilities.input.includes("text")) return false
  return true
}

function pickBestFast(models: readonly CatalogModel[]): ModelRef | null {
  // Prefer concrete model IDs over "-latest" aliases, which some providers reject on generate.text
  const ranked = [...models].sort((a, b) => {
    const aAlias = /-latest$/i.test(a.id) ? 1 : 0
    const bAlias = /-latest$/i.test(b.id) ? 1 : 0
    if (aAlias !== bAlias) return aAlias - bAlias
    return b.id.localeCompare(a.id)
  })

  for (const pattern of FAST_MODEL_PATTERNS) {
    const hit = ranked.find((m) => pattern.test(m.id) || pattern.test(m.name ?? ""))
    if (hit) {
      return { providerID: hit.providerID, id: hit.id }
    }
  }
  return null
}

/**
 * Picks a fast, lightweight model for prompt suggestions.
 * First looks for a fast model on the active session's provider, then across all enabled providers.
 */
export function pickAutoModel(catalog: readonly CatalogModel[], preferredProviderID?: string): ModelRef | null {
  const eligible = catalog.filter(isEligibleTextModel)
  if (eligible.length === 0) return null

  if (preferredProviderID) {
    const sameProvider = eligible.filter((m) => m.providerID === preferredProviderID)
    const fastLocal = pickBestFast(sameProvider)
    if (fastLocal) return fastLocal
  }

  const fastGlobal = pickBestFast(eligible)
  if (fastGlobal) return fastGlobal

  const fallback = eligible[0]
  return { providerID: fallback.providerID, id: fallback.id }
}
