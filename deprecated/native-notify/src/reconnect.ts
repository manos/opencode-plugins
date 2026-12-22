export interface ResilientSubscriptionOptions<T> {
  readonly signal: AbortSignal
  readonly subscribe: (signal: AbortSignal) => AsyncIterable<T>
  readonly onEvent: (event: T) => Promise<void> | void
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly initialDelayMs?: number
  readonly maxDelayMs?: number
}

const DEFAULT_INITIAL_DELAY_MS = 500
const DEFAULT_MAX_DELAY_MS = 5_000

function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

export async function runResilientSubscription<T>(options: ResilientSubscriptionOptions<T>): Promise<void> {
  const initialDelay = Math.max(1, options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS)
  const maxDelay = Math.max(initialDelay, options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS)
  const wait = options.wait ?? defaultWait

  let delay = initialDelay

  while (!options.signal.aborted) {
    let receivedAny = false
    try {
      for await (const event of options.subscribe(options.signal)) {
        if (options.signal.aborted) return
        receivedAny = true
        delay = initialDelay
        await options.onEvent(event)
      }
    } catch {
      if (options.signal.aborted) return
    }

    if (options.signal.aborted) return
    await wait(delay, options.signal)
    if (!receivedAny) {
      delay = Math.min(maxDelay, delay * 2)
    }
  }
}
