import { describe, expect, test } from "bun:test"
import { isAbortError, isModelWarmupError, sleepWithAbort, withGenerateRetry } from "../src/retry"

function declaredError(body: Record<string, unknown>): Error {
  const error = Object.assign(new Error(String(body.message ?? "")), body)
  if (typeof body._tag === "string") {
    error.name = body._tag
  }
  return error
}

describe("isModelWarmupError", () => {
  test("matches OpenCode cold-boot ModelNotFoundError, ProviderNotFoundError, and 404 errors", () => {
    expect(
      isModelWarmupError(
        declaredError({
          _tag: "ModelNotFoundError",
          providerID: "google",
          modelID: "gemini-flash-latest",
          message: "Model not found: google/gemini-flash-latest",
        }),
      ),
    ).toBe(true)

    expect(
      isModelWarmupError(
        declaredError({
          _tag: "ProviderNotFoundError",
          providerID: "google",
          message: "Provider not found: google",
        }),
      ),
    ).toBe(true)

    const unexpected404 = Object.assign(new Error("UnexpectedStatus: 404"), {
      name: "ClientError",
      reason: "UnexpectedStatus",
      cause: { status: 404 },
    })
    expect(isModelWarmupError(unexpected404)).toBe(true)

    expect(isModelWarmupError(new Error("Model not found: google/gemini-flash-latest"))).toBe(true)
  })

  test("does not match non-warmup errors or abort errors", () => {
    expect(
      isModelWarmupError(
        declaredError({
          _tag: "ProviderRequestError",
          message: "Upstream 502",
        }),
      ),
    ).toBe(false)

    expect(
      isModelWarmupError(
        declaredError({
          _tag: "UnauthorizedError",
          message: "Invalid API key",
        }),
      ),
    ).toBe(false)

    expect(
      isModelWarmupError(
        declaredError({
          _tag: "UnsupportedModelError",
          message: "Model does not support text generation",
        }),
      ),
    ).toBe(false)

    const abort = Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
    expect(isModelWarmupError(abort)).toBe(false)
    expect(isAbortError(abort)).toBe(true)

    const wrappedAbort = Object.assign(new Error("Transport: The operation was aborted", { cause: abort }), {
      name: "ClientError",
      reason: "Transport",
    })
    expect(isAbortError(wrappedAbort)).toBe(true)
  })
})

describe("withGenerateRetry", () => {
  test("returns immediately on first-attempt success without sleeping", async () => {
    let attempts = 0
    const sleeps: number[] = []

    const result = await withGenerateRetry(
      async () => {
        attempts++
        return { text: "Run tests" }
      },
      {
        manual: false,
        delayMs: 500,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      },
    )

    expect(result).toEqual({ text: "Run tests" })
    expect(attempts).toBe(1)
    expect(sleeps).toEqual([])
  })

  test("auto retries once after delay on cold-boot ModelNotFoundError and returns recovered result", async () => {
    let attempts = 0
    const sleeps: number[] = []

    const result = await withGenerateRetry(
      async () => {
        attempts++
        if (attempts === 1) {
          throw declaredError({
            _tag: "ModelNotFoundError",
            providerID: "google",
            modelID: "gemini-flash-latest",
            message: "Model not found: google/gemini-flash-latest",
          })
        }
        return { text: "Commit and push" }
      },
      {
        manual: false,
        delayMs: 500,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      },
    )

    expect(result).toEqual({ text: "Commit and push" })
    expect(attempts).toBe(2)
    expect(sleeps).toEqual([500])
  })

  test("auto does not retry non-warmup errors", async () => {
    let attempts = 0
    const sleeps: number[] = []
    const upstreamErr = declaredError({
      _tag: "ProviderRequestError",
      message: "Upstream rate limit",
    })

    await expect(
      withGenerateRetry(
        async () => {
          attempts++
          throw upstreamErr
        },
        {
          manual: false,
          delayMs: 500,
          sleep: async (ms) => {
            sleeps.push(ms)
          },
        },
      ),
    ).rejects.toBe(upstreamErr)

    expect(attempts).toBe(1)
    expect(sleeps).toEqual([])
  })

  test("manual (Option+Shift+P) always retries once even on non-warmup errors", async () => {
    let attempts = 0
    const sleeps: number[] = []

    const result = await withGenerateRetry(
      async () => {
        attempts++
        if (attempts === 1) {
          throw declaredError({
            _tag: "ProviderRequestError",
            message: "Temporary upstream failure",
          })
        }
        return { text: "Run the test suite" }
      },
      {
        manual: true,
        delayMs: 500,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      },
    )

    expect(result).toEqual({ text: "Run the test suite" })
    expect(attempts).toBe(2)
    expect(sleeps).toEqual([500])
  })

  test("stops after one retry and surfaces the retry error if both attempts fail", async () => {
    let attempts = 0
    const first = declaredError({ _tag: "ModelNotFoundError", message: "Model not found (attempt 1)" })
    const second = declaredError({ _tag: "ModelNotFoundError", message: "Model not found (attempt 2)" })

    await expect(
      withGenerateRetry(
        async () => {
          attempts++
          throw attempts === 1 ? first : second
        },
        {
          manual: true,
          delayMs: 500,
          sleep: async () => {},
        },
      ),
    ).rejects.toBe(second)

    expect(attempts).toBe(2)
  })

  test("never retries aborted requests even when manual is true", async () => {
    const controller = new AbortController()
    let attempts = 0
    const sleeps: number[] = []

    await expect(
      withGenerateRetry(
        async () => {
          attempts++
          controller.abort()
          throw new Error("Transport: The operation was aborted")
        },
        {
          manual: true,
          signal: controller.signal,
          delayMs: 500,
          sleep: async (ms) => {
            sleeps.push(ms)
          },
        },
      ),
    ).rejects.toThrow("aborted")

    expect(attempts).toBe(1)
    expect(sleeps).toEqual([])
  })

  test("aborts cleanly during retry backoff without running a second attempt", async () => {
    const controller = new AbortController()
    let attempts = 0

    const promise = withGenerateRetry(
      async () => {
        attempts++
        throw declaredError({ _tag: "ModelNotFoundError", message: "Model not found" })
      },
      {
        manual: false,
        signal: controller.signal,
        delayMs: 5_000,
      },
    )

    setTimeout(() => controller.abort(), 15)

    await expect(promise).rejects.toThrow()
    expect(attempts).toBe(1)
  })
})

describe("sleepWithAbort", () => {
  test("resolves after delay when not aborted and rejects immediately if already aborted", async () => {
    const controller = new AbortController()
    await sleepWithAbort(10, controller.signal)

    controller.abort()
    await expect(sleepWithAbort(5_000, controller.signal)).rejects.toThrow()
  })
})
