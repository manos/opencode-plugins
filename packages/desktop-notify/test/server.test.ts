import { describe, expect, test } from "bun:test"
import { setupDesktopNotifyServer } from "../src/server"

describe("setupDesktopNotifyServer", () => {
  test("registers desktop_notify tool and RPC, emitting normalized events with sessionID", async () => {
    const emitted: Array<{ name: string; data: unknown }> = []
    let registeredHandlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>> = {}
    let addedTools: Array<{
      name: string
      description: string
      options?: Record<string, unknown>
      execute: (input: unknown, ctx: { sessionID: string; signal: AbortSignal }) => Promise<{ content?: string }>
    }> = []
    let rpcDisposed = false
    let toolDisposed = false

    const cleanup = await setupDesktopNotifyServer({
      rpc: {
        register: async (_def, handlers) => {
          registeredHandlers = handlers as typeof registeredHandlers
          return {
            events: {
              emit: async (name: string, data: unknown) => {
                emitted.push({ name, data })
              },
            },
            dispose: async () => {
              rpcDisposed = true
            },
          }
        },
      },
      tool: {
        transform: async (cb) => {
          cb({
            add: (tool) => {
              addedTools.push(tool as (typeof addedTools)[number])
            },
          })
          return {
            dispose: async () => {
              toolDisposed = true
            },
          }
        },
      },
      createId: () => "evt-123",
    })

    expect(addedTools).toHaveLength(1)
    expect(addedTools[0].name).toBe("desktop_notify")
    expect(addedTools[0].options?.codemode).toBe(false)

    // Tool execution automatically captures sessionID from context
    const toolResult = await addedTools[0].execute(
      { title: "Build Complete", message: "Tiles synced", subtitle: "routeplan.me", sound: true },
      { sessionID: "ses_from_ctx", signal: new AbortController().signal },
    )

    expect(toolResult.content).toContain("Desktop notification dispatched: Build Complete")
    expect(emitted).toEqual([
      {
        name: "notify",
        data: {
          id: "evt-123",
          title: "Build Complete",
          body: "Tiles synced",
          subtitle: "routeplan.me",
          sound: true,
          sessionID: "ses_from_ctx",
        },
      },
    ])

    // RPC send method also emits a normalized notify event for external scripts / CLI
    const rpcResult = await registeredHandlers.send(
      { title: "Script Done", body: "Exit 0", sessionID: "ses_cli" },
      { error: (type: string, message: string) => new Error(`${type}: ${message}`) },
    )

    expect(rpcResult).toEqual({
      id: "evt-123",
      title: "Script Done",
      body: "Exit 0",
      sessionID: "ses_cli",
    })
    expect(emitted).toHaveLength(2)
    expect(emitted[1]).toEqual({
      name: "notify",
      data: {
        id: "evt-123",
        title: "Script Done",
        body: "Exit 0",
        subtitle: null,
        sound: null,
        sessionID: "ses_cli",
      },
    })

    await cleanup()
    expect(toolDisposed).toBe(true)
    expect(rpcDisposed).toBe(true)
  })

  test("rejects blank titles on both tool and RPC send", async () => {
    let registeredHandlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>> = {}
    let toolExecute:
      | ((input: unknown, ctx: { sessionID: string; signal: AbortSignal }) => Promise<{ content?: string }>)
      | undefined

    await setupDesktopNotifyServer({
      rpc: {
        register: async (_def, handlers) => {
          registeredHandlers = handlers as typeof registeredHandlers
          return {
            events: { emit: async () => {} },
            dispose: async () => {},
          }
        },
      },
      tool: {
        transform: async (cb) => {
          cb({
            add: (tool) => {
              toolExecute = tool.execute
            },
          })
          return { dispose: async () => {} }
        },
      },
    })

    await expect(
      toolExecute!({ title: "   " }, { sessionID: "ses_1", signal: new AbortController().signal }),
    ).rejects.toThrow("Notification title is required")

    await expect(
      registeredHandlers.send(
        { title: "   " },
        { error: (type: string, message: string) => new Error(`${type}: ${message}`) },
      ),
    ).rejects.toThrow("invalid_input: Notification title is required")
  })
})
