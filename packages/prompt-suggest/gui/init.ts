import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  AUTO_MODEL_VALUE,
  formatModelKey,
  isEligibleTextModel,
  parseModelKey,
  pickAutoModel,
  type CatalogModel,
  type ModelRef,
} from "./models"
import { buildSuggestionPrompt, collectRecentTurns, parseSuggestion, type ConversationTurn } from "./prompt"
import { withGenerateRetry } from "./retry"
import { canShowGhostForSession, canTriggerSuggestion, shouldTriggerPendingAutoSuggest } from "./trigger"

interface CachedSuggestion {
  readonly text: string
  readonly anchorMessageId: string
  readonly dismissed: boolean
}

interface ActiveGhost {
  readonly sessionKey: string
  readonly kind: "suggestion" | "status"
  readonly text: string
}

const IDLE_DEBOUNCE_SECONDS = 0.3

function getSessionKey(serverId: string, sessionId: string): string {
  return `${serverId}\n${sessionId}`
}

function getCatalogKey(serverId: string, directory?: string): string {
  return `${serverId}\n${directory ?? ""}`
}

function getSessionRunStatus(session: Session | null | undefined): "idle" | "running" | undefined {
  if (!session) return undefined
  if (
    session.busy ||
    session.status === "busy" ||
    session.status === "waiting-permission" ||
    session.status === "waiting-question"
  ) {
    return "running"
  }
  return "idle"
}

function buildRequestOptions(serverId?: string, directory?: string): ServerRequestOptions {
  const opts: ServerRequestOptions = {}
  if (serverId) opts.server = serverId
  if (directory) opts.directory = directory
  return opts
}

function createServerRequestError(res: ServerResponse<unknown>): Error {
  const body =
    res.json && typeof res.json === "object" && !Array.isArray(res.json)
      ? (res.json as Record<string, unknown>)
      : null
  const nestedError =
    body?.error && typeof body.error === "object" && !Array.isArray(body.error)
      ? (body.error as Record<string, unknown>)
      : null
  const message =
    (typeof body?.message === "string" && body.message) ||
    (typeof nestedError?.message === "string" && nestedError.message) ||
    (typeof body?.error === "string" && body.error) ||
    res.error ||
    (res.text ? res.text.trim().slice(0, 200) : "") ||
    `HTTP ${res.status}`

  const err = new Error(message) as Error & Record<string, unknown>
  if (res.status) err.status = res.status
  const tag =
    (typeof body?._tag === "string" && body._tag) ||
    (typeof nestedError?._tag === "string" && nestedError._tag) ||
    (typeof body?.name === "string" && body.name) ||
    (typeof nestedError?.name === "string" && nestedError.name)
  if (tag) {
    err._tag = tag
    err.name = tag
  }
  return err
}

