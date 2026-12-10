import { describe, expect, test } from "bun:test"
import { runResilientSubscription } from "../src/reconnect"

describe("runResilientSubscription", () => {
  test("reconnects after stream error or early end and stops when aborted", async () => {
    const controller = new AbortController()
    const received: string[] = []
    const delays: number[] = []
    let attempts = 0

    const done = runResilientSubscription({
      signal: controller.signal,
      subscribe: (signal) => {
        attempts++
        const attempt = attempts
        return {
          async *[Symbol.asyncIterator]() {
            if (attempt === 1) {
              yield "first"
              throw new Error("stream dropped")
            }
            if (attempt === 2) {
              yield "second"
              return
            }
            yield "third"
            controller.abort()
            if (signal.aborted) return
          },
        }
      },
      onEvent: async (value) => {
        received.push(value)
      },
      wait: async (ms) => {
        delays.push(ms)
      },
      initialDelayMs: 50,
      maxDelayMs: 200,
    })

    await done

    expect(received).toEqual(["first", "second", "third"])
    expect(attempts).toBe(3)
    expect(delays).toEqual([50, 50])
  })

  test("backs off exponentially across consecutive failures without events", async () => {
    const controller = new AbortController()
    const delays: number[] = []
    let attempts = 0

    await runResilientSubscription({
      signal: controller.signal,
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          attempts++
          if (attempts >= 4) {
            controller.abort()
            return
          }
          throw new Error("offline")
        },
      }),
      onEvent: async () => {},
      wait: async (ms) => {
        delays.push(ms)
      },
      initialDelayMs: 100,
      maxDelayMs: 250,
    })

    expect(attempts).toBe(4)
    expect(delays).toEqual([100, 200, 250])
  })
})
