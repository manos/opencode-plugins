import { createEffect, onCleanup } from "solid-js"
import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Plugin,
  SettingsPage,
  Style,
  createKeyed,
  type MountedSession,
  type PanelTab,
} from "@opencode/plugin/gui"
import { definition } from "./definition"
import css from "./styles.css?inline"
import { SubagentList } from "./subagent-list"
import { buildPillSummary, collectSubagents, type SubagentDataSource } from "./subagents"

const PANEL_TAB_ID = "subagents"
const MAX_SYNC_DEPTH = 3

type ServerData = MountedSession["server"]["data"]

function createDataSource(data: ServerData): SubagentDataSource {
  return {
    family: (id) => data.session.family(id),
    list: () => data.session.list(),
    get: (id) => data.session.get(id),
    status: (id) => data.session.status(id),
    messages: (id) => data.session.message.list(id),
  }
}

function getScopedSet(map: WeakMap<object, Set<string>>, key: object): Set<string> {
  let set = map.get(key)
  if (!set) {
    set = new Set<string>()
    map.set(key, set)
  }
  return set
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const ui = ctx.ui
  ctx.add(Style, css)

  const panelKey = `${ctx.id}:${PANEL_TAB_ID}`
  const syncedByData = new WeakMap<ServerData, Set<string>>()

  // Resync direct children whenever a session is visited or its server data controller changes.
  createEffect(() => {
    const session = ctx.sessions.current()
    if (!session) return
    void session.visit

    const data = session.server.data
    const synced = getScopedSet(syncedByData, data)
    synced.add(session.id)
    void data.session.sync(session.id, { children: true }).catch(() => {
      synced.delete(session.id)
    })
  })

  // Recursively sync discovered descendants (for nested subagents) scoped to the current data controller.
  createEffect(() => {
    const session = ctx.sessions.current()
    if (!session) return

    const data = session.server.data
    const synced = getScopedSet(syncedByData, data)
    const items = collectSubagents({
      rootSessionId: session.id,
      background: session.background,
      source: createDataSource(data),
      includeCompleted: ctx.stores.prefs.value.includeCompleted,
      sort: ctx.stores.prefs.value.sort,
    })

    let finishedSynced = 0
    for (const item of items) {
      if (item.state !== "running") {
        if (finishedSynced >= 6) continue
        finishedSynced += 1
      }
      if (item.depth < MAX_SYNC_DEPTH && !synced.has(item.id)) {
        synced.add(item.id)
        void data.session.sync(item.id, { children: true }).catch(() => {
          synced.delete(item.id)
        })
      }
    }
  })

  // Refresh the parent's children whenever any subagent session is created on the active server.
  createKeyed(
    () => ctx.sessions.current()?.server.data,
    (data) => {
      onCleanup(
        data.on("session.created", (event) => {
          const parentID = event.data.parentID
          if (!parentID) return
          void data.session.sync(parentID, { children: true }).catch(() => undefined)
        }),
      )
    },
  )

  const panelTab: PanelTab = {
    id: PANEL_TAB_ID,
    get title() {
      return ctx.t("panel.title")
    },
    closable: "compact",
  }

  ctx.add(Panel, {
    id: PANEL_TAB_ID,
    region: "side",
    width: "narrow",
    mobile: {
      get title() {
        return ctx.t("panel.title")
      },
      order: 48,
      kind: "menu",
      icon: "sessions-stack",
    },
    list: (input) => (input.open.includes(PANEL_TAB_ID) ? [panelTab] : []),
    render: (props) => <SubagentList session={props.session} mode="panel" />,
  })

  ctx.add(ComposerPill, {
    id: "subagents",
    show: (input) => {
      const prefs = ctx.stores.prefs.value
      const items = collectSubagents({
        rootSessionId: input.session.id,
        background: input.session.background,
        source: createDataSource(input.session.server.data),
        includeCompleted: prefs.includeCompleted,
      })

      const summary = buildPillSummary(items, {
        enabled: prefs.enabled,
        showWhenSingle: prefs.showWhenSingle,
      })
      if (!summary) return undefined

      const icon =
        summary.runningCount > 0
          ? ctx.icons.running
          : summary.failedCount > 0
            ? "circle-x"
            : summary.interruptedCount > 0
              ? "warning"
              : "sessions-stack"

      return {
        label: summary.label,
        title: summary.title,
        icon,
        tone: summary.tone,
      }
    },
    menu: (input) => (
      <SubagentList
        session={input.session}
        mode="popover"
        close={input.close}
        onPinPanel={() => ctx.layout.open(panelKey, input.session)}
      />
    ),
  })

  ctx.add(
    Command,
    (): Command => ({
      id: "toggle-panel",
      title: ctx.t("command.togglePanel"),
      keywords: "subagents tasks agents preview background",
      section: "session",
      slash: { name: "subagents" },
      enabled: !!ctx.sessions.current(),
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.toggle(panelKey, session)
      },
    }),
  )

  ctx.add(MenuItem, (): MenuItem => {
    const session = ctx.sessions.current()
    return {
      menu: "session.panel",
      id: "open-panel",
      title: ctx.t("menu.openPanel"),
      icon: "sessions-stack",
      keybind: `${ctx.id}.toggle-panel`,
      opened: !!session && ctx.layout.state(panelKey, session) !== "closed",
      run: () => {
        if (session) ctx.layout.open(panelKey, session)
      },
    }
  })

  ctx.add(SettingsPage, {
    id: "subagent-preview",
    page: "general",
    get title() {
      return ctx.t("settings.section")
    },
    get entries() {
      return [
        {
          id: "subagent-preview-enabled",
          title: ctx.t("settings.enabled.title"),
          description: ctx.t("settings.enabled.description"),
          keywords: "subagent task background preview pill composer",
        },
        {
          id: "subagent-preview-completed",
          title: ctx.t("settings.completed.title"),
          description: ctx.t("settings.completed.description"),
          keywords: "subagent completed finished history",
        },
        {
          id: "subagent-preview-single",
          title: ctx.t("settings.single.title"),
          description: ctx.t("settings.single.description"),
          keywords: "subagent single one threshold",
        },
      ]
    },
    render: () => (
      <ui.SettingsSection title={ctx.t("settings.section")}>
        <ui.SettingsRow
          id="subagent-preview-enabled"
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
          id="subagent-preview-completed"
          title={ctx.t("settings.completed.title")}
          description={ctx.t("settings.completed.description")}
        >
          <ui.Switch
            label={ctx.t("settings.completed.title")}
            hideLabel
            checked={ctx.stores.prefs.value.includeCompleted}
            onChange={(checked) =>
              ctx.stores.prefs.update((draft) => {
                draft.includeCompleted = checked
              })
            }
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          id="subagent-preview-single"
          title={ctx.t("settings.single.title")}
          description={ctx.t("settings.single.description")}
        >
          <ui.Switch
            label={ctx.t("settings.single.title")}
            hideLabel
            checked={ctx.stores.prefs.value.showWhenSingle}
            onChange={(checked) =>
              ctx.stores.prefs.update((draft) => {
                draft.showWhenSingle = checked
              })
            }
          />
        </ui.SettingsRow>
      </ui.SettingsSection>
    ),
  })
}

export default Plugin.define({
  ...definition,
  setup,
})
