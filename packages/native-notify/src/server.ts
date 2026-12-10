import { normalizeNotificationInput, type RawNotificationInput } from "./payload"
import { DesktopNotifyRpc } from "./rpc"

interface ToolNotifyInput {
  readonly title: string
  readonly message?: string
  readonly subtitle?: string
  readonly sound?: boolean
}

export interface ServerPluginDeps {
  readonly rpc: {
    register: (
      definition: typeof DesktopNotifyRpc,
      handlers: {
        readonly send: (
          input: unknown,
          context: { error: (type: "invalid_input", message: string, data: { message: string }) => unknown },
        ) => Promise<{
          id: string
          title: string
          body: string
          sessionID: string | null
        }>
      },
    ) => Promise<{
      events: {
        emit: (name: "notify", data: unknown) => Promise<void>
      }
      dispose: () => Promise<void>
    }>
  }
  readonly tool: {
    transform: (
      callback: (editor: {
        add: (tool: {
          readonly name: string
          readonly description: string
          readonly input: Record<string, unknown>
          readonly options?: { readonly codemode?: boolean }
          readonly execute: (
            input: unknown,
            context: { readonly sessionID: string; readonly signal: AbortSignal },
          ) => Promise<{ readonly content: string }>
        }) => void
      }) => void,
    ) => Promise<{ dispose: () => Promise<void> }>
  }
  readonly createId?: () => string
}

export async function setupDesktopNotifyServer(deps: ServerPluginDeps): Promise<() => Promise<void>> {
  let emitNotify: ((payload: ReturnType<typeof normalizeNotificationInput>) => Promise<void>) | undefined

  const rpcRegistration = await deps.rpc.register(DesktopNotifyRpc, {
    send: async (rawInput, callCtx) => {
      const input = rawInput as RawNotificationInput
      let payload: ReturnType<typeof normalizeNotificationInput>
      try {
        payload = normalizeNotificationInput(input, { createId: deps.createId })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        throw callCtx.error("invalid_input", message, { message })
      }
      await rpcRegistration.events.emit("notify", payload)
      return {
        id: payload.id,
        title: payload.title,
        body: payload.body,
        sessionID: payload.sessionID,
      }
    },
  })

  emitNotify = async (payload) => {
    await rpcRegistration.events.emit("notify", payload)
  }

  const toolRegistration = await deps.tool.transform((editor) => {
    editor.add({
      name: "desktop_notify",
      description:
        "Send a native OpenCode Desktop OS notification (preferred over osascript). Clicking the notification focuses OpenCode Desktop and jumps directly to this session.",
      input: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Short notification heading.",
          },
          message: {
            type: "string",
            description: "Notification body text with the key update or outcome.",
          },
          subtitle: {
            type: "string",
            description: "Optional subtitle line (shown on macOS).",
          },
          sound: {
            type: "boolean",
            description: "Optional override for notification sound (defaults to the user's plugin setting).",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (rawInput, context) => {
        const input = rawInput as ToolNotifyInput
        const payload = normalizeNotificationInput(
          {
            title: input.title,
            body: input.message,
            subtitle: input.subtitle,
            sound: input.sound,
          },
          { sessionID: context.sessionID, createId: deps.createId },
        )

        if (emitNotify) {
          await emitNotify(payload)
        }

        const summary = payload.body ? `${payload.title} - ${payload.body}` : payload.title
        return {
          content: `Desktop notification dispatched: ${summary}`,
        }
      },
    })
  })

  return async () => {
    await toolRegistration.dispose()
    await rpcRegistration.dispose()
  }
}