export default plugin.defineWindow((ctx) => {
  const App = ctx.GetService("App")
  const Composer = ctx.GetService("Composer")
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const Models = ctx.GetService("Models")
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Sessions = ctx.GetService("Sessions")
  const Store = ctx.GetService("Store")
  const Timeline = ctx.GetService("Timeline")
  const Toast = ctx.GetService("Toast")

  const enabledStore = Store.Value<boolean>("enabled", true)
  const autoSuggestStore = Store.Value<boolean>("auto-suggest", true)
  const modelStore = Store.Value<string>("model", AUTO_MODEL_VALUE)
  const uiChanged = ctx.CreateSignal()

  const catalogByScope = new Map<string, CatalogModel[]>()
  const suggestions = new Map<string, CachedSuggestion>()
  const pendingAutoSuggest = new Set<string>()
  const shownErrors = new Set<string>()

  let statusLine = ""
  let activeGhost: ActiveGhost | null = null
  let activeTask: TaskHandle | null = null
  let activeAbort: AbortController | null = null
  let debounceTask: TaskHandle | null = null
  let debounceTargetKey: string | null = null
  let lastRoutedKey: string | null = null
  let requestSeq = 0

  function setStatusLine(next: string): void {
    if (statusLine === next) return
    statusLine = next
    uiChanged.Fire()
  }

  function currentSessionKey(): string | null {
    const session = Sessions.Routed()
    return session ? getSessionKey(session.serverId, session.id) : null
  }

  lastRoutedKey = currentSessionKey()

  function getCurrentCatalogScope(): { readonly serverId: string; readonly directory: string } {
    const session = Sessions.Routed()
    const serverId = session?.serverId || Servers.Current() || "local"
    const directory = session?.directory || Composer.Directory() || ""
    return { serverId, directory }
  }

  function hasBlockingOverlay(): boolean {
    return Dialog.AnyOpen() || Composer.Picker() != null
  }

  function isServerConnected(serverId?: string): boolean {
    if (!Server.IsLive()) return false
    if (!serverId) return true
    const info = Servers.List().find((s) => s.key === serverId)
    return info ? info.state === "ready" : true
  }

  function showGhost(sessionKey: string, text: string, kind: "suggestion" | "status"): void {
    if (
      activeGhost &&
      activeGhost.sessionKey === sessionKey &&
      activeGhost.kind === kind &&
      activeGhost.text === text
    ) {
      return
    }
    activeGhost = { sessionKey, kind, text }
    Composer.SetGhostText(text, { kind })
  }

  function clearGhost(force = false): void {
    if (!force && activeGhost === null) return
    activeGhost = null
    Composer.ClearGhostText()
  }

  function canShowGhost(): boolean {
    const session = Sessions.Routed()
    if (!session || hasBlockingOverlay()) return false
    return canShowGhostForSession({
      enabled: enabledStore.Get(),
      isComposing: Composer.Composing(),
      hasSession: true,
      pending: false,
      hasComposer: Composer.Active(),
      quotable: Composer.Quotable(),
      draft: Composer.Text(),
    })
  }

  function syncGhostForCurrentSession(): void {
    const session = Sessions.Routed()
    if (!session || !canShowGhost()) {
      clearGhost()
      return
    }
    const key = getSessionKey(session.serverId, session.id)
    if (activeTask !== null && activeGhost?.kind === "status" && activeGhost.sessionKey === key) {
      return
    }
    const entry = suggestions.get(key)
    if (entry && !entry.dismissed) {
      showGhost(key, entry.text, "suggestion")
    } else {
      clearGhost()
    }
  }

  function getCatalogForScope(serverId: string, directory?: string): CatalogModel[] {
    const scoped = catalogByScope.get(getCatalogKey(serverId, directory))
    if (scoped && scoped.length > 0) return scoped
    if (directory) {
      const serverFallback = catalogByScope.get(getCatalogKey(serverId, ""))
      if (serverFallback && serverFallback.length > 0) return serverFallback
    }
    return Models.List().map((m) => ({
      providerID: m.providerId,
      id: m.modelId,
      name: m.name,
      enabled: true,
      status: "active",
    }))
  }

  async function loadCatalog(serverId?: string, directory?: string): Promise<CatalogModel[]> {
    const scope = getCurrentCatalogScope()
    const targetServer = serverId || scope.serverId
    const targetDirectory = directory ?? (targetServer === scope.serverId ? scope.directory : "")
    if (!isServerConnected(targetServer)) return getCatalogForScope(targetServer, targetDirectory)
    try {
      const res = await Server.RequestAsync<{ data?: unknown[] } | unknown[]>(
        "GET",
        "/api/model",
        undefined,
        buildRequestOptions(targetServer, targetDirectory || undefined),
      )
      if (!res.ok || !res.json) return getCatalogForScope(targetServer, targetDirectory)
      const raw = Array.isArray(res.json) ? res.json : Array.isArray(res.json.data) ? res.json.data : []
      const models = raw as CatalogModel[]
      if (models.length > 0) {
        catalogByScope.set(getCatalogKey(targetServer, targetDirectory), models)
        uiChanged.Fire()
      }
      return models.length > 0 ? models : getCatalogForScope(targetServer, targetDirectory)
    } catch {
      return getCatalogForScope(targetServer, targetDirectory)
    }
  }

  function resolveTargetModel(models: readonly CatalogModel[], sessionProviderID?: string): ModelRef | null {
    const configured = modelStore.Get()
    const explicit = parseModelKey(configured)
    if (explicit) return explicit
    return pickAutoModel(models, sessionProviderID)
  }

  function cancelPending(): void {
    requestSeq += 1
    if (debounceTask) {
      debounceTask.cancel()
      debounceTask = null
    }
    debounceTargetKey = null
    if (activeAbort) {
      activeAbort.abort()
      activeAbort = null
    }
    if (activeTask) {
      activeTask.cancel()
      activeTask = null
    }
  }

  function supplementTurnsWithTimeline(
    turns: ConversationTurn[],
    sessionId: string,
    isRunning: boolean,
  ): ConversationTurn[] {
    if (!isRunning) return turns
    const timelineTurns = Timeline.Turns(sessionId)
    if (timelineTurns.length === 0) return turns

    if (turns.length === 0) {
      return timelineTurns
        .slice(-6)
        .filter((t) => t.text.trim().length > 0)
        .map((t) => ({ role: t.role, text: t.text.trim() }))
    }

    const lastCollected = turns[turns.length - 1]
    const lastLive = timelineTurns[timelineTurns.length - 1]
    if (lastCollected.role === "user" && lastLive.role === "assistant" && lastLive.text.trim().length > 0) {
      return [...turns, { role: "assistant", text: lastLive.text.trim() }]
    }
    return turns
  }

  function startGeneration(manual: boolean): void {
    const enabled = enabledStore.Get()
    const autoSuggest = autoSuggestStore.Get()
    const session = Sessions.Routed()
    const status = getSessionRunStatus(session) ?? "idle"

    if (
      !canTriggerSuggestion({
        enabled,
        autoSuggest,
        manual,
        hasSession: Boolean(session),
        pending: false,
        hasComposer: Composer.Active(),
        quotable: Composer.Quotable(),
        draft: Composer.Text(),
        connected: session ? isServerConnected(session.serverId) : false,
        status,
      })
    ) {
      // Keep auto-suggest pending if the session hasn't transitioned to idle yet
      if (!manual && enabled && autoSuggest && session && status === "running") {
        pendingAutoSuggest.add(getSessionKey(session.serverId, session.id))
      }
      return
    }
    if (!session) return

    const isRunning = status === "running"
    const sessionKey = getSessionKey(session.serverId, session.id)
    const sessionId = session.id
    const serverId = session.serverId
    const directory = session.directory || Composer.Directory() || ""
    const requestOpts = buildRequestOptions(serverId, directory || undefined)

    pendingAutoSuggest.delete(sessionKey)
    cancelPending()
    const seq = requestSeq
    const controller = new AbortController()
    activeAbort = controller

    if (manual) {
      suggestions.delete(sessionKey)
      shownErrors.clear()
    }

    const run = task.spawn(async () => {
      try {
        const msgRes = await Server.RequestAsync<{ data?: unknown[] } | unknown[]>(
          "GET",
          `/api/session/${Server.EncodeUri(sessionId)}/message?limit=30&order=desc`,
          undefined,
          requestOpts,
        )
        if (controller.signal.aborted || requestSeq !== seq) return
        if (!msgRes.ok) {
          throw createServerRequestError(msgRes)
        }

        const messages = Array.isArray(msgRes.json)
          ? msgRes.json
          : Array.isArray(msgRes.json?.data)
            ? msgRes.json.data
            : []

        const latestId = (messages[0] as { id?: string } | undefined)?.id ?? ""
        const existing = suggestions.get(sessionKey)
        if (!manual && existing && existing.anchorMessageId === latestId) {
          syncGhostForCurrentSession()
          return
        }

        const baseTurns = collectRecentTurns(messages, 3, { includeInProgressTools: isRunning })
        const turns = supplementTurnsWithTimeline(baseTurns, sessionId, isRunning)
        const prompt = buildSuggestionPrompt(turns, { inProgress: isRunning })
        if (!prompt) {
          if (manual) {
            Toast.Info(I18n.T("toast.noContext.title"), I18n.T("toast.noContext.description"))
          }
          return
        }

        const sessionModel = Composer.Model()
        const preferredProviderID = sessionModel?.providerId ?? session.providerId
        let models = getCatalogForScope(serverId, directory)
        if (models.length === 0 || (manual && !resolveTargetModel(models, preferredProviderID))) {
          models = await loadCatalog(serverId, directory)
          if (controller.signal.aborted || requestSeq !== seq) return
        }

        const target = resolveTargetModel(models, preferredProviderID)
        if (!target) {
          setStatusLine("No enabled text model available")
          if (manual) {
            Toast.Error(I18n.T("toast.noModel.title"), I18n.T("toast.noModel.description"))
          }
          return
        }

        if (manual && currentSessionKey() === sessionKey && canShowGhost()) {
          showGhost(sessionKey, I18n.T("ghost.loading"), "status")
        }

        const startedAt = Date.now()
        const generated = await withGenerateRetry(
          async () => {
            const res = await Server.RequestAsync<{ data?: { text?: string }; text?: string }>(
              "POST",
              "/api/experimental/generate/text",
              {
                model: { providerID: target.providerID, id: target.id },
                prompt,
              },
              requestOpts,
            )
            if (!res.ok) {
              throw createServerRequestError(res)
            }
            const text =
              typeof res.json?.data?.text === "string"
                ? res.json.data.text
                : typeof res.json?.text === "string"
                  ? res.json.text
                  : ""
            return { text }
          },
          { manual, signal: controller.signal },
        )
        if (controller.signal.aborted || requestSeq !== seq) return

        shownErrors.clear()
        const elapsedMs = Date.now() - startedAt
        const parsed = parseSuggestion(generated.text)
        const modelLabel = formatModelKey(target)

        if (!parsed) {
          setStatusLine(`${modelLabel}: no suggestion (${elapsedMs}ms)`)
          suggestions.delete(sessionKey)
          if (currentSessionKey() === sessionKey) {
            clearGhost(true)
          }
          return
        }

        setStatusLine(`${modelLabel}: "${parsed}" (${elapsedMs}ms)`)
        suggestions.set(sessionKey, {
          text: parsed,
          anchorMessageId: latestId,
          dismissed: false,
        })

        if (currentSessionKey() === sessionKey) {
          syncGhostForCurrentSession()
        }
      } catch (err) {
        if (controller.signal.aborted || requestSeq !== seq) return
        const msg = err instanceof Error ? err.message : String(err)
        const configured = modelStore.Get()
        setStatusLine(`Error (${configured}): ${msg}`)
        if (currentSessionKey() === sessionKey) {
          clearGhost(true)
        }
        const errKey = `${configured}:${msg}`
        if (manual || !shownErrors.has(errKey)) {
          shownErrors.add(errKey)
          Toast.Error(I18n.T("toast.failed.title"), `${configured}: ${msg}`)
        }
      } finally {
        if (activeAbort === controller) {
          activeAbort = null
        }
        if (activeTask === run) {
          activeTask = null
        }
      }
    })
    activeTask = run
  }

  function scheduleAutoSuggest(targetKey: string): void {
    cancelPending()
    debounceTargetKey = targetKey
    debounceTask = task.delay(IDLE_DEBOUNCE_SECONDS, () => {
      debounceTask = null
      debounceTargetKey = null
      if (currentSessionKey() !== targetKey) return
      startGeneration(false)
    })
  }

  function reconcileCurrentSession(): void {
    const enabled = enabledStore.Get()
    const session = Sessions.Routed()
    const draft = Composer.Text()

    if (!enabled || !session || draft.trim().length > 0) {
      cancelPending()
      clearGhost()
      return
    }

    const key = getSessionKey(session.serverId, session.id)
    const status = getSessionRunStatus(session)
    if (shouldTriggerPendingAutoSuggest(status, pendingAutoSuggest.has(key))) {
      if (!(debounceTask && debounceTargetKey === key)) {
        scheduleAutoSuggest(key)
      }
      return
    }

    syncGhostForCurrentSession()
  }

  function buildModelOptions(current: string, serverId: string, directory: string): UiSelectOption[] {
    const eligible = getCatalogForScope(serverId, directory)
      .filter(isEligibleTextModel)
      .sort((a, b) => formatModelKey(a).localeCompare(formatModelKey(b)))

    const opts: UiSelectOption[] = [{ value: AUTO_MODEL_VALUE, label: I18n.T("settings.model.auto") }]
    for (const m of eligible) {
      const key = formatModelKey(m)
      opts.push({
        value: key,
        label: m.name ? `${m.name} (${key})` : key,
      })
    }

    if (current && current !== AUTO_MODEL_VALUE && !opts.some((o) => o.value === current)) {
      opts.push({ value: current, label: current })
    }
    return opts
  }

  // Settings under Settings > General > Prompt suggest (every change saves immediately)
  ctx.AddSettingsPage({
    id: "prompt-suggest",
    page: "general",
    title: I18n.T("settings.section"),
    entries: [
      {
        id: "prompt-suggest-enabled",
        title: I18n.T("settings.enabled.title"),
        description: I18n.T("settings.enabled.description"),
        keywords: "autocomplete ghost text prompt suggest codex tab",
      },
      {
        id: "prompt-suggest-auto",
        title: I18n.T("settings.auto.title"),
        description: I18n.T("settings.auto.description"),
        keywords: "auto suggest prompt reply",
      },
      {
        id: "prompt-suggest-model",
        title: I18n.T("settings.model.title"),
        description: I18n.T("settings.model.description"),
        keywords: "model prediction suggest gemini haiku fast",
      },
    ],
    render: (view) => {
      const enabled = enabledStore.Get()
      const autoSuggest = autoSuggestStore.Get()
      const selectedModel = modelStore.Get()
      const locale = I18n.Locale().id
      const { serverId, directory } = getCurrentCatalogScope()
      const modelsCount = Models.List().length
      const memoVersion = `${enabledStore.Version()}:${autoSuggestStore.Version()}:${modelStore.Version()}:${uiChanged.Version()}:${locale}:${serverId}:${directory}:${modelsCount}`

      return view.Memo("settings", memoVersion, () => {
        const options = buildModelOptions(selectedModel, serverId, directory)
        const rows: UiNode[] = [
          ui.settingsRow(
            {
              id: "prompt-suggest-enabled",
              title: I18n.T("settings.enabled.title"),
              description: I18n.T("settings.enabled.description"),
            },
            ui.switch({
              label: I18n.T("settings.enabled.title"),
              checked: enabled,
              onChange: view.Handler((ev) => {
                if (typeof ev.checked === "boolean") {
                  enabledStore.Set(ev.checked)
                }
              }),
            }),
          ),
          ui.settingsRow(
            {
              id: "prompt-suggest-auto",
              title: I18n.T("settings.auto.title"),
              description: I18n.T("settings.auto.description"),
            },
            ui.switch({
              label: I18n.T("settings.auto.title"),
              checked: autoSuggest,
              onChange: view.Handler((ev) => {
                if (typeof ev.checked === "boolean") {
                  autoSuggestStore.Set(ev.checked)
                }
              }),
            }),
          ),
          ui.settingsRow(
            {
              id: "prompt-suggest-model",
              title: I18n.T("settings.model.title"),
              description: I18n.T("settings.model.description"),
            },
            ui.select({
              label: I18n.T("settings.model.title"),
              value: selectedModel,
              options,
              onChange: view.Handler((ev) => {
                if (typeof ev.value === "string") {
                  shownErrors.clear()
                  modelStore.Set(ev.value)
                }
              }),
            }),
          ),
        ]

        return ui.col({ w: "full", gap: 8 }, [
          ui.settingsList({ title: I18n.T("settings.section") }, rows),
          statusLine ? ui.text(statusLine, { size: 12, color: "text-weak", px: 4 }) : null,
        ])
      })
    },
  })

  // Tab accepts visible ghost suggestion into editable draft (never sends)
  ctx.AddCommand({
    id: "accept",
    title: I18n.T("command.accept"),
    bind: "tab",
    editable: true,
    hidden: true,
    run: () => {
      if (!activeGhost || activeGhost.kind !== "suggestion" || hasBlockingOverlay()) return false
      const session = Sessions.Routed()
      if (!session || !Composer.Active() || !Composer.Focused() || Composer.Composing() || Composer.Text().trim().length > 0) {
        return false
      }
      const key = getSessionKey(session.serverId, session.id)
      if (activeGhost.sessionKey !== key) return false
      const entry = suggestions.get(key)
      if (!entry || entry.dismissed) return false
      suggestions.set(key, { ...entry, dismissed: true })
      clearGhost(true)
      Composer.SetText(entry.text)
      Composer.Focus()
      Composer.SetSelection(entry.text.length, entry.text.length)
      Composer.RevealCaret()
    },
  })

  // Escape dismisses visible ghost suggestion
  ctx.AddCommand({
    id: "dismiss",
    title: I18n.T("command.dismiss"),
    bind: "escape",
    editable: true,
    hidden: true,
    run: () => {
      if (!activeGhost || activeGhost.kind !== "suggestion" || hasBlockingOverlay()) return false
      const session = Sessions.Routed()
      if (!session || !Composer.Active() || !Composer.Focused()) return false
      const key = getSessionKey(session.serverId, session.id)
      if (activeGhost.sessionKey !== key) return false
      const entry = suggestions.get(key)
      if (!entry || entry.dismissed) return false
      suggestions.set(key, { ...entry, dismissed: true })
      clearGhost(true)
    },
  })

  // Manual trigger via command palette or Option+Shift+P
  const suggestCmd = ctx.AddCommand({
    id: "suggest",
    title: I18n.T("command.suggest"),
    keywords: "predict autocomplete next prompt suggest",
    section: "prompt",
    bind: "alt+shift+p",
    editable: true,
    requiresSession: true,
    enabled: () => enabledStore.Get() && Boolean(Sessions.Routed()),
    run: () => {
      startGeneration(true)
    },
  })

  // Subscribe to turn lifecycle events across all connected servers
  Server.OnEvent<{ sessionID?: string; item?: { type?: string } }>("session.inbox.enqueued", {
    allServers: true,
  }).Connect((event) => {
    if (event.type !== "session.inbox.enqueued") return
    if (event.data?.item?.type !== "user" || !event.data.sessionID) return
    const serverId = event.serverId || event.server || ""
    const key = getSessionKey(serverId, event.data.sessionID)
    suggestions.delete(key)
    pendingAutoSuggest.delete(key)
    if (currentSessionKey() === key) {
      cancelPending()
      clearGhost(true)
    }
  })

  Server.OnEvent<{ sessionID?: string }>("session.execution.started", {
    allServers: true,
  }).Connect((event) => {
    if (event.type !== "session.execution.started") return
    if (!event.data?.sessionID) return
    const serverId = event.serverId || event.server || ""
    const key = getSessionKey(serverId, event.data.sessionID)
    suggestions.delete(key)
    pendingAutoSuggest.delete(key)
    if (currentSessionKey() === key) {
      cancelPending()
      clearGhost(true)
    }
  })

  Server.OnEvent<{ sessionID?: string }>("session.execution.succeeded", {
    allServers: true,
  }).Connect((event) => {
    if (event.type !== "session.execution.succeeded") return
    if (!event.data?.sessionID) return
    const serverId = event.serverId || event.server || ""
    const key = getSessionKey(serverId, event.data.sessionID)
    suggestions.delete(key)
    pendingAutoSuggest.add(key)
    if (currentSessionKey() === key) {
      clearGhost(true)
      scheduleAutoSuggest(key)
    }
  })

  Server.OnEvent<{ sessionID?: string }>("session.deleted", {
    allServers: true,
  }).Connect((event) => {
    if (event.type !== "session.deleted") return
    if (!event.data?.sessionID) return
    const serverId = event.serverId || event.server || ""
    const key = getSessionKey(serverId, event.data.sessionID)
    suggestions.delete(key)
    pendingAutoSuggest.delete(key)
    if (currentSessionKey() === key) {
      cancelPending()
      clearGhost(true)
    }
  })

  // React to composer edits, submissions, focus/picker changes, session switches, and settings changes
  Composer.TextChanged.Connect((text) => {
    if (text.trim().length > 0) {
      cancelPending()
      clearGhost()
    } else {
      reconcileCurrentSession()
    }
  })

  Composer.Submitted.Connect((ev) => {
    const routed = Sessions.Routed()
    const key = ev.sessionId && routed ? getSessionKey(routed.serverId, ev.sessionId) : currentSessionKey()
    if (key) {
      suggestions.delete(key)
      pendingAutoSuggest.delete(key)
    }
    cancelPending()
    clearGhost(true)
  })

  Composer.PickerChanged.Connect(() => {
    syncGhostForCurrentSession()
  })

  Composer.FocusChanged.Connect(() => {
    syncGhostForCurrentSession()
  })

  Sessions.RoutedChanged.Connect((session) => {
    const nextKey = session ? getSessionKey(session.serverId, session.id) : null
    if (nextKey !== lastRoutedKey) {
      lastRoutedKey = nextKey
      cancelPending()
      clearGhost(true)
    }
    suggestCmd.Refresh()
    reconcileCurrentSession()
    if (session) {
      const dir = session.directory || Composer.Directory() || ""
      if (!catalogByScope.has(getCatalogKey(session.serverId, dir))) {
        task.spawn(() => loadCatalog(session.serverId, dir))
      }
    }
  })

  Sessions.Changed.Connect((session) => {
    const routed = Sessions.Routed()
    if (routed && routed.id === session.id && routed.serverId === session.serverId) {
      reconcileCurrentSession()
    }
  })

  enabledStore.Changed.Connect(() => {
    suggestCmd.Refresh()
    reconcileCurrentSession()
    uiChanged.Fire()
  })

  autoSuggestStore.Changed.Connect((next) => {
    if (!next) {
      pendingAutoSuggest.clear()
      cancelPending()
      if (activeGhost?.kind === "status") {
        clearGhost(true)
      }
    }
    uiChanged.Fire()
  })

  modelStore.Changed.Connect(() => {
    shownErrors.clear()
    cancelPending()
    if (activeGhost?.kind === "status") {
      clearGhost(true)
    }
    uiChanged.Fire()
  })

  Server.Connected.Connect((connected) => {
    if (connected) {
      const { serverId, directory } = getCurrentCatalogScope()
      task.spawn(() => loadCatalog(serverId, directory))
    }
  })

  Models.Changed.Connect(() => {
    uiChanged.Fire()
    const { serverId, directory } = getCurrentCatalogScope()
    task.spawn(() => loadCatalog(serverId, directory))
  })

  App.RouteChanged.Connect((route) => {
    if (route.kind === "settings") {
      const { serverId, directory } = getCurrentCatalogScope()
      task.spawn(() => loadCatalog(serverId, directory))
    }
  })

  I18n.Changed.Connect(() => {
    uiChanged.Fire()
  })

  ctx.Disposing.Connect(() => {
    cancelPending()
    clearGhost(true)
  })

  const initialScope = getCurrentCatalogScope()
  task.spawn(() => loadCatalog(initialScope.serverId, initialScope.directory))
})
