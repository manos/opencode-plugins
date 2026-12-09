export const GENERATE_RETRY_DELAY_MS = 500

const WARMUP_ERROR_TAGS = new Set(["ModelNotFoundError", "ProviderNotFoundError"])
const WARMUP_MESSAGE_RE = /\b(?:model|provider)\s+not\s+found\b|UnexpectedStatus:\s*404\b/i

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  return Object.assign(new Error(typeof reason === "string" && reason ? reason : "The operation was aborted"), {
    name: "AbortError",
  })
}

export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  let current: unknown = err
  for (let depth = 0; depth < 3 && current; depth++) {
    const rec = asRecord(current)
    if (!rec) break
    if (rec.name === "AbortError") return true
    current = rec.cause
  }
  return false
}

export function isModelWarmupError(err: unknown): boolean {
  if (isAbortError(err)) return false
  const rec = asRecord(err)
  if (rec) {
    if (typeof rec._tag === "string" && WARMUP_ERROR_TAGS.has(rec._tag)) return true
    if (typeof rec.name === "string" && WARMUP_ERROR_TAGS.has(rec.name)) return true
    if (rec.status === 404) return true
    if (rec.reason === "UnexpectedStatus") {
      if (rec.detail === "404") return true
      const cause = asRecord(rec.cause)
      if (cause?.status === 404) return true
    }
    if (typeof rec.message === "string" && WARMUP_MESSAGE_RE.test(rec.message)) return true
  }
  return false
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason))
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer)
      reject(createAbortError(signal?.reason))
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export interface GenerateRetryOptions {
  readonly manual: boolean
  readonly signal?: AbortSignal
  readonly delayMs?: number
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Runs a stateless text generation call with a single short retry.
 * - Automatic suggestions retry once on cold-boot 404 / ModelNotFoundError / ProviderNotFoundError
 *   (OpenCode's base config location can return 404 immediately after hourly idle eviction while
 *   providers/models finish reloading).
 * - Manual triggers (Option+Shift+P / command palette) always retry once on any non-abort error.
 */
export async function withGenerateRetry<T>(run: () => Promise<T>, options: GenerateRetryOptions): Promise<T> {
  const { manual, signal, delayMs = GENERATE_RETRY_DELAY_MS, sleep = sleepWithAbort } = options
  try {
    return await run()
  } catch (err) {
    if (isAbortError(err, signal)) throw err
    if (!manual && !isModelWarmupError(err)) throw err
    await sleep(delayMs, signal)
    if (signal?.aborted) throw createAbortError(signal.reason)
    return await run()
  }
}
