import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import {
  collectSubagents,
  computeElapsedMs,
  formatDuration,
  partitionVisibleSubagents,
  resolveInitialExpanded,
  SUBAGENT_SORTS,
  subagentTimestamp,
  type SubagentDataSource,
  type SubagentItem,
  type SubagentSort,
  type SubagentToolEntry,
} from "./subagents"

export interface SubagentListProps {
  readonly session: MountedSession
  readonly mode: "popover" | "panel"
  readonly close?: () => void
  readonly onPinPanel?: () => void
}

type ServerData = MountedSession["server"]["data"]

const MAX_SYNC_DEPTH = 3
const DEFAULT_MAX_FINISHED = 6
const SORT_LABELS: Record<SubagentSort, string> = {
  newest: "Newest",
  oldest: "Oldest",
  status: "Status",
  duration: "Longest duration",
}
const localDateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
})

function makeDataSource(session: MountedSession): SubagentDataSource {
  const data = session.server.data
  return {
    family: (id) => data.session.family(id),
    list: () => data.session.list(),
    get: (id) => data.session.get(id),
    status: (id) => data.session.status(id),
    messages: (id) => data.session.message.list(id),
  }
}

function toolStatusMark(status: SubagentToolEntry["status"]): string {
  switch (status) {
    case "running":
      return "…"
    case "error":
      return "×"
    case "completed":
      return "✓"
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

export function SubagentList(props: SubagentListProps) {
  const ctx = usePlugin<typeof definition>()
  const [now, setNow] = createSignal(Date.now())
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})
  const [showAllFinished, setShowAllFinished] = createSignal(false)
  const [activeKey, setActiveKey] = createSignal<string | undefined>(undefined)
  const [seededKey, setSeededKey] = createSignal<string | undefined>(undefined)

  // Scoped to the live server data controller + visit so reconnects and revisits resync cleanly.
  const syncedChildrenByData = new WeakMap<ServerData, Set<string>>()
  const syncedMessagesByData = new WeakMap<ServerData, Set<string>>()

  const items = createMemo<SubagentItem[]>(() =>
    collectSubagents({
      rootSessionId: props.session.id,
      background: props.session.background,
      source: makeDataSource(props.session),
      includeCompleted: ctx.stores.prefs.value.includeCompleted,
      sort: ctx.stores.prefs.value.sort,
    }),
  )

  const partitioned = createMemo(() =>
    partitionVisibleSubagents(items(), {
      maxFinished: DEFAULT_MAX_FINISHED,
      showAll: showAllFinished(),
    }),
  )

  const visibleItems = () => partitioned().visible
  const hiddenCount = () => partitioned().hiddenCount

  const itemIds = createMemo<string[]>(
    () => visibleItems().map((item) => item.id),
    [],
    {
      equals: (prev, next) =>
        prev.length === next.length && prev.every((id, idx) => id === next[idx]),
    },
  )

  const itemsById = createMemo(() => {
    const map = new Map<string, SubagentItem>()
    for (const item of items()) {
      map.set(item.id, item)
    }
    return map
  })

  const hasRunning = createMemo(() => items().some((item) => item.state === "running"))

  createEffect(() => {
    if (!hasRunning()) return
    setNow(Date.now())
    const timer = window.setInterval(() => {
      setNow(Date.now())
    }, 1_000)
    onCleanup(() => window.clearInterval(timer))
  })

  // Reset per-session UI state and resync root children whenever the routed session or visit changes.
  createEffect(() => {
    const session = props.session
    const visit = session.visit
    void visit

    const data = session.server.data
    const syncedChildren = getScopedSet(syncedChildrenByData, data)
    syncedChildren.add(session.id)
    void data.session.sync(session.id, { children: true }).catch(() => {
      syncedChildren.delete(session.id)
    })

    if (activeKey() !== session.key) {
      setActiveKey(session.key)
      setSeededKey(undefined)
      setShowAllFinished(false)
      setExpanded({})
    }
  })

  // Seed default expansion once per session when subagents first appear; retain explicit user state afterwards.
  createEffect(() => {
    const key = props.session.key
    if (seededKey() === key) return
    const list = visibleItems()
    if (list.length === 0) return

    const initial = resolveInitialExpanded(list)
    const next: Record<string, boolean> = {}
    for (const id of initial) {
      next[id] = true
    }
    setExpanded(next)
    setSeededKey(key)
  })

  // Sync messages and nested children for currently visible subagents (avoids flooding 50+ historical sessions).
  createEffect(() => {
    const session = props.session
    const data = session.server.data
    const syncedChildren = getScopedSet(syncedChildrenByData, data)
    const syncedMessages = getScopedSet(syncedMessagesByData, data)

    for (const item of visibleItems()) {
      if (!syncedMessages.has(item.id)) {
        syncedMessages.add(item.id)
        void data.session.message.sync(item.id).catch(() => {
          syncedMessages.delete(item.id)
        })
      }
      if (item.depth < MAX_SYNC_DEPTH && !syncedChildren.has(item.id)) {
        syncedChildren.add(item.id)
        void data.session.sync(item.id, { children: true }).catch(() => {
          syncedChildren.delete(item.id)
        })
      }
    }
  })

  const isExpanded = (id: string): boolean => expanded()[id] === true

  const allExpanded = createMemo(() => {
    const ids = itemIds()
    return ids.length > 0 && ids.every((id) => isExpanded(id))
  })

  const toggleRow = (id: string) => {
    const next = !isExpanded(id)
    setExpanded((prev) => ({ ...prev, [id]: next }))
    if (next) {
      void props.session.server.data.session.message.sync(id).catch(() => undefined)
    }
  }

  const toggleAll = () => {
    const target = !allExpanded()
    const next: Record<string, boolean> = {}
    for (const id of itemIds()) {
      next[id] = target
    }
    setExpanded(next)
  }

  const openSession = (childId: string) => {
    ctx.tabs.open({ server: props.session.server.id, id: childId }, { focus: true })
    props.close?.()
  }

  const countsLabel = createMemo(() => {
    const list = items()
    let running = 0
    let failed = 0
    let stopped = 0
    let done = 0
    for (const item of list) {
      if (item.state === "running") running += 1
      else if (item.state === "failed") failed += 1
      else if (item.state === "interrupted") stopped += 1
      else done += 1
    }
    const parts: string[] = []
    if (running > 0) parts.push(`${running} running`)
    if (failed > 0) parts.push(`${failed} failed`)
    if (stopped > 0) parts.push(`${stopped} stopped`)
    if (done > 0) parts.push(`${done} done`)
    return parts.join(" · ")
  })

  return (
    <div data-subagent-preview="" data-mode={props.mode}>
      <div data-sap-header="">
        <div data-sap-heading="">
          <span data-sap-title="">{ctx.t("panel.title")}</span>
          <Show when={countsLabel()}>
            <span data-sap-counts="">{countsLabel()}</span>
          </Show>
        </div>
        <div data-sap-actions="">
          <Show when={itemIds().length > 0}>
            <select
              data-sap-sort=""
              aria-label="Sort subagents"
              value={ctx.stores.prefs.value.sort}
              onChange={(event) => {
                const sort = SUBAGENT_SORTS[event.currentTarget.selectedIndex]
                ctx.stores.prefs.update((draft) => {
                  draft.sort = sort
                })
              }}
            >
              <For each={SUBAGENT_SORTS}>
                {(sort) => <option value={sort}>{SORT_LABELS[sort]}</option>}
              </For>
            </select>
            <button
              type="button"
              data-sap-icon-btn=""
              onClick={toggleAll}
              title={allExpanded() ? "Collapse all" : "Expand all"}
            >
              {allExpanded() ? "Collapse" : "Expand all"}
            </button>
          </Show>
          <Show when={props.mode === "popover" && props.onPinPanel}>
            <button
              type="button"
              data-sap-icon-btn=""
              onClick={() => {
                props.onPinPanel?.()
                props.close?.()
              }}
              title="Pin to side panel"
            >
              <ctx.ui.Icon name="pin" size="small" />
            </button>
          </Show>
        </div>
      </div>

      <div data-sap-list="">
        <Show
          when={itemIds().length > 0}
          fallback={<div data-sap-empty="">No subagents in this session yet.</div>}
        >
          <For each={itemIds()}>
            {(id) => {
              const item = () => itemsById().get(id)
              const rowExpanded = () => isExpanded(id)
              return (
                <Show when={item()}>
                  {(entry) => (
                    <div
                      data-sap-card=""
                      data-state={entry().state}
                      data-expanded={rowExpanded() ? "true" : "false"}
                      style={
                        entry().depth > 0
                          ? { "margin-left": `${Math.min(entry().depth, 3) * 12}px` }
                          : undefined
                      }
                    >
                      <div style={{ display: "flex", "align-items": "center" }}>
                        <button
                          type="button"
                          data-sap-row=""
                          aria-expanded={rowExpanded()}
                          onClick={() => toggleRow(id)}
                        >
                          <span data-sap-chevron="">
                            <ctx.ui.Icon name="chevron-right" size="small" />
                          </span>
                          <span data-sap-dot="" data-state={entry().state} />
                          <span data-sap-main="">
                            <span data-sap-top-line="">
                              <ctx.ui.Tooltip value={<span data-sap-full-name="">{entry().title}</span>}>
                                <span data-sap-name="">{entry().title}</span>
                              </ctx.ui.Tooltip>
                              <Show when={entry().agent}>
                                {(agent) => <span data-sap-agent="" title={agent()}>{agent()}</span>}
                              </Show>
                            </span>
                            <Show when={subagentTimestamp(entry())}>
                              {(time) => <span data-sap-date="">{localDateTime.format(time())}</span>}
                            </Show>
                            <Show when={!rowExpanded() && entry().preview.currentActivity}>
                              <span data-sap-subline="">{entry().preview.currentActivity}</span>
                            </Show>
                          </span>
                          <Show when={entry().startedAt != null}>
                            <span data-sap-meta="">{formatDuration(computeElapsedMs(entry(), now()))}</span>
                          </Show>
                        </button>
                        <button
                          type="button"
                          data-sap-open-btn=""
                          title="Open subagent session"
                          aria-label={`Open ${entry().title}`}
                          onClick={() => openSession(id)}
                        >
                          <ctx.ui.Icon name="arrow-up-right" size="small" />
                        </button>
                      </div>

                      <Show when={rowExpanded()}>
                        <div data-sap-body="">
                          <Show when={entry().preview.error}>
                            {(err) => <div data-sap-error="">{err()}</div>}
                          </Show>

                          <Show when={entry().preview.recentTools.length > 0}>
                            <div data-sap-tools="">
                              <For each={entry().preview.recentTools}>
                                {(tool) => (
                                  <div data-sap-tool="" data-status={tool.status}>
                                    <span data-sap-tool-mark="">{toolStatusMark(tool.status)}</span>
                                    <span data-sap-tool-text="">{tool.summary}</span>
                                  </div>
                                )}
                              </For>
                            </div>
                          </Show>

                          <Show when={entry().preview.latestText}>
                            {(text) => <div data-sap-output="">{text()}</div>}
                          </Show>

                          <Show
                            when={
                              !entry().preview.error &&
                              entry().preview.recentTools.length === 0 &&
                              !entry().preview.latestText
                            }
                          >
                            <div data-sap-subline="">{entry().preview.currentActivity}</div>
                          </Show>

                          <div data-sap-footer="">
                            <span>
                              {entry().preview.toolCount === 1
                                ? "1 tool call"
                                : `${entry().preview.toolCount} tool calls`}
                            </span>
                            <button
                              type="button"
                              data-sap-link=""
                              onClick={() => openSession(id)}
                            >
                              Open session
                              <ctx.ui.Icon name="arrow-up-right" size="small" />
                            </button>
                          </div>
                        </div>
                      </Show>
                    </div>
                  )}
                </Show>
              )
            }}
          </For>
          <Show when={hiddenCount() > 0}>
            <button
              type="button"
              data-sap-more-btn=""
              onClick={() => setShowAllFinished(true)}
            >
              Show {hiddenCount()} more finished
            </button>
          </Show>
          <Show when={showAllFinished() && items().length > DEFAULT_MAX_FINISHED}>
            <button
              type="button"
              data-sap-more-btn=""
              onClick={() => setShowAllFinished(false)}
            >
              Show fewer
            </button>
          </Show>
        </Show>
      </div>
    </div>
  )
}
