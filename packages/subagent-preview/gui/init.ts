import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  buildPillSummary,
  collectSubagents,
  isSubagentSort,
  partitionVisibleSubagents,
  resolveInitialExpanded,
  type SubagentDataSource,
  type SubagentItem,
  type SubagentMessageInfo,
  type SubagentSessionInfo,
  type SubagentSort,
  type SubagentWaitingState,
} from "./subagents"
import {
  createSummaryQueue,
  getSummaryAnchor,
  pruneSummaryCache,
  resolveActivePreviewRoot,
  type CachedSummaryEntry,
  type SummaryCatalogModel,
  type SummaryQueueJob,
} from "./summary"
import {
  buildSortOptions,
  DEFAULT_MAX_FINISHED,
  renderSubagentList,
} from "./subagent-list"

interface SubagentPrefs {
  enabled: boolean
  includeCompleted: boolean
  showWhenSingle: boolean
  sort: SubagentSort
  summarizeFinished: boolean
}

interface ServerCache {
  sessions: Map<string, SubagentSessionInfo>
  active: Set<string>
  activeLoaded: boolean
  activeInflight: boolean
  activeRevision: number
  messages: Map<string, SubagentMessageInfo[]>
  syncedChildren: Set<string>
  inflightChildren: Set<string>
  syncedMessages: Set<string>
  inflightMessages: Set<string>
  pendingMessageRefresh: Set<string>
  lastMessageFetchAt: Map<string, number>
  lastMessagesVersion: Map<string, number>
  messageTimers: Map<string, number>
  childrenTimers: Map<string, number>
  knownSubagentIds: Set<string>
}

interface SessionUiState {
  expanded: Record<string, boolean>
  seeded: boolean
  showAllFinished: boolean
}

const PANEL_TAB_ID = "subagents"
const MAX_SYNC_DEPTH = 3
const MESSAGE_FETCH_LIMIT = 40
const CHILD_FETCH_LIMIT = 100
const MESSAGE_POLL_FALLBACK_MS = 3_000
const POPOVER_ACTIVE_WINDOW_MS = 2_500
const POPOVER_PROBE_TIMEOUT_MS = 250
const MAX_CONCURRENT_SUMMARIES = 2
const MAX_STORED_SUMMARIES = 100
const MAX_ATTEMPTED_SUMMARIES = 500
const MAX_VISIBILITY_FAILURES = 2
const SUMMARY_REQUEST_TIMEOUT_SEC = 25

const DEFAULT_PREFS: SubagentPrefs = {
  enabled: true,
  includeCompleted: true,
  showWhenSingle: false,
  sort: "newest",
  summarizeFinished: true,
}

function sessionCompositeKey(serverId: string, sessionId: string): string {
  return `${serverId}\n${sessionId}`
}

function catalogScopeKey(serverId: string, directory?: string): string {
  return `${serverId}\n${directory ?? ""}`
}

const IMMEDIATE_ACTIVITY_EVENTS = new Set<string>([
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.step.ended",
  "session.step.failed",
  "session.text.ended",
  "session.reasoning.ended",
  "session.message.content.updated",
])

const THROTTLED_ACTIVITY_EVENTS = new Set<string>([
  "session.step.started",
  "session.text.started",
  "session.text.delta",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.tool.input.started",
  "session.tool.input.delta",
  "session.tool.input.ended",
  "session.tool.progress",
])

