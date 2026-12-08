import { Schema } from "effect"
import { createEffect, untrack } from "solid-js"
import { Command, Plugin, SettingsPage, Store, Style } from "@opencode/plugin/gui"
import { SidebarBadgeController } from "./dom"
import { extractCreatedPrUrlsFromMessages } from "./pr-parser"
import { TabPrStatusRpc } from "./rpc"
import css from "./styles.css?inline"
import type { SessionPrQuery, SessionPrStatus } from "./types"

const Prefs = Schema.Struct({
  enabled: Schema.Boolean,
  includeBranchPr: Schema.Boolean,
})

interface CachedSessionUrls {
  readonly urls: string[]
  readonly fetchedAt: number
}

const POLL_INTERVAL_MS = 60_000
const MESSAGE_SCAN_TTL_MS = 120_000
const MAX_MESSAGE_PAGES = 5

export default Plugin.define({
  stores: {
    prefs: Store.global(Prefs, {
      enabled: true,
      includeBranchPr: false,
    }),
  },
  i18n: {
    en: {
      "settings.section": "Tab PR status",
      "settings.enabled.title": "Show PR status on sidebar tabs",
      "settings.enabled.description":
        "Display a colored GitHub pull request icon (and count when >1) at the right edge of each sidebar tab for PRs created in the session",
      "settings.branch.title": "Also include current branch PR",
      "settings.branch.description":
        "Also show the PR for each tab's checked-out non-default Git branch even if it was not created in this session",
      "command.refresh": "Refresh tab PR status",
    },
  },
  setup(ctx) {
    const ui = ctx.ui
    ctx.add(Style, css)

    const controller = new SidebarBadgeController({
      openExternal: (url) => {
        void ctx.system.openExternal(url)
      },
    })
    controller.start()

    const urlCache = new Map<string, CachedSessionUrls>()
    let refreshTimer: number | null = null
    let refreshSeq = 0

    ctx.add(SettingsPage, {
      id: "tab-pr-status",
      page: "general",
      get title() {
        return ctx.t("settings.section")
      },
      get entries() {
        return [
          {
            id: "tab-pr-status-enabled",
            title: ctx.t("settings.enabled.title"),
            description: ctx.t("settings.enabled.description"),
            keywords: "pr pull request github merge branch status sidebar tab badge",
          },
          {
            id: "tab-pr-status-branch",
            title: ctx.t("settings.branch.title"),
            description: ctx.t("settings.branch.description"),
            keywords: "branch git pr pull request worktree",
          },
        ]
      },
      render: () => (
        <ui.SettingsSection title={ctx.t("settings.section")}>
          <ui.SettingsRow
            id="tab-pr-status-enabled"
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
            id="tab-pr-status-branch"
            title={ctx.t("settings.branch.title")}
            description={ctx.t("settings.branch.description")}
          >
            <ui.Switch
              label={ctx.t("settings.branch.title")}
              hideLabel
              checked={ctx.stores.prefs.value.includeBranchPr}
              onChange={(checked) =>
                ctx.stores.prefs.update((draft) => {
                  draft.includeBranchPr = checked
                })
              }
            />
          </ui.SettingsRow>
        </ui.SettingsSection>
      ),
    })

    async function scanSessionPrUrls(
      sessionId: string,
      serverId: string,
      force: boolean,
    ): Promise<string[]> {
      const key = `${serverId}\n${sessionId}`
      const now = Date.now()
      const cached = urlCache.get(key)
      if (!force && cached && now - cached.fetchedAt < MESSAGE_SCAN_TTL_MS) {
        return cached.urls
      }

      const server = ctx.servers.get(serverId)
      if (!server || !server.connected) {
        return cached?.urls ?? []
      }

      const merged = new Set<string>(force ? [] : (cached?.urls ?? []))
      let cursor: string | undefined
      const maxPages = !force && cached ? 1 : MAX_MESSAGE_PAGES
      let anySuccess = false

      for (let page = 0; page < maxPages; page++) {
        try {
          const response = await server.client.message.list(
            cursor
              ? { sessionID: sessionId, limit: 200, cursor }
              : { sessionID: sessionId, limit: 200, order: "desc" },
          )
          anySuccess = true
          const data = response.data
          for (const url of extractCreatedPrUrlsFromMessages(data)) {
            merged.add(url)
          }
          const next = response.cursor?.next ?? undefined
          if (!next || data.length === 0) break
          cursor = next
        } catch {
          break
        }
      }

      if (!anySuccess && cached) {
        return cached.urls
      }

      const urls = [...merged]
      urlCache.set(key, { urls, fetchedAt: Date.now() })
      return urls
    }

    async function refreshAll(force = false): Promise<void> {
      const prefs = untrack(() => ({ ...ctx.stores.prefs.value }))
      if (!prefs.enabled) {
        controller.setEnabled(false)
        return
      }
      controller.setEnabled(true)

      const seq = ++refreshSeq
      const openTabs = untrack(() => ctx.tabs.list())
      const sessionTabs = openTabs
        .map((t) => t.session)
        .filter((s): s is NonNullable<typeof s> => Boolean(s && !s.pending))

      if (sessionTabs.length === 0) {
        controller.setStatuses({})
        return
      }

      const queries: SessionPrQuery[] = await Promise.all(
        sessionTabs.map(async (session) => {
          const prUrls = await scanSessionPrUrls(session.id, session.server.id, force)
          return {
            sessionId: session.id,
            directory: session.location?.directory,
            prUrls,
          }
        }),
      )

      if (seq !== refreshSeq) return

      try {
        const raw = (await ctx.client.rpc(TabPrStatusRpc).batchStatus({
          sessions: queries,
          includeBranchPr: prefs.includeBranchPr,
          force,
        })) as { results?: Record<string, SessionPrStatus> }

        if (seq !== refreshSeq) return
        if (raw?.results) {
          controller.setStatuses(raw.results)
        }
      } catch {
        // Server unavailable or RPC not yet ready; keep last known badges.
      }
    }

    ctx.add(Command, () => ({
      id: "refresh",
      title: ctx.t("command.refresh"),
      keywords: "pr pull request github status refresh tabs sidebar",
      run: () => {
        void refreshAll(true)
      },
    }))

    // Re-scan when a session finishes a turn, switches branch, or moves directory
    const serverUnsubs = new Map<string, Array<() => void>>()
    createEffect(() => {
      const ids = new Set(ctx.servers.list())
      for (const [id, unsubs] of serverUnsubs) {
        if (!ids.has(id)) {
          for (const unsub of unsubs) unsub()
          serverUnsubs.delete(id)
        }
      }
      for (const id of ids) {
        if (serverUnsubs.has(id)) continue
        const server = ctx.servers.get(id)
        if (!server) continue
        const unsubs = [
          server.data.on("session.execution.succeeded", (event) => {
            urlCache.delete(`${id}\n${event.data.sessionID}`)
            void refreshAll(false)
          }),
          server.data.on("session.moved", (event) => {
            urlCache.delete(`${id}\n${event.data.sessionID}`)
            void refreshAll(true)
          }),
          server.data.on("vcs.branch.updated", () => {
            void refreshAll(true)
          }),
        ]
        serverUnsubs.set(id, unsubs)
      }
    })

    // React to open tab changes or settings changes
    createEffect(() => {
      const enabled = ctx.stores.prefs.value.enabled
      const includeBranchPr = ctx.stores.prefs.value.includeBranchPr
      const tabKeys = ctx.tabs
        .list()
        .map((t) => (t.session ? `${t.session.key}:${t.session.location?.directory ?? ""}` : ""))
        .join("|")
      void tabKeys
      void includeBranchPr

      controller.setEnabled(enabled)
      if (!enabled) return
      void refreshAll(false)
    })

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refreshAll(false)
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange)

    refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshAll(false)
      }
    }, POLL_INTERVAL_MS)

    return () => {
      for (const unsubs of serverUnsubs.values()) {
        for (const unsub of unsubs) unsub()
      }
      serverUnsubs.clear()
      document.removeEventListener("visibilitychange", onVisibilityChange)
      if (refreshTimer !== null) {
        window.clearInterval(refreshTimer)
        refreshTimer = null
      }
      controller.dispose()
    }
  },
})
