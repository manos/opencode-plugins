import { app, Notification } from "electron"
import { Schema } from "effect"
import { createEffect, onCleanup, untrack } from "solid-js"
import { Command, Plugin, SettingsPage, Store } from "@opencode/plugin/gui"
import { DesktopNotifyIpc } from "./contract"
import { DesktopNotificationDispatcher } from "./dispatcher"
import { parseNotificationEventPayload, type NotificationEventPayload } from "./payload"
import { runResilientSubscription } from "./reconnect"
import { DesktopNotifyRpc } from "./rpc"

const Prefs = Schema.Struct({
  enabled: Schema.Boolean,
  notifyWhenFocused: Schema.Boolean,
  sound: Schema.Boolean,
})

export default Plugin.define({
  stores: {
    prefs: Store.global(Prefs, {
      enabled: true,
      notifyWhenFocused: true,
      sound: true,
    }),
  },
  i18n: {
    en: {
      "settings.section": "Desktop notifications",
      "settings.enabled.title": "Enable agent desktop notifications",
      "settings.enabled.description":
        "Show native OpenCode OS notifications when agents call desktop_notify (clicking focuses OpenCode and jumps to the session)",
      "settings.focused.title": "Always show when OpenCode is focused",
      "settings.focused.description":
        "Always display an OS notification banner even while OpenCode is the active window (when off, shows an in-app toast instead)",
      "settings.sound.title": "Play notification sound",
      "settings.sound.description": "Play the system notification sound by default unless overridden by the caller",
      "settings.test.title": "Test notification",
      "settings.test.description":
        "Send a native OpenCode notification linked to the current session (on macOS, ensure System Settings > Notifications > OpenCode is enabled)",
      "settings.test.button": "Send test",
      "command.test": "Send test desktop notification",
      "test.title": "OpenCode Desktop Notify",
      "test.body": "Click this notification to focus OpenCode and jump back to this session.",
    },
  },
  setup(ctx) {
    const ui = ctx.ui
    const isDesktop = ctx.app.platform === "desktop"
    const ipc = isDesktop ? ctx.main(DesktopNotifyIpc) : undefined

    if (ipc) {
      ipc.on("activate", ({ serverId, sessionID }) => {
        ctx.tabs.open({ server: serverId, id: sessionID }, { focus: true })
      })
      ipc.on("toast", ({ title, body }) => {
        ctx.toast.show({
          title,
          description: body || undefined,
        })
      })
    }

    async function deliverNotification(serverId: string, payload: NotificationEventPayload) {
      const prefs = untrack(() => ({ ...ctx.stores.prefs.value }))
      if (!prefs.enabled) return

      const sound = payload.sound ?? prefs.sound

      if (ipc) {
        try {
          const result = await ipc.show(
            {
              id: payload.id,
              title: payload.title,
              body: payload.body,
              subtitle: payload.subtitle,
              sound,
              serverId,
              sessionID: payload.sessionID,
              notifyWhenFocused: prefs.notifyWhenFocused,
            },
            { signal: ctx.signal },
          )

          if (result.shown || result.reason === "duplicate" || result.reason === "focused") {
            return
          }
          // Fall through when OS notifications are unsupported in Electron main.
        } catch (err) {
          console.error("[desktop-notify] main IPC show failed", err)
          // Fall back to OpenCode's window notification API if main IPC is unavailable.
        }
      }

      const attentionResult = await ctx.attention.notify({
        id: payload.id,
        title: payload.title,
        message: payload.body || undefined,
        sound,
        session: payload.sessionID ? { server: serverId, id: payload.sessionID } : undefined,
      })

      if (!attentionResult.notification) {
        ctx.toast.show({
          title: payload.title,
          description: payload.body || undefined,
        })
      }
    }

    async function sendTestNotification() {
      const current = ctx.sessions.current()
      const server = current?.server ?? ctx.servers.get("sidecar")
      const client = server?.connected ? server.client : ctx.client
      const title = ctx.t("test.title")
      const body = ctx.t("test.body")

      try {
        await client.rpc(DesktopNotifyRpc).send({
          title,
          body,
          ...(current ? { sessionID: current.id } : {}),
        })
        return
      } catch (err) {
        console.error("[desktop-notify] RPC send failed", err)
        // Fall back to direct delivery if the server RPC is temporarily unreachable.
      }

      await deliverNotification(server?.id ?? "sidecar", {
        id: crypto.randomUUID(),
        title,
        body,
        subtitle: null,
        sound: null,
        sessionID: current?.id ?? null,
      })
    }

    ctx.add(Command, () => ({
      id: "test",
      title: ctx.t("command.test"),
      keywords: "notification notify desktop test alert",
      run: () => {
        void sendTestNotification()
      },
    }))

    ctx.add(SettingsPage, {
      id: "desktop-notify",
      page: "general",
      get title() {
        return ctx.t("settings.section")
      },
      get entries() {
        return [
          {
            id: "desktop-notify-enabled",
            title: ctx.t("settings.enabled.title"),
            description: ctx.t("settings.enabled.description"),
            keywords: "notification notify desktop alert osascript banner",
          },
          {
            id: "desktop-notify-focused",
            title: ctx.t("settings.focused.title"),
            description: ctx.t("settings.focused.description"),
            keywords: "notification focused always show banner toast",
          },
          {
            id: "desktop-notify-sound",
            title: ctx.t("settings.sound.title"),
            description: ctx.t("settings.sound.description"),
            keywords: "notification sound chime audio silent",
          },
          {
            id: "desktop-notify-test",
            title: ctx.t("settings.test.title"),
            description: ctx.t("settings.test.description"),
            keywords: "notification test preview",
          },
        ]
      },
      render: () => (
        <ui.SettingsSection title={ctx.t("settings.section")}>
          <ui.SettingsRow
            id="desktop-notify-enabled"
            title={ctx.t("settings.enabled.title")}
            description={ctx.t("settings.enabled.description")}
          >
            <ui.Switch
              label={ctx.t("settings.enabled.title")}
              hideLabel
              checked={ctx.stores.prefs.value.enabled}
              onChange={(checked) =>
                ctx.stores.prefs.update((draft) => {
                  draft.enabled = checked
                })
              }
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="desktop-notify-focused"
            title={ctx.t("settings.focused.title")}
            description={ctx.t("settings.focused.description")}
          >
            <ui.Switch
              label={ctx.t("settings.focused.title")}
              hideLabel
              checked={ctx.stores.prefs.value.notifyWhenFocused}
              onChange={(checked) =>
                ctx.stores.prefs.update((draft) => {
                  draft.notifyWhenFocused = checked
                })
              }
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="desktop-notify-sound"
            title={ctx.t("settings.sound.title")}
            description={ctx.t("settings.sound.description")}
          >
            <ui.Switch
              label={ctx.t("settings.sound.title")}
              hideLabel
              checked={ctx.stores.prefs.value.sound}
              onChange={(checked) =>
                ctx.stores.prefs.update((draft) => {
                  draft.sound = checked
                })
              }
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="desktop-notify-test"
            title={ctx.t("settings.test.title")}
            description={ctx.t("settings.test.description")}
          >
            <ui.Button
              onClick={() => {
                void sendTestNotification()
              }}
            >
              {ctx.t("settings.test.button")}
            </ui.Button>
          </ui.SettingsRow>
        </ui.SettingsSection>
      ),
    })

    createEffect(() => {
      const serverIds = ctx.servers.list()
      const controllers: AbortController[] = []

      for (const serverId of serverIds) {
        const server = ctx.servers.get(serverId)
        if (!server || !server.connected) continue

        const controller = new AbortController()
        controllers.push(controller)
        const signal = AbortSignal.any([ctx.signal, controller.signal])
        const client = server.client
        const id = server.id

        void runResilientSubscription({
          signal,
          subscribe: (subSignal) => client.rpc(DesktopNotifyRpc).events.subscribe("notify", { signal: subSignal }),
          onEvent: (event) => {
            const payload = parseNotificationEventPayload(event.data)
            if (!payload) return
            void deliverNotification(id, payload)
          },
        })
      }

      onCleanup(() => {
        for (const controller of controllers) {
          controller.abort()
        }
      })
    })
  },
  main(ctx) {
    let provider: ReturnType<typeof ctx.provide<typeof DesktopNotifyIpc.spec>> | undefined
    ctx.log.write("debug", "desktop-notify main started", {
      supported: Notification.isSupported(),
      windows: ctx.windows.list().length,
    })

    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => Notification.isSupported(),
      createNotification: (options) => {
        const n = new Notification(options)
        n.on("failed", (...args) =>
          ctx.log.write("warn", "desktop-notify OS notification failed", {
            title: options.title,
            error: String(args[1] ?? args[0] ?? ""),
          }),
        )
        return n
      },
      focusApp: () => {
        try {
          app.focus({ steal: true })
        } catch {
          app.focus()
        }
      },
      getWindow: (id) => ctx.windows.get(id),
      getFocusedWindow: () => ctx.windows.focused(),
      listWindows: () => ctx.windows.list(),
      emitActivate: (payload, windowId) => {
        provider?.emit("activate", payload, windowId)
      },
      emitToast: (payload, windowId) => {
        provider?.emit("toast", payload, windowId)
      },
    })

    provider = ctx.provide(DesktopNotifyIpc, {
      show: (input, caller) => {
        const result = dispatcher.show(input, caller.window)
        ctx.log.write("debug", "desktop-notify show", {
          id: input.id,
          window: caller.window,
          reason: result.reason,
          shown: result.shown,
        })
        return result
      },
    })

    return () => {
      provider?.dispose()
      dispatcher.dispose()
    }
  },
})