function createServerCache(): ServerCache {
  return {
    sessions: new Map(),
    active: new Set(),
    activeLoaded: false,
    activeInflight: false,
    activeRevision: 0,
    messages: new Map(),
    syncedChildren: new Set(),
    inflightChildren: new Set(),
    syncedMessages: new Set(),
    inflightMessages: new Set(),
    pendingMessageRefresh: new Set(),
    lastMessageFetchAt: new Map(),
    lastMessagesVersion: new Map(),
    messageTimers: new Map(),
    childrenTimers: new Map(),
    knownSubagentIds: new Set(),
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function parseSessionInfo(raw: unknown): SubagentSessionInfo | undefined {
  const obj = asRecord(raw)
  if (!obj) return undefined
  const id = asString(obj.id)
  if (!id) return undefined

  const timeObj = asRecord(obj.time)
  const created = asNumber(timeObj?.created) ?? Date.now()
  const updated = asNumber(timeObj?.updated) ?? created
  const busy = asNumber(timeObj?.busy)
  const idle = asNumber(timeObj?.idle)
  const archived = asNumber(timeObj?.archived)

  const modelObj = asRecord(obj.model)
  const model = modelObj
    ? {
        id: asString(modelObj.id),
        modelID: asString(modelObj.modelID),
        providerID: asString(modelObj.providerID),
        variant: asString(modelObj.variant),
      }
    : undefined

  const outcomeRaw = obj.outcome
  const outcome =
    outcomeRaw === "succeeded" || outcomeRaw === "failed" || outcomeRaw === "interrupted"
      ? outcomeRaw
      : undefined

  return {
    id,
    parentID: asString(obj.parentID),
    title: asString(obj.title),
    agent: asString(obj.agent),
    model,
    outcome,
    time: { created, updated, busy, idle, archived },
  }
}

function sessionFromHost(s: Session, cached: SubagentSessionInfo | undefined, now: number): SubagentSessionInfo {
  const created = cached?.time?.created ?? s.created ?? now
  const updated = Math.max(cached?.time?.updated ?? 0, s.updated ?? 0) || created
  const busy = cached?.time?.busy ?? (s.busy ? (s.created ?? undefined) : undefined)
  const idle = cached?.time?.idle ?? (!s.busy ? (s.updated ?? undefined) : undefined)
  const archived = cached?.time?.archived

  const outcome =
    cached?.outcome ??
    (s.status === "error" || s.lastErrorStatus != null ? "failed" : undefined)

  const model =
    cached?.model ??
    (s.modelId
      ? { id: s.modelId, providerID: s.providerId, variant: s.variant }
      : undefined)

  return {
    id: s.id,
    parentID: cached?.parentID ?? s.parentId,
    title: s.title?.trim() ? s.title : cached?.title,
    agent: s.agent || cached?.agent,
    model,
    outcome,
    time: { created, updated, busy, idle, archived },
  }
}

export default plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions")
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Store = ctx.GetService("Store")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const Popover = ctx.GetService("Popover")
  const I18n = ctx.GetService("I18n")
  const Models = ctx.GetService("Models")

  const prefsStore = Store.Value<SubagentPrefs>("prefs", DEFAULT_PREFS)
  const summariesStore = Store.Value<Record<string, CachedSummaryEntry>>("summaries", {})
  const dataChanged = ctx.CreateSignal()
  const uiChanged = ctx.CreateSignal()

  const caches = new Map<string, ServerCache>()
  const uiStates = new Map<string, SessionUiState>()
  const summaryCache = new Map<string, CachedSummaryEntry>()
  const catalogByScope = new Map<string, SummaryCatalogModel[]>()
  const catalogInflight = new Map<string, Promise<SummaryCatalogModel[]>>()
  const visibleByRoot = new Map<string, Set<string>>()

  interface PopoverLivenessProbe {
    readonly serverId: string
    readonly sessionId: string
    readonly targetUiVer: number
    readonly timer: number
    readonly resolve: (alive: boolean) => void
    readonly promise: Promise<boolean>
  }

  let disposed = false
  let writingSummariesStore = false
  let lastPopoverSession:
    | { serverId: string; sessionId: string; renderedAt: number; uiVer: number }
    | undefined
  let popoverProbe: PopoverLivenessProbe | undefined
  let tickTimer: number | null = null
  let tickCount = 0

  function settlePopoverProbe(alive: boolean): void {
    const active = popoverProbe
    if (!active) return
    popoverProbe = undefined
    clearTimeout(active.timer)
    active.resolve(alive)
  }

  function clearPopoverState(): void {
    lastPopoverSession = undefined
    settlePopoverProbe(false)
  }

  function reloadSummaryCacheFromStore(): void {
    summaryCache.clear()
    const raw = summariesStore.Get() as Record<string, unknown> | null | undefined
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return
    for (const [key, value] of Object.entries(raw)) {
      const entry = asRecord(value)
      const text = asString(entry?.text)
      const anchor = asString(entry?.anchor)
      const updatedAt = asNumber(entry?.updatedAt)
      if (text && anchor && updatedAt != null) {
        summaryCache.set(key, { text, anchor, updatedAt })
      }
    }
  }

  function persistSummaryCache(): void {
    const record: Record<string, CachedSummaryEntry> = {}
    for (const [key, entry] of summaryCache) {
      record[key] = entry
    }
    const pruned = pruneSummaryCache(record, MAX_STORED_SUMMARIES)
    summaryCache.clear()
    for (const [key, entry] of Object.entries(pruned)) {
      summaryCache.set(key, entry)
    }
    writingSummariesStore = true
    try {
      summariesStore.Set(pruned)
    } finally {
      writingSummariesStore = false
    }
  }

  reloadSummaryCacheFromStore()

  function getPrefs(): SubagentPrefs {
    const raw = prefsStore.Get() as Partial<SubagentPrefs> | null | undefined
    return {
      enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_PREFS.enabled,
      includeCompleted:
        typeof raw?.includeCompleted === "boolean"
          ? raw.includeCompleted
          : DEFAULT_PREFS.includeCompleted,
      showWhenSingle:
        typeof raw?.showWhenSingle === "boolean"
          ? raw.showWhenSingle
          : DEFAULT_PREFS.showWhenSingle,
      sort: isSubagentSort(raw?.sort) ? raw.sort : DEFAULT_PREFS.sort,
      summarizeFinished:
        typeof raw?.summarizeFinished === "boolean"
          ? raw.summarizeFinished
          : DEFAULT_PREFS.summarizeFinished,
    }
  }

  function updatePrefs(patch: Partial<SubagentPrefs>): void {
    const current = getPrefs()
    const nextSummarize = patch.summarizeFinished ?? current.summarizeFinished
    if (!nextSummarize) {
      summaryQueue.clearPending()
    }
    prefsStore.Set({
      enabled: patch.enabled ?? current.enabled,
      includeCompleted: patch.includeCompleted ?? current.includeCompleted,
      showWhenSingle: patch.showWhenSingle ?? current.showWhenSingle,
      sort: patch.sort ?? current.sort,
      summarizeFinished: nextSummarize,
    })
    dataChanged.Fire()
  }

  function getCache(serverId: string): ServerCache {
    let cache = caches.get(serverId)
    if (!cache) {
      cache = createServerCache()
      caches.set(serverId, cache)
    }
    return cache
  }

  function getUiState(serverId: string, sessionId: string): SessionUiState {
    const key = sessionCompositeKey(serverId, sessionId)
    let state = uiStates.get(key)
    if (!state) {
      state = { expanded: {}, seeded: false, showAllFinished: false }
      uiStates.set(key, state)
    }
    return state
  }

  function resolveServerId(sessionId: string): string {
    return Sessions.Get(sessionId)?.serverId ?? Servers.Current() ?? "local"
  }

  function resolveDirectory(
    serverId: string,
    sessionId: string,
    rootSessionId?: string,
  ): string | undefined {
    const childDir = Sessions.Get(sessionId, serverId)?.directory
    if (childDir) return childDir
    if (rootSessionId) {
      const rootDir = Sessions.Get(rootSessionId, serverId)?.directory
      if (rootDir) return rootDir
    }
    const routed = Sessions.Routed()
    if (routed && routed.serverId === serverId && routed.directory) return routed.directory
    return undefined
  }

  function isServerConnected(serverId?: string): boolean {
    if (!Server.IsLive()) return false
    if (!serverId) return true
    const info = Servers.List().find((s) => s.key === serverId)
    return info ? info.state === "ready" : true
  }

  function getFallbackCatalog(): SummaryCatalogModel[] {
    return Models.List().map((m) => ({
      providerID: m.providerId,
      id: m.modelId,
      name: m.name,
      enabled: true,
      status: "active",
    }))
  }

  function getCatalogForScope(serverId: string, directory?: string): SummaryCatalogModel[] | undefined {
    const scoped = catalogByScope.get(catalogScopeKey(serverId, directory))
    if (scoped && scoped.length > 0) return scoped
    if (directory) {
      const serverFallback = catalogByScope.get(catalogScopeKey(serverId, ""))
      if (serverFallback && serverFallback.length > 0) return serverFallback
    }
    return undefined
  }

  async function loadCatalog(serverId: string, directory?: string): Promise<SummaryCatalogModel[]> {
    const cached = getCatalogForScope(serverId, directory)
    if (cached) return cached

    const key = catalogScopeKey(serverId, directory)
    const existing = catalogInflight.get(key)
    if (existing) return existing

    if (!isServerConnected(serverId)) {
      return getFallbackCatalog()
    }

    const promise = (async (): Promise<SummaryCatalogModel[]> => {
      try {
        const opts: ServerRequestOptions = { server: serverId }
        if (directory) opts.directory = directory
        const res = await Server.RequestAsync<{ data?: unknown[] } | unknown[]>(
          "GET",
          "/api/model",
          undefined,
          opts,
        )
        if (!disposed && res.ok && res.json) {
          const raw = Array.isArray(res.json)
            ? res.json
            : Array.isArray(res.json.data)
              ? res.json.data
              : []
          const models = raw as SummaryCatalogModel[]
          if (models.length > 0) {
            catalogByScope.set(key, models)
            return models
          }
        }
      } catch {
        // Silent fallback to host Models.List()
      } finally {
        catalogInflight.delete(key)
      }
      return getFallbackCatalog()
    })()

    catalogInflight.set(key, promise)
    return promise
  }

  function recordVisibleSubagents(
    serverId: string,
    rootSessionId: string,
    visible: readonly SubagentItem[],
  ): void {
    const key = sessionCompositeKey(serverId, rootSessionId)
    const ids = new Set<string>()
    for (const item of visible) {
      ids.add(item.id)
    }
    visibleByRoot.set(key, ids)
  }

  function getActivePreviewRoot(
    now = Date.now(),
  ): { readonly serverId: string; readonly sessionId: string } | undefined {
    const routed = Sessions.Routed()
    const panelVisible =
      routed != null && Layout.PanelState(PANEL_TAB_ID, routed.id) === "visible"
    return resolveActivePreviewRoot({
      routed: routed ? { serverId: routed.serverId, sessionId: routed.id } : null,
      panelVisible,
      lastPopover: lastPopoverSession,
      now,
      popoverActiveWindowMs: POPOVER_ACTIVE_WINDOW_MS,
    })
  }

  function isSessionRunning(serverId: string, sessionId: string): boolean {
    const cache = getCache(serverId)
    if (cache.active.has(sessionId)) return true
    const host = Sessions.Get(sessionId, serverId)
    return Boolean(
      host &&
        (host.busy ||
          host.status === "busy" ||
          host.status === "waiting-permission" ||
          host.status === "waiting-question"),
    )
  }

  function getCurrentAnchorForSession(
    serverId: string,
    sessionId: string,
    fallbackFinishedAt?: number,
  ): string | undefined {
    const cache = getCache(serverId)
    const messages = cache.messages.get(sessionId)
    if (!messages || messages.length === 0) return undefined
    const currentInfo = cache.sessions.get(sessionId)
    const currentHost = Sessions.Get(sessionId, serverId)
    const mergedInfo = currentHost
      ? sessionFromHost(currentHost, currentInfo, fallbackFinishedAt ?? Date.now())
      : currentInfo
    const finishedAt = mergedInfo?.time?.idle ?? mergedInfo?.time?.updated ?? fallbackFinishedAt
    return getSummaryAnchor(messages, finishedAt)
  }

  function findVisibleRootForSubagent(serverId: string, sessionId: string): string | undefined {
    const activeRoot = getActivePreviewRoot()
    if (!activeRoot || activeRoot.serverId !== serverId) return undefined
    const visibleIds = visibleByRoot.get(sessionCompositeKey(activeRoot.serverId, activeRoot.sessionId))
    return visibleIds?.has(sessionId) ? activeRoot.sessionId : undefined
  }

  function canPersistSummaryJob(job: SummaryQueueJob): boolean {
    if (disposed || !getPrefs().summarizeFinished) return false
    if (isSessionRunning(job.serverId, job.sessionId)) return false

    const cache = getCache(job.serverId)
    if (!cache.syncedMessages.has(job.sessionId)) return false
    if (
      cache.inflightMessages.has(job.sessionId) ||
      cache.messageTimers.has(job.sessionId) ||
      cache.pendingMessageRefresh.has(job.sessionId)
    ) {
      return false
    }

    const currentInfo = cache.sessions.get(job.sessionId)
    const currentHost = Sessions.Get(job.sessionId, job.serverId)
    if (
      currentInfo?.outcome === "failed" ||
      currentInfo?.time?.archived != null ||
      currentHost?.status === "error" ||
      currentHost?.lastErrorStatus != null
    ) {
      return false
    }

    const currentAnchor = getCurrentAnchorForSession(job.serverId, job.sessionId, job.finishedAt)
    return currentAnchor === job.anchor
  }

  function isSummaryJobEligible(job: SummaryQueueJob): boolean {
    if (!Server.IsLive() || !isServerConnected(job.serverId)) return false
    if (!findVisibleRootForSubagent(job.serverId, job.sessionId)) return false
    return canPersistSummaryJob(job)
  }

  function probePopoverMounted(serverId: string, sessionId: string): Promise<boolean> {
    if (disposed) return Promise.resolve(false)
    if (
      !lastPopoverSession ||
      lastPopoverSession.serverId !== serverId ||
      lastPopoverSession.sessionId !== sessionId
    ) {
      return Promise.resolve(false)
    }

    if (
      popoverProbe &&
      popoverProbe.serverId === serverId &&
      popoverProbe.sessionId === sessionId
    ) {
      return popoverProbe.promise
    }
    if (popoverProbe) {
      settlePopoverProbe(false)
    }

    const targetUiVer = uiChanged.Version() + 1
    let resolveProbe!: (alive: boolean) => void
    const promise = new Promise<boolean>((resolve) => {
      resolveProbe = resolve
    })
    const timer = setTimeout(() => {
      const alive =
        !disposed &&
        lastPopoverSession != null &&
        lastPopoverSession.serverId === serverId &&
        lastPopoverSession.sessionId === sessionId &&
        lastPopoverSession.uiVer >= targetUiVer
      if (!alive) {
        if (
          lastPopoverSession &&
          lastPopoverSession.serverId === serverId &&
          lastPopoverSession.sessionId === sessionId
        ) {
          lastPopoverSession = undefined
        }
        summaryQueue.clearPending()
      }
      settlePopoverProbe(alive)
    }, POPOVER_PROBE_TIMEOUT_MS)

    popoverProbe = {
      serverId,
      sessionId,
      targetUiVer,
      timer,
      resolve: resolveProbe,
      promise,
    }

    uiChanged.Fire()
    return promise
  }

  async function confirmSummarySurfaceVisible(job: SummaryQueueJob): Promise<boolean> {
    if (disposed) return false
    const routed = Sessions.Routed()
    if (!routed || routed.serverId !== job.serverId) return false

    const visibleIds = visibleByRoot.get(sessionCompositeKey(routed.serverId, routed.id))
    if (!visibleIds || !visibleIds.has(job.sessionId)) return false

    if (Layout.PanelState(PANEL_TAB_ID, routed.id) === "visible") {
      return true
    }

    if (
      !lastPopoverSession ||
      lastPopoverSession.serverId !== routed.serverId ||
      lastPopoverSession.sessionId !== routed.id
    ) {
      return false
    }

    const mounted = await probePopoverMounted(routed.serverId, routed.id)
    if (disposed || !mounted) return false

    const currentRouted = Sessions.Routed()
    if (!currentRouted || currentRouted.serverId !== job.serverId || currentRouted.id !== routed.id) {
      return false
    }
    return Boolean(
      visibleByRoot.get(sessionCompositeKey(currentRouted.serverId, currentRouted.id))?.has(job.sessionId),
    )
  }

  function makeDataSource(
    serverId: string,
    now: number,
    summarizeFinished: boolean,
  ): SubagentDataSource {
    const cache = getCache(serverId)
    const merged = new Map<string, SubagentSessionInfo>()

    for (const [id, info] of cache.sessions) {
      merged.set(id, info)
      if (info.parentID) cache.knownSubagentIds.add(id)
    }

    const hostSessions = Sessions.List({ server: serverId })
    const hostById = new Map<string, Session>()
    for (const s of hostSessions) {
      hostById.set(s.id, s)
      if (s.parentId) cache.knownSubagentIds.add(s.id)
      merged.set(s.id, sessionFromHost(s, merged.get(s.id), now))
    }

    const list = Array.from(merged.values())
    const familyIds = list.map((s) => s.id)

    return {
      family: () => familyIds,
      list: () => list,
      get: (id) => merged.get(id),
      status: (id) => {
        const host = hostById.get(id) ?? Sessions.Get(id, serverId)
        if (
          host &&
          (host.busy ||
            host.status === "busy" ||
            host.status === "waiting-permission" ||
            host.status === "waiting-question")
        ) {
          return "running"
        }
        return cache.active.has(id) ? "running" : "idle"
      },
      messages: (id) => cache.messages.get(id) ?? [],
      waiting: (id): SubagentWaitingState | undefined => {
        const host = hostById.get(id) ?? Sessions.Get(id, serverId)
        if (host?.status === "waiting-permission") return "permission"
        if (host?.status === "waiting-question") return "question"
        return undefined
      },
      summary: summarizeFinished
        ? (id) => {
            const entry = summaryCache.get(sessionCompositeKey(serverId, id))
            if (!entry) return undefined
            const messages = cache.messages.get(id)
            if (!messages || messages.length === 0) return undefined
            const info = merged.get(id)
            const finishedAt = info?.time?.idle ?? info?.time?.updated ?? now
            const anchor = getSummaryAnchor(messages, finishedAt)
            return entry.anchor === anchor ? entry.text : undefined
          }
        : undefined,
    }
  }

  function getSubagentsForSession(
    serverId: string,
    sessionId: string,
    prefs: SubagentPrefs,
    now = Date.now(),
  ): SubagentItem[] {
    return collectSubagents({
      rootSessionId: sessionId,
      background: [],
      source: makeDataSource(serverId, now, prefs.summarizeFinished),
      includeCompleted: prefs.includeCompleted,
      sort: prefs.sort,
      now,
    })
  }

  const summaryQueue = createSummaryQueue({
    maxConcurrent: MAX_CONCURRENT_SUMMARIES,
    maxAttempted: MAX_ATTEMPTED_SUMMARIES,
    maxVisibilityFailures: MAX_VISIBILITY_FAILURES,
    isEligible: isSummaryJobEligible,
    canPersist: canPersistSummaryJob,
    confirmVisible: confirmSummarySurfaceVisible,
    hasCachedSummary: (job) => {
      const existing = summaryCache.get(sessionCompositeKey(job.serverId, job.sessionId))
      return Boolean(existing && existing.anchor === job.anchor)
    },
    getMessages: (job) => getCache(job.serverId).messages.get(job.sessionId),
    getPreferredProviderId: (job) =>
      job.preferredProviderID ??
      Sessions.Get(job.sessionId, job.serverId)?.providerId ??
      Sessions.Routed()?.providerId,
    loadCatalog: (job) => loadCatalog(job.serverId, job.directory),
    generate: async (job, model, prompt) => {
      const requestOpts: ServerRequestOptions = {
        server: job.serverId,
        timeout: SUMMARY_REQUEST_TIMEOUT_SEC,
      }
      if (job.directory) requestOpts.directory = job.directory
      const res = await Server.RequestAsync<{ data?: { text?: string }; text?: string }>(
        "POST",
        "/api/experimental/generate/text",
        {
          model: { providerID: model.providerID, id: model.id },
          prompt,
        },
        requestOpts,
      )
      if (disposed || !res.ok || !res.json) return null
      if (typeof res.json.data?.text === "string") return res.json.data.text
      if (typeof res.json.text === "string") return res.json.text
      return null
    },
    onSummary: (job, text) => {
      summaryCache.set(sessionCompositeKey(job.serverId, job.sessionId), {
        text,
        anchor: job.anchor,
        updatedAt: Date.now(),
      })
      persistSummaryCache()
      dataChanged.Fire()
    },
    spawn: (fn) => task.spawn(fn),
  })

  function queueSummaryIfNeeded(
    serverId: string,
    directory: string | undefined,
    item: SubagentItem,
  ): void {
    if (disposed || !Server.IsLive()) return
    if (!getPrefs().summarizeFinished) return
    if (item.state !== "done" && item.state !== "interrupted") return

    const cache = getCache(serverId)
    const messages = cache.messages.get(item.id)
    if (!messages || messages.length === 0) return

    const anchor = getSummaryAnchor(messages, item.finishedAt)
    const enqueued = summaryQueue.enqueue({
      serverId,
      sessionId: item.id,
      directory,
      anchor,
      finishedAt: item.finishedAt,
      title: item.title,
      agent: item.agent,
      state: item.state,
      preferredProviderID: item.providerId,
    })
    if (enqueued && lastPopoverSession) {
      ensureTickTimer()
    }
  }

  function maybeQueueSummaryForVisibleSubagent(serverId: string, sessionId: string): void {
    if (disposed || !Server.IsLive()) return
    const prefs = getPrefs()
    if (!prefs.summarizeFinished) return

    const rootSessionId = findVisibleRootForSubagent(serverId, sessionId)
    if (!rootSessionId) return

    const items = getSubagentsForSession(serverId, rootSessionId, prefs)
    const uiState = getUiState(serverId, rootSessionId)
    const { visible } = partitionVisibleSubagents(items, {
      maxFinished: DEFAULT_MAX_FINISHED,
      showAll: uiState.showAllFinished,
    })
    const item = visible.find((candidate) => candidate.id === sessionId)
    if (!item || (item.state !== "done" && item.state !== "interrupted")) return

    const dir = resolveDirectory(serverId, item.id, rootSessionId)
    queueSummaryIfNeeded(serverId, dir, item)
  }

  function evictSession(serverId: string, sessionId: string): boolean {
    const cache = getCache(serverId)
    const hadSession = cache.sessions.delete(sessionId)
    const hadActive = cache.active.delete(sessionId)
    const hadMessages = cache.messages.delete(sessionId)
    const hadKnown = cache.knownSubagentIds.delete(sessionId)

    if (hadActive) {
      cache.activeRevision += 1
    }

    cache.syncedChildren.delete(sessionId)
    cache.syncedMessages.delete(sessionId)
    cache.pendingMessageRefresh.delete(sessionId)
    cache.lastMessageFetchAt.delete(sessionId)
    cache.lastMessagesVersion.delete(sessionId)

    const msgTimer = cache.messageTimers.get(sessionId)
    if (msgTimer != null) {
      clearTimeout(msgTimer)
      cache.messageTimers.delete(sessionId)
    }
    const childTimer = cache.childrenTimers.get(sessionId)
    if (childTimer != null) {
      clearTimeout(childTimer)
      cache.childrenTimers.delete(sessionId)
    }

    const compositeKey = sessionCompositeKey(serverId, sessionId)
    uiStates.delete(compositeKey)
    visibleByRoot.delete(compositeKey)
    const serverPrefix = `${serverId}\n`
    for (const [rootKey, ids] of visibleByRoot) {
      if (rootKey.startsWith(serverPrefix)) {
        ids.delete(sessionId)
      }
    }
    if (lastPopoverSession?.serverId === serverId && lastPopoverSession?.sessionId === sessionId) {
      clearPopoverState()
    }

    summaryQueue.removeSession(serverId, sessionId, { clearAttempted: true })
    if (summaryCache.delete(compositeKey)) {
      persistSummaryCache()
    }

    return hadSession || hadActive || hadMessages || hadKnown
  }

  function fetchActive(serverId: string): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    if (cache.activeInflight) return
    cache.activeInflight = true
    cache.activeRevision += 1
    const requestRevision = cache.activeRevision

    task.spawn(async () => {
      try {
        const res = await Server.RequestAsync<{ data?: Record<string, { type?: string }> }>(
          "GET",
          "/api/session/active",
          undefined,
          { server: serverId },
        )
        if (disposed || cache.activeRevision !== requestRevision) return
        if (res.ok && res.json) {
          const payload = asRecord(res.json.data) ?? asRecord(res.json)
          if (payload) {
            cache.active.clear()
            for (const [sid, entry] of Object.entries(payload)) {
              const rec = asRecord(entry)
              if (rec?.type === "running" || entry === "running") {
                cache.active.add(sid)
              }
            }
            cache.activeLoaded = true
            dataChanged.Fire()
          }
        }
      } finally {
        cache.activeInflight = false
      }
    })
  }

  function fetchSessionInfo(serverId: string, sessionId: string): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)

    task.spawn(async () => {
      const res = await Server.RequestAsync<{ data?: unknown }>(
        "GET",
        `/api/session/${Server.EncodeUri(sessionId)}`,
        undefined,
        { server: serverId },
      )
      if (disposed || !res.ok || !res.json) return
      const parsed = parseSessionInfo(res.json.data ?? res.json)
      if (!parsed) return
      cache.sessions.set(parsed.id, parsed)
      if (parsed.parentID) cache.knownSubagentIds.add(parsed.id)
      dataChanged.Fire()
    })
  }

  function fetchChildren(serverId: string, parentId: string, depth = 0): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    if (cache.inflightChildren.has(parentId)) return
    cache.inflightChildren.add(parentId)
    cache.syncedChildren.add(parentId)

    task.spawn(async () => {
      try {
        const res = await Server.RequestAsync<{
          data?: unknown[]
          cursor?: { previous?: string | null; next?: string | null }
        }>(
          "GET",
          `/api/session?parentID=${Server.EncodeUri(parentId)}&order=desc&limit=${CHILD_FETCH_LIMIT}`,
          undefined,
          { server: serverId },
        )
        if (disposed) return
        if (!res.ok) {
          cache.syncedChildren.delete(parentId)
          return
        }
        const rawList = Array.isArray(res.json?.data) ? res.json.data : []
        const isComplete = !res.json?.cursor?.next && rawList.length < CHILD_FETCH_LIMIT
        let changed = false
        const discovered: SubagentSessionInfo[] = []
        const returnedIds = new Set<string>()
        for (const raw of rawList) {
          const parsed = parseSessionInfo(raw)
          if (!parsed) continue
          returnedIds.add(parsed.id)
          cache.sessions.set(parsed.id, parsed)
          if (parsed.parentID) cache.knownSubagentIds.add(parsed.id)
          discovered.push(parsed)
          changed = true
        }

        if (isComplete) {
          const staleIds: string[] = []
          for (const [id, existing] of cache.sessions) {
            if (existing.parentID === parentId && !returnedIds.has(id)) {
              staleIds.push(id)
            }
          }
          for (const staleId of staleIds) {
            if (evictSession(serverId, staleId)) {
              changed = true
            }
          }
        }

        if (changed) {
          dataChanged.Fire()
        }

        // Recursively fetch nested grandchildren for active and recent finished children.
        if (depth < MAX_SYNC_DEPTH) {
          let finishedQueued = 0
          for (const child of discovered) {
            if (child.time?.archived != null) continue
            const isRunning = cache.active.has(child.id) || Sessions.Get(child.id, serverId)?.busy === true
            if (!isRunning) {
              if (finishedQueued >= DEFAULT_MAX_FINISHED) continue
              finishedQueued += 1
            }
            if (!cache.syncedChildren.has(child.id)) {
              fetchChildren(serverId, child.id, depth + 1)
            }
          }
        }
      } finally {
        cache.inflightChildren.delete(parentId)
      }
    })
  }

  function scheduleChildrenRefresh(serverId: string, parentId: string, delayMs = 200): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    const existing = cache.childrenTimers.get(parentId)
    if (existing != null) clearTimeout(existing)
    const timerId = setTimeout(() => {
      cache.childrenTimers.delete(parentId)
      fetchChildren(serverId, parentId)
    }, delayMs)
    cache.childrenTimers.set(parentId, timerId)
  }

  function fetchMessages(serverId: string, sessionId: string): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    if (cache.inflightMessages.has(sessionId)) {
      cache.pendingMessageRefresh.add(sessionId)
      return
    }
    cache.pendingMessageRefresh.delete(sessionId)
    cache.inflightMessages.add(sessionId)
    cache.syncedMessages.add(sessionId)
    cache.lastMessageFetchAt.set(sessionId, Date.now())

    task.spawn(async () => {
      let fetchedOk = false
      try {
        const res = await Server.RequestAsync<{ data?: SubagentMessageInfo[] }>(
          "GET",
          `/api/session/${Server.EncodeUri(sessionId)}/message?limit=${MESSAGE_FETCH_LIMIT}&order=desc`,
          undefined,
          { server: serverId },
        )
        if (disposed) return
        if (!res.ok) {
          cache.syncedMessages.delete(sessionId)
          return
        }
        const rawList = Array.isArray(res.json?.data) ? res.json.data : []
        // Server returns newest-first for order=desc; reverse into chronological order for preview extraction.
        const chronological = rawList.slice().reverse()
        cache.messages.set(sessionId, chronological)
        fetchedOk = true
        dataChanged.Fire()
      } finally {
        cache.inflightMessages.delete(sessionId)
        if (!disposed && cache.pendingMessageRefresh.delete(sessionId)) {
          fetchMessages(serverId, sessionId)
        } else if (fetchedOk && !disposed) {
          maybeQueueSummaryForVisibleSubagent(serverId, sessionId)
        }
      }
    })
  }

  function scheduleMessagesRefresh(serverId: string, sessionId: string, delayMs: number): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    const existing = cache.messageTimers.get(sessionId)
    if (existing != null) {
      if (delayMs >= 500) return
      clearTimeout(existing)
    }
    const timerId = setTimeout(() => {
      cache.messageTimers.delete(sessionId)
      fetchMessages(serverId, sessionId)
    }, delayMs)
    cache.messageTimers.set(sessionId, timerId)
  }

  function ensureRootSynced(serverId: string, rootSessionId: string): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    const needsActive = !cache.activeLoaded && !cache.activeInflight
    const needsChildren =
      !cache.syncedChildren.has(rootSessionId) && !cache.inflightChildren.has(rootSessionId)
    if (!needsActive && !needsChildren) return

    task.defer(() => {
      if (disposed) return
      if (!cache.activeLoaded && !cache.activeInflight) {
        fetchActive(serverId)
      }
      if (!cache.syncedChildren.has(rootSessionId) && !cache.inflightChildren.has(rootSessionId)) {
        fetchChildren(serverId, rootSessionId, 0)
      }
    })
  }

  function ensureVisibleSynced(
    serverId: string,
    rootSessionId: string,
    visible: readonly SubagentItem[],
  ): void {
    if (disposed || !Server.IsLive()) return
    const cache = getCache(serverId)
    const needMsgs: string[] = []
    const needChildren: Array<{ id: string; depth: number }> = []
    const needSummaries: SubagentItem[] = []
    const summarizeFinished = getPrefs().summarizeFinished

    for (const item of visible) {
      const messagesSynced = cache.syncedMessages.has(item.id)
      const messagesBusy =
        cache.inflightMessages.has(item.id) ||
        cache.messageTimers.has(item.id) ||
        cache.pendingMessageRefresh.has(item.id)

      if (!messagesSynced && !cache.inflightMessages.has(item.id)) {
        needMsgs.push(item.id)
      } else if (
        summarizeFinished &&
        messagesSynced &&
        !messagesBusy &&
        (item.state === "done" || item.state === "interrupted")
      ) {
        needSummaries.push(item)
      }

      if (
        item.depth < MAX_SYNC_DEPTH &&
        !cache.syncedChildren.has(item.id) &&
        !cache.inflightChildren.has(item.id)
      ) {
        needChildren.push({ id: item.id, depth: item.depth + 1 })
      }
    }

    if (needMsgs.length === 0 && needChildren.length === 0 && needSummaries.length === 0) return

    task.defer(() => {
      if (disposed) return
      for (const id of needMsgs) {
        fetchMessages(serverId, id)
      }
      for (const entry of needChildren) {
        fetchChildren(serverId, entry.id, entry.depth)
      }
      for (const item of needSummaries) {
        const dir = resolveDirectory(serverId, item.id, rootSessionId)
        queueSummaryIfNeeded(serverId, dir, item)
      }
    })
  }

  function ensureTickTimer(): void {
    if (disposed || tickTimer != null) return
    tickTimer = setInterval(() => {
      if (disposed) return
      const now = Date.now()
      const target = getActivePreviewRoot(now)

      if (!target) {
        if (tickTimer != null) {
          clearInterval(tickTimer)
          tickTimer = null
        }
        return
      }

      const prefs = getPrefs()
      const items = getSubagentsForSession(target.serverId, target.sessionId, prefs, now)
      const running = items.filter((item) => item.state === "running")
      const popoverActive =
        lastPopoverSession != null &&
        lastPopoverSession.serverId === target.serverId &&
        lastPopoverSession.sessionId === target.sessionId &&
        now - lastPopoverSession.renderedAt < POPOVER_ACTIVE_WINDOW_MS
      const keepAliveForPopoverSummaries =
        popoverActive && (summaryQueue.pendingCount > 0 || summaryQueue.inflightCount > 0)

      if (running.length === 0 && !keepAliveForPopoverSummaries) {
        if (tickTimer != null) {
          clearInterval(tickTimer)
          tickTimer = null
        }
        return
      }

      tickCount += 1
      uiChanged.Fire()

      if (running.length > 0 && tickCount % 3 === 0) {
        const cache = getCache(target.serverId)
        for (const item of running) {
          const lastAt = cache.lastMessageFetchAt.get(item.id) ?? 0
          if (now - lastAt >= MESSAGE_POLL_FALLBACK_MS) {
            fetchMessages(target.serverId, item.id)
          }
        }
      }
    }, 1_000)
  }

  function formatModelLabel(item: SubagentItem): string | undefined {
    if (!item.model) return undefined
    if (item.providerId) {
      const info = Models.Get(item.providerId, item.model)
      if (info?.modelName) return info.modelName
    }
    return item.model
  }

  function buildListView(
    view: View,
    opts: {
      readonly serverId: string
      readonly sessionId: string
      readonly mode: "popover" | "panel"
      readonly onOpenSession: (id: string) => void
      readonly onPinPanel?: () => void
    },
  ): UiNode | null {
    const { serverId, sessionId, mode, onOpenSession, onPinPanel } = opts
    ensureRootSynced(serverId, sessionId)

    const now = Date.now()
    const dataVer = dataChanged.Version()
    const uiVer = uiChanged.Version()
    const prefsVer = prefsStore.Version()
    const summariesVer = summariesStore.Version()
    const localeId = I18n.Locale().id
    const dark = view.dark

    if (mode === "popover") {
      lastPopoverSession = { serverId, sessionId, renderedAt: now, uiVer }
      if (
        popoverProbe &&
        popoverProbe.serverId === serverId &&
        popoverProbe.sessionId === sessionId &&
        uiVer >= popoverProbe.targetUiVer
      ) {
        settlePopoverProbe(true)
      }
    }

    const memoKey = `sap-list:${mode}:${serverId}:${sessionId}`
    const memoVersion = `${dataVer}:${uiVer}:${prefsVer}:${summariesVer}:${localeId}:${dark}`

    return view.Memo(memoKey, memoVersion, () => {
      const prefs = getPrefs()
      const items = getSubagentsForSession(serverId, sessionId, prefs, now)
      const uiState = getUiState(serverId, sessionId)
      const { visible, hiddenCount } = partitionVisibleSubagents(items, {
        maxFinished: DEFAULT_MAX_FINISHED,
        showAll: uiState.showAllFinished,
      })

      recordVisibleSubagents(serverId, sessionId, visible)

      if (!uiState.seeded && visible.length > 0) {
        const initial = resolveInitialExpanded(visible)
        const next: Record<string, boolean> = {}
        for (const id of initial) {
          next[id] = true
        }
        uiState.expanded = next
        uiState.seeded = true
      }

      ensureVisibleSynced(serverId, sessionId, visible)

      if (items.some((item) => item.state === "running")) {
        ensureTickTimer()
      }

      return renderSubagentList({
        view,
        i18n: I18n,
        mode,
        items,
        visible,
        hiddenCount,
        showAllFinished: uiState.showAllFinished,
        sort: prefs.sort,
        now,
        expanded: uiState.expanded,
        formatModel: formatModelLabel,
        onChangeSort: (nextSort) => {
          summaryQueue.resetVisibilityFailures()
          updatePrefs({ sort: nextSort })
        },
        onToggleRow: (id) => {
          summaryQueue.resetVisibilityFailures()
          const next = uiState.expanded[id] !== true
          uiState.expanded = { ...uiState.expanded, [id]: next }
          uiChanged.Fire()
          if (next) {
            fetchMessages(serverId, id)
          }
        },
        onToggleAll: (expand) => {
          summaryQueue.resetVisibilityFailures()
          const next: Record<string, boolean> = { ...uiState.expanded }
          for (const item of visible) {
            next[item.id] = expand
          }
          uiState.expanded = next
          uiChanged.Fire()
        },
        onToggleShowAll: (showAll) => {
          summaryQueue.resetVisibilityFailures()
          uiState.showAllFinished = showAll
          uiChanged.Fire()
        },
        onOpenSession,
        onPinPanel,
      })
    })
  }

  // Subscribe to host & server reactivity ---------------------------------------------------------

  prefsStore.Changed.Connect(() => {
    if (!getPrefs().summarizeFinished) {
      summaryQueue.clearPending()
    }
    dataChanged.Fire()
  })

  summariesStore.Changed.Connect(() => {
    if (writingSummariesStore) return
    reloadSummaryCacheFromStore()
    dataChanged.Fire()
  })

  I18n.Changed.Connect(() => {
    dataChanged.Fire()
  })

  Models.Changed.Connect(() => {
    catalogByScope.clear()
    uiChanged.Fire()
  })

  Sessions.RoutedChanged.Connect((session) => {
    clearPopoverState()
    summaryQueue.clearPending()
    summaryQueue.resetVisibilityFailures()
    if (session) {
      const cache = getCache(session.serverId)
      cache.syncedChildren.delete(session.id)
      fetchActive(session.serverId)
      fetchChildren(session.serverId, session.id, 0)
    }
    dataChanged.Fire()
  })

  Sessions.Changed.Connect((session) => {
    const cache = getCache(session.serverId)
    const wasActive = cache.active.has(session.id)
    const isBusy =
      session.busy ||
      session.status === "busy" ||
      session.status === "waiting-permission" ||
      session.status === "waiting-question"

    if (session.parentId) {
      cache.knownSubagentIds.add(session.id)
    }

    if (isBusy) {
      if (!wasActive) {
        cache.active.add(session.id)
        cache.activeRevision += 1
      }
      summaryQueue.removeSession(session.serverId, session.id)
    } else {
      if (wasActive) {
        cache.active.delete(session.id)
        cache.activeRevision += 1
      }
      const isSubagent = cache.knownSubagentIds.has(session.id)
      const cached = cache.sessions.get(session.id)
      if (isSubagent && (wasActive || !cached)) {
        fetchSessionInfo(session.serverId, session.id)
        scheduleMessagesRefresh(session.serverId, session.id, 200)
      }
    }

    if (cache.knownSubagentIds.has(session.id)) {
      const prevMsgVer = cache.lastMessagesVersion.get(session.id)
      if (prevMsgVer !== session.messagesVersion) {
        cache.lastMessagesVersion.set(session.id, session.messagesVersion)
        if (prevMsgVer != null) {
          scheduleMessagesRefresh(session.serverId, session.id, 400)
        }
      }
    }

    dataChanged.Fire()
  })

  function syncOpenSessions(): void {
    const syncedServers = new Set<string>()
    const routed = Sessions.Routed()
    const targets: Session[] = []
    if (routed) targets.push(routed)
    for (const open of Sessions.Open()) {
      if (!routed || open.id !== routed.id || open.serverId !== routed.serverId) {
        targets.push(open)
      }
    }
    for (const session of targets) {
      if (!syncedServers.has(session.serverId)) {
        syncedServers.add(session.serverId)
        fetchActive(session.serverId)
      }
      fetchChildren(session.serverId, session.id, 0)
    }
  }

  Server.Connected.Connect((connected) => {
    if (!connected) return
    catalogByScope.clear()
    for (const cache of caches.values()) {
      cache.activeLoaded = false
      cache.syncedChildren.clear()
      cache.syncedMessages.clear()
    }
    syncOpenSessions()
    dataChanged.Fire()
  })

  Server.OnEvent("session.", { allServers: true }).Connect((event) => {
    const serverId = event.server ?? event.serverId ?? Servers.Current() ?? "local"
    const cache = getCache(serverId)
    const data = asRecord(event.data)
    if (!data) return

    const sessionId = asString(data.sessionID) ?? asString(data.id)
    const now = Date.now()

    switch (event.type) {
      case "session.created": {
        const parentID = asString(data.parentID)
        if (!sessionId || !parentID) return
        cache.knownSubagentIds.add(sessionId)
        const modelObj = asRecord(data.model)
        const existing = cache.sessions.get(sessionId)
        cache.sessions.set(sessionId, {
          id: sessionId,
          parentID,
          title: asString(data.title) ?? existing?.title,
          agent: asString(data.agent) ?? existing?.agent,
          model: modelObj
            ? {
                id: asString(modelObj.id),
                modelID: asString(modelObj.modelID),
                providerID: asString(modelObj.providerID),
                variant: asString(modelObj.variant),
              }
            : existing?.model,
          outcome: existing?.outcome,
          time: existing?.time ?? { created: now, updated: now },
        })
        scheduleChildrenRefresh(serverId, parentID, 200)
        dataChanged.Fire()
        return
      }

      case "session.renamed": {
        if (!sessionId) return
        const title = asString(data.title)
        const existing = cache.sessions.get(sessionId)
        if (existing && title) {
          cache.sessions.set(sessionId, { ...existing, title })
          dataChanged.Fire()
        }
        return
      }

      case "session.agent.selected": {
        if (!sessionId) return
        const agent = asString(data.agent)
        const existing = cache.sessions.get(sessionId)
        if (existing && agent) {
          cache.sessions.set(sessionId, { ...existing, agent })
          dataChanged.Fire()
        }
        return
      }

      case "session.model.selected": {
        if (!sessionId) return
        const modelObj = asRecord(data.model)
        const existing = cache.sessions.get(sessionId)
        if (existing && modelObj) {
          cache.sessions.set(sessionId, {
            ...existing,
            model: {
              id: asString(modelObj.id),
              modelID: asString(modelObj.modelID),
              providerID: asString(modelObj.providerID),
              variant: asString(modelObj.variant),
            },
          })
          dataChanged.Fire()
        }
        return
      }

      case "session.archived": {
        if (!sessionId) return
        const existing = cache.sessions.get(sessionId)
        if (cache.active.delete(sessionId)) {
          cache.activeRevision += 1
        }
        if (existing) {
          cache.sessions.set(sessionId, {
            ...existing,
            time: {
              created: existing.time?.created ?? now,
              updated: now,
              busy: existing.time?.busy,
              idle: existing.time?.idle,
              archived: now,
            },
          })
          dataChanged.Fire()
        }
        return
      }

      case "session.unarchived": {
        if (!sessionId) return
        const existing = cache.sessions.get(sessionId)
        if (existing) {
          cache.sessions.set(sessionId, {
            ...existing,
            time: {
              created: existing.time?.created ?? now,
              updated: now,
              busy: existing.time?.busy,
              idle: existing.time?.idle,
              archived: undefined,
            },
          })
          dataChanged.Fire()
        }
        return
      }

      case "session.deleted": {
        if (!sessionId) return
        if (evictSession(serverId, sessionId)) {
          dataChanged.Fire()
        }
        return
      }

      case "session.execution.started": {
        if (!sessionId) return
        cache.activeRevision += 1
        cache.active.add(sessionId)
        summaryQueue.removeSession(serverId, sessionId)
        const existing = cache.sessions.get(sessionId)
        if (existing) {
          cache.sessions.set(sessionId, {
            ...existing,
            outcome: undefined,
            time: {
              created: existing.time?.created ?? now,
              updated: now,
              busy: existing.time?.busy ?? now,
              idle: undefined,
              archived: existing.time?.archived,
            },
          })
        }
        if (cache.knownSubagentIds.has(sessionId)) {
          scheduleMessagesRefresh(serverId, sessionId, 400)
        }
        dataChanged.Fire()
        return
      }

      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted": {
        if (!sessionId) return
        cache.activeRevision += 1
        cache.active.delete(sessionId)
        const outcome: "succeeded" | "failed" | "interrupted" =
          event.type === "session.execution.failed"
            ? "failed"
            : event.type === "session.execution.interrupted"
              ? "interrupted"
              : "succeeded"
        const existing = cache.sessions.get(sessionId)
        if (existing) {
          cache.sessions.set(sessionId, {
            ...existing,
            outcome,
            time: {
              created: existing.time?.created ?? now,
              updated: now,
              busy: existing.time?.busy,
              idle: now,
              archived: existing.time?.archived,
            },
          })
        }
        if (cache.knownSubagentIds.has(sessionId)) {
          fetchSessionInfo(serverId, sessionId)
          scheduleMessagesRefresh(serverId, sessionId, 200)
        }
        dataChanged.Fire()
        return
      }

      case "session.status": {
        if (!sessionId) return
        cache.activeRevision += 1
        const statusObj = asRecord(data.status)
        const statusType = asString(statusObj?.type)
        if (statusType === "busy" || statusType === "retry") {
          cache.active.add(sessionId)
          summaryQueue.removeSession(serverId, sessionId)
        } else if (statusType === "idle") {
          cache.active.delete(sessionId)
          if (cache.knownSubagentIds.has(sessionId)) {
            fetchSessionInfo(serverId, sessionId)
            scheduleMessagesRefresh(serverId, sessionId, 250)
          }
        }
        dataChanged.Fire()
        return
      }

      case "session.idle": {
        if (!sessionId) return
        cache.activeRevision += 1
        cache.active.delete(sessionId)
        if (cache.knownSubagentIds.has(sessionId)) {
          fetchSessionInfo(serverId, sessionId)
          scheduleMessagesRefresh(serverId, sessionId, 250)
        }
        dataChanged.Fire()
        return
      }

      case "session.updated": {
        if (!sessionId) return
        if (cache.knownSubagentIds.has(sessionId) || cache.sessions.has(sessionId)) {
          fetchSessionInfo(serverId, sessionId)
        }
        return
      }

      default: {
        if (!sessionId || !cache.knownSubagentIds.has(sessionId)) return
        if (IMMEDIATE_ACTIVITY_EVENTS.has(event.type)) {
          scheduleMessagesRefresh(serverId, sessionId, 250)
        } else if (THROTTLED_ACTIVITY_EVENTS.has(event.type)) {
          scheduleMessagesRefresh(serverId, sessionId, 1_000)
        }
      }
    }
  })

  // Seed initial sync for currently open / routed sessions on startup -----------------------------
  syncOpenSessions()

  // Cleanup timers and pending summary tasks on reload / disable / window close -----------------
  ctx.Disposing.Connect(() => {
    disposed = true
    clearPopoverState()
    if (tickTimer != null) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    summaryQueue.dispose()
    catalogInflight.clear()
    for (const cache of caches.values()) {
      for (const timerId of cache.messageTimers.values()) clearTimeout(timerId)
      for (const timerId of cache.childrenTimers.values()) clearTimeout(timerId)
      cache.messageTimers.clear()
      cache.childrenTimers.clear()
      cache.pendingMessageRefresh.clear()
    }
  })

  // Contributions ---------------------------------------------------------------------------------

  ctx.AddPanel({
    id: PANEL_TAB_ID,
    title: I18n.T("panel.title"),
    description: I18n.T("panel.description"),
    icon: "task",
    width: 340,
    pane: "side",
    mobile: {
      title: I18n.T("panel.title"),
      order: 48,
      kind: "menu",
      icon: "task",
    },
    onFocus: (props) => {
      summaryQueue.resetVisibilityFailures()
      const serverId = resolveServerId(props.sessionId)
      fetchActive(serverId)
      fetchChildren(serverId, props.sessionId, 0)
    },
    onClose: (props) => {
      const serverId = resolveServerId(props.sessionId)
      const active = getActivePreviewRoot()
      if (!active || active.serverId !== serverId || active.sessionId !== props.sessionId) {
        summaryQueue.clearPending()
      }
    },
    render: (view, props) => {
      const serverId = resolveServerId(props.sessionId)
      return buildListView(view, {
        serverId,
        sessionId: props.sessionId,
        mode: "panel",
        onOpenSession: (childId) => {
          Tabs.Open({ server: serverId, sessionId: childId, focus: true })
        },
      })
    },
  })

  ctx.AddComposerPill({
    id: "subagents",
    show: (props) => {
      const prefs = getPrefs()
      if (!prefs.enabled) return null

      const serverId = resolveServerId(props.sessionId)
      const items = getSubagentsForSession(serverId, props.sessionId, prefs)
      const summary = buildPillSummary(items, {
        enabled: prefs.enabled,
        showWhenSingle: prefs.showWhenSingle,
      })
      if (!summary) return null

      const icon: IconName =
        summary.runningCount > 0
          ? "running"
          : summary.failedCount > 0
            ? "circle-x"
            : summary.interruptedCount > 0
              ? "warning"
              : "task"

      return {
        label: summary.label,
        title: summary.title,
        icon,
        tone: summary.tone,
      }
    },
    renderMenu: (view, props) => {
      const serverId = resolveServerId(props.sessionId)
      return buildListView(view, {
        serverId,
        sessionId: props.sessionId,
        mode: "popover",
        onPinPanel: () => {
          summaryQueue.resetVisibilityFailures()
          clearPopoverState()
          Layout.OpenPanel(PANEL_TAB_ID, { sessionId: props.sessionId })
          Popover.Close()
        },
        onOpenSession: (childId) => {
          clearPopoverState()
          Tabs.Open({ server: serverId, sessionId: childId, focus: true })
          Popover.Close()
        },
      })
    },
  })

  ctx.AddCommand({
    id: "toggle-panel",
    title: I18n.T("command.togglePanel"),
    keywords: "subagents tasks agents preview background",
    section: "session",
    slash: { name: "subagents" },
    requiresSession: true,
    enabled: () => Sessions.Routed() != null,
    run: () => {
      const session = Sessions.Routed()
      if (session) {
        Layout.TogglePanel(PANEL_TAB_ID, { sessionId: session.id })
      }
    },
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "open-panel",
    title: I18n.T("menu.openPanel"),
    icon: "task",
    keybind: `${ctx.id}.toggle-panel`,
    opened: (sessionId) => Layout.PanelState(PANEL_TAB_ID, sessionId) !== "closed",
    run: (sessionId) => {
      const targetId = sessionId ?? Sessions.Routed()?.id
      if (targetId) {
        Layout.OpenPanel(PANEL_TAB_ID, { sessionId: targetId })
      }
    },
  })

  ctx.AddSettingsPage({
    id: "subagent-preview",
    page: "general",
    title: I18n.T("settings.section"),
    entries: [
      {
        id: "subagent-preview-enabled",
        title: I18n.T("settings.enabled.title"),
        description: I18n.T("settings.enabled.description"),
        keywords: "subagent task background preview pill composer",
      },
      {
        id: "subagent-preview-completed",
        title: I18n.T("settings.completed.title"),
        description: I18n.T("settings.completed.description"),
        keywords: "subagent completed finished history",
      },
      {
        id: "subagent-preview-single",
        title: I18n.T("settings.single.title"),
        description: I18n.T("settings.single.description"),
        keywords: "subagent single one threshold",
      },
      {
        id: "subagent-preview-sort",
        title: I18n.T("settings.sort.title"),
        description: I18n.T("settings.sort.description"),
        keywords: "subagent sort order newest oldest status duration",
      },
      {
        id: "subagent-preview-summarize",
        title: I18n.T("settings.summarize.title"),
        description: I18n.T("settings.summarize.description"),
        keywords: "subagent summary summarize fast model finished completed",
      },
    ],
    render: (view) => {
      const prefs = getPrefs()
      const version = `${prefsStore.Version()}:${I18n.Locale().id}:${view.dark}`
      return view.Memo("sap-settings", version, () =>
        ui.settingsList({ title: I18n.T("settings.section") }, [
          ui.settingsRow(
            {
              id: "subagent-preview-enabled",
              title: I18n.T("settings.enabled.title"),
              description: I18n.T("settings.enabled.description"),
            },
            ui.switch({
              label: I18n.T("settings.enabled.title"),
              checked: prefs.enabled,
              onChange: view.Handler((ev) => updatePrefs({ enabled: ev.checked === true })),
            }),
          ),
          ui.settingsRow(
            {
              id: "subagent-preview-completed",
              title: I18n.T("settings.completed.title"),
              description: I18n.T("settings.completed.description"),
            },
            ui.switch({
              label: I18n.T("settings.completed.title"),
              checked: prefs.includeCompleted,
              onChange: view.Handler((ev) => updatePrefs({ includeCompleted: ev.checked === true })),
            }),
          ),
          ui.settingsRow(
            {
              id: "subagent-preview-single",
              title: I18n.T("settings.single.title"),
              description: I18n.T("settings.single.description"),
            },
            ui.switch({
              label: I18n.T("settings.single.title"),
              checked: prefs.showWhenSingle,
              onChange: view.Handler((ev) => updatePrefs({ showWhenSingle: ev.checked === true })),
            }),
          ),
          ui.settingsRow(
            {
              id: "subagent-preview-sort",
              title: I18n.T("settings.sort.title"),
              description: I18n.T("settings.sort.description"),
            },
            ui.select({
              label: I18n.T("settings.sort.title"),
              value: prefs.sort,
              options: buildSortOptions(I18n),
              onChange: view.Handler((ev) => {
                if (isSubagentSort(ev.value)) updatePrefs({ sort: ev.value })
              }),
            }),
          ),
          ui.settingsRow(
            {
              id: "subagent-preview-summarize",
              title: I18n.T("settings.summarize.title"),
              description: I18n.T("settings.summarize.description"),
            },
            ui.switch({
              label: I18n.T("settings.summarize.title"),
              checked: prefs.summarizeFinished,
              onChange: view.Handler((ev) => updatePrefs({ summarizeFinished: ev.checked === true })),
            }),
          ),
        ]),
      )
    },
  })
})
