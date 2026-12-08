import { Schema } from "effect"
import { createEffect, untrack } from "solid-js"
import { Plugin, SettingsPage, Store } from "@opencode/plugin/gui"

const Prefs = Schema.Struct({
  enabled: Schema.Boolean,
  unarchiveOnReopen: Schema.Boolean,
  skipRunning: Schema.Boolean,
})

type TrackedTab = {
  serverId: string
  sessionId: string
}

export default Plugin.define({
  stores: {
    prefs: Store.global(Prefs, {
      enabled: true,
      unarchiveOnReopen: true,
      skipRunning: true,
    }),
  },
  i18n: {
    en: {
      "settings.section": "Archive on close",
      "settings.enabled.title": "Archive sessions when tab closes",
      "settings.enabled.description": "Automatically archive root sessions when their tab is closed from the sidebar",
      "settings.unarchiveOnReopen.title": "Unarchive when reopening a tab",
      "settings.unarchiveOnReopen.description":
        "Restore an archived session if you reopen its tab via Cmd+Shift+T or Session Search",
      "settings.skipRunning.title": "Skip running sessions",
      "settings.skipRunning.description": "Leave a session unarchived if it is still running when you close its tab",
    },
  },
  setup(ctx) {
    const ui = ctx.ui

    ctx.add(SettingsPage, {
      id: "archive-on-close",
      page: "general",
      get title() {
        return ctx.t("settings.section")
      },
      get entries() {
        return [
          {
            id: "archive-on-close-enabled",
            title: ctx.t("settings.enabled.title"),
            description: ctx.t("settings.enabled.description"),
            keywords: "archive close tab sidebar session",
          },
          {
            id: "archive-on-close-reopen",
            title: ctx.t("settings.unarchiveOnReopen.title"),
            description: ctx.t("settings.unarchiveOnReopen.description"),
            keywords: "unarchive reopen restore tab session",
          },
          {
            id: "archive-on-close-skip-running",
            title: ctx.t("settings.skipRunning.title"),
            description: ctx.t("settings.skipRunning.description"),
            keywords: "archive running active busy session",
          },
        ]
      },
      render: () => (
        <ui.SettingsSection title={ctx.t("settings.section")}>
          <ui.SettingsRow
            id="archive-on-close-enabled"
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
            id="archive-on-close-reopen"
            title={ctx.t("settings.unarchiveOnReopen.title")}
            description={ctx.t("settings.unarchiveOnReopen.description")}
          >
            <ui.Switch
              label={ctx.t("settings.unarchiveOnReopen.title")}
              hideLabel
              checked={ctx.stores.prefs.value.unarchiveOnReopen}
              onChange={(checked) =>
                ctx.stores.prefs.update((draft) => {
                  draft.unarchiveOnReopen = checked
                })
              }
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="archive-on-close-skip-running"
            title={ctx.t("settings.skipRunning.title")}
            description={ctx.t("settings.skipRunning.description")}
          >
            <ui.Switch
              label={ctx.t("settings.skipRunning.title")}
              hideLabel
              checked={ctx.stores.prefs.value.skipRunning}
              onChange={(checked) =>
                ctx.stores.prefs.update((draft) => {
                  draft.skipRunning = checked
                })
              }
            />
          </ui.SettingsRow>
        </ui.SettingsSection>
      ),
    })

    let initialized = false
    let openTabs = new Map<string, TrackedTab>()

    async function archiveSession(entry: TrackedTab, skipRunning: boolean) {
      const server = ctx.servers.get(entry.serverId)
      if (!server || !server.connected) return

      if (server.data.session.missing(entry.sessionId)) return

      const cached = server.data.session.get(entry.sessionId)
      if (cached?.parentID) return
      if (cached?.time?.archived !== undefined) return
      if (skipRunning && server.data.session.status(entry.sessionId) === "running") return

      try {
        if (!cached) {
          const info = await server.client.session.get({ sessionID: entry.sessionId })
          if (info.parentID || info.time.archived !== undefined) return
        }
        await server.client.session.update({ sessionID: entry.sessionId, archived: true })
      } catch {
        // Ignore races such as a session that was deleted instead of closed.
      }
    }

    async function unarchiveIfNeeded(entry: TrackedTab) {
      const server = ctx.servers.get(entry.serverId)
      if (!server || !server.connected) return

      const cached = server.data.session.get(entry.sessionId)
      if (cached) {
        if (cached.parentID || cached.time.archived === undefined) return
        try {
          await server.client.session.update({ sessionID: entry.sessionId, archived: false })
        } catch {
          // Ignore transient errors when reopening a tab.
        }
        return
      }

      try {
        const info = await server.client.session.get({ sessionID: entry.sessionId })
        if (info.parentID || info.time.archived === undefined) return
        await server.client.session.update({ sessionID: entry.sessionId, archived: false })
      } catch {
        // Ignore transient errors when reopening a tab.
      }
    }

    createEffect(() => {
      const next = new Map<string, TrackedTab>()
      for (const tab of ctx.tabs.list()) {
        if (!tab.session || tab.session.pending) continue
        next.set(tab.session.key, {
          serverId: tab.session.server.id,
          sessionId: tab.session.id,
        })
      }

      if (!initialized) {
        openTabs = next
        initialized = true
        return
      }

      const prefs = untrack(() => ({ ...ctx.stores.prefs.value }))

      if (prefs.enabled) {
        for (const [key, entry] of openTabs) {
          if (!next.has(key)) {
            void archiveSession(entry, prefs.skipRunning)
          }
        }

        if (prefs.unarchiveOnReopen) {
          for (const [key, entry] of next) {
            if (!openTabs.has(key)) {
              void unarchiveIfNeeded(entry)
            }
          }
        }
      }

      openTabs = next
    })
  },
})
