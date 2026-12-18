import { Schema } from "effect"
import { createEffect, createSignal, untrack } from "solid-js"
import { Command, Plugin, SettingsPage, Store, Style } from "@opencode/plugin/gui"
import { GhostOverlayController, hasBlockingOverlay } from "./ghost"
import {
  AUTO_MODEL_VALUE,
  formatModelKey,
  isEligibleTextModel,
  parseModelKey,
  pickAutoModel,
  type CatalogModel,
  type ModelRef,
} from "./models"
import { buildSuggestionPrompt, collectRecentTurns, parseSuggestion } from "./prompt"
import { withGenerateRetry } from "./retry"
import {
  canShowGhostForSession,
  canTriggerSuggestion,
  selectDescMessages,
  shouldTriggerPendingAutoSuggest,
} from "./trigger"
import css from "./styles.css?inline"

const Prefs = Schema.Struct({
  enabled: Schema.Boolean,
  autoSuggest: Schema.Boolean,
  model: Schema.String,
})

interface CachedSuggestion {
  readonly text: string
  readonly anchorMessageId: string
  readonly dismissed: boolean
}

const IDLE_DEBOUNCE_MS = 300

export default Plugin.define({
  stores: {
    prefs: Store.global(Prefs, {
      enabled: true,
      autoSuggest: true,
      model: AUTO_MODEL_VALUE,
    }),
  },
  i18n: {
    en: {
      "settings.section": "Prompt suggest",
      "settings.enabled.title": "Enable prompt suggestions",
      "settings.enabled.description":
        "Show a Codex-style dimmed next-prompt suggestion in the empty composer; press Tab to accept",
      "settings.auto.title": "Suggest automatically after replies",
      "settings.auto.description":
        "Generate a next-prompt suggestion when the assistant finishes a turn (turn off for shortcut-only)",
      "settings.model.title": "Suggestion model",
      "settings.model.description":
        "Exact model used for suggestions (saves immediately). Auto picks a fast small model from your enabled providers",
      "settings.model.auto": "Auto (fastest small model)",
      "command.suggest": "Suggest next prompt",
      "command.accept": "Accept prompt suggestion",
      "command.dismiss": "Dismiss prompt suggestion",
    },
  },
  setup(ctx) {
    const ui = ctx.ui
    ctx.add(Style, css)

    const [catalog, setCatalog] = createSignal<CatalogModel[]>([])
    const [statusLine, setStatusLine] = createSignal<string>("")

    const suggestions = new Map<string, CachedSuggestion>()
    const pendingAutoSuggest = new Set<string>()
    const shownErrors = new Set<string>()
    let activeAbort: AbortController | null = null
    let debounceTimer: number | null = null
    let isComposing = false

    const canShowGhost = (): boolean =>
      untrack(() => {
        const enabled = ctx.stores.prefs.value.enabled
        const session = ctx.sessions.current()
        const composer = ctx.screen.current()?.composer
        return canShowGhostForSession({
          enabled,
          isComposing,
          hasSession: Boolean(session),
          pending: Boolean(session?.pending),
          hasComposer: Boolean(composer),
          quotable: Boolean(composer?.quotable()),
          draft: composer?.text() ?? "",
        })
      })

    const ghost = new GhostOverlayController({ canRender: canShowGhost })
    ghost.start()

    function syncGhostForCurrentSession(): void {
      const session = untrack(() => ctx.sessions.current())
      if (!session || !canShowGhost()) {
        ghost.setState({ text: null, loading: false })
        return
      }
      const entry = suggestions.get(session.key)
      if (entry && !entry.dismissed) {
        ghost.setState({ text: entry.text, loading: false })
      } else {
        ghost.setState({ text: null, loading: false })
      }
    }

    async function loadCatalog(serverId = "sidecar"): Promise<CatalogModel[]> {
      const server = ctx.servers.get(serverId) ?? ctx.sessions.current()?.server
      if (!server || !server.connected) return catalog()
      try {
        const res = await server.client.model.list()
        const raw = Array.isArray(res) ? res : (res as { data?: unknown[] })?.data ?? []
        const models = raw as CatalogModel[]
        setCatalog(models)
        return models
      } catch {
        return catalog()
      }
    }

    function resolveTargetModel(models: readonly CatalogModel[], sessionProviderID?: string): ModelRef | null {
      const configured = untrack(() => ctx.stores.prefs.value.model)
      const explicit = parseModelKey(configured)
      if (explicit) return explicit
      return pickAutoModel(models, sessionProviderID)
    }

    function cancelPending(): void {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
      }
      if (activeAbort) {
        activeAbort.abort()
        activeAbort = null
      }
    }

    async function generateForCurrentSession(manual: boolean): Promise<void> {
      const prefs = untrack(() => ({ ...ctx.stores.prefs.value }))
      const session = untrack(() => ctx.sessions.current())
      const composer = untrack(() => ctx.screen.current()?.composer)
      const status = session ? untrack(() => session.server.data.session.status(session.id)) : "idle"
      if (
        !canTriggerSuggestion({
          enabled: prefs.enabled,
          autoSuggest: prefs.autoSuggest,
          manual,
          hasSession: Boolean(session),
          pending: Boolean(session?.pending),
          hasComposer: Boolean(composer),
          quotable: Boolean(composer?.quotable()),
          draft: composer?.text() ?? "",
          connected: Boolean(session?.server.connected),
          status,
        })
      ) {
        return
      }
      if (!session || !composer) return

      const isRunning = status === "running"

      cancelPending()
      const controller = new AbortController()
      activeAbort = controller
      const sessionKey = session.key
      const sessionId = session.id
      const server = session.server

      if (manual) {
        suggestions.delete(sessionKey)
        shownErrors.clear()
      }

      try {
        const liveMessages = isRunning
          ? selectDescMessages(untrack(() => server.data.session.message.list(sessionId)), 30)
          : null
        const messages =
          liveMessages ??
          (
            await server.client.message.list(
              { sessionID: sessionId, limit: 30, order: "desc" },
              { signal: controller.signal },
            )
          ).data ??
          []
        if (controller.signal.aborted) return

        const latestId = (messages[0] as { id?: string } | undefined)?.id ?? ""
        const existing = suggestions.get(sessionKey)
        if (!manual && existing && existing.anchorMessageId === latestId) {
          syncGhostForCurrentSession()
          return
        }

        const turns = untrack(() =>
          collectRecentTurns(messages, 3, { includeInProgressTools: isRunning }),
        )
        const prompt = buildSuggestionPrompt(turns, { inProgress: isRunning })
        if (!prompt) {
          if (manual) {
            ctx.toast.show({
              variant: "default",
              title: "No conversation context yet",
              description: "Send a message first to generate a next-prompt suggestion.",
            })
          }
          return
        }

        let models = untrack(() => catalog())
        const sessionModel = untrack(() => composer.model())
        if (models.length === 0 || (manual && !resolveTargetModel(models, sessionModel?.providerID))) {
          models = await loadCatalog(server.id)
          if (controller.signal.aborted) return
        }

        const target = resolveTargetModel(models, sessionModel?.providerID)
        if (!target) {
          setStatusLine("No enabled text model available")
          if (manual) {
            ctx.toast.show({
              variant: "error",
              title: "No suggestion model available",
              description: "Choose a model in Settings > General > Prompt suggest.",
            })
          }
          return
        }

        if (manual && untrack(() => ctx.sessions.current()?.key) === sessionKey) {
          ghost.setState({ text: null, loading: true })
        }

        const startedAt = Date.now()
        const generated = await withGenerateRetry(
          () =>
            server.client.experimental.generate.text(
              {
                model: { providerID: target.providerID, id: target.id },
                prompt,
              },
              { signal: controller.signal },
            ),
          { manual, signal: controller.signal },
        )
        if (controller.signal.aborted) return

        shownErrors.clear()
        const elapsedMs = Date.now() - startedAt
        const parsed = parseSuggestion(generated.text ?? "")
        const modelLabel = formatModelKey(target)

        if (!parsed) {
          setStatusLine(`${modelLabel}: no suggestion (${elapsedMs}ms)`)
          suggestions.delete(sessionKey)
          if (untrack(() => ctx.sessions.current()?.key) === sessionKey) {
            ghost.setState({ text: null, loading: false })
          }
          return
        }

        setStatusLine(`${modelLabel}: "${parsed}" (${elapsedMs}ms)`)
        suggestions.set(sessionKey, {
          text: parsed,
          anchorMessageId: latestId,
          dismissed: false,
        })

        if (untrack(() => ctx.sessions.current()?.key) === sessionKey) {
          syncGhostForCurrentSession()
        }
      } catch (err) {
        if (controller.signal.aborted) return
        const msg = err instanceof Error ? err.message : String(err)
        const configured = untrack(() => ctx.stores.prefs.value.model)
        setStatusLine(`Error (${configured}): ${msg}`)
        if (untrack(() => ctx.sessions.current()?.key) === sessionKey) {
          ghost.setState({ text: null, loading: false })
        }
        const errKey = `${configured}:${msg}`
        if (manual || !shownErrors.has(errKey)) {
          shownErrors.add(errKey)
          ctx.toast.show({
            variant: "error",
            title: "Prompt suggestion failed",
            description: `${configured}: ${msg}`,
          })
        }
      } finally {
        if (activeAbort === controller) {
          activeAbort = null
        }
      }
    }

    function scheduleAutoSuggest(): void {
      cancelPending()
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        void generateForCurrentSession(false)
      }, IDLE_DEBOUNCE_MS)
    }

    // Settings under Settings > General > Prompt suggest (every change saves immediately)
    const modelOptions = () => {
      const eligible = catalog()
        .filter(isEligibleTextModel)
        .sort((a, b) => formatModelKey(a).localeCompare(formatModelKey(b)))

      const opts: Array<{ value: string; label: string }> = [
        { value: AUTO_MODEL_VALUE, label: ctx.t("settings.model.auto") },
      ]
      for (const m of eligible) {
        const key = formatModelKey(m)
        opts.push({
          value: key,
          label: m.name ? `${m.name} (${key})` : key,
        })
      }

      const current = ctx.stores.prefs.value.model
      if (current && current !== AUTO_MODEL_VALUE && !opts.some((o) => o.value === current)) {
        opts.push({ value: current, label: current })
      }
      return opts
    }

    ctx.add(SettingsPage, {
      id: "prompt-suggest",
      page: "general",
      get title() {
        return ctx.t("settings.section")
      },
      get entries() {
        return [
          {
            id: "prompt-suggest-enabled",
            title: ctx.t("settings.enabled.title"),
            description: ctx.t("settings.enabled.description"),
            keywords: "autocomplete ghost text prompt suggest codex tab",
          },
          {
            id: "prompt-suggest-auto",
            title: ctx.t("settings.auto.title"),
            description: ctx.t("settings.auto.description"),
            keywords: "auto suggest prompt reply",
          },
          {
            id: "prompt-suggest-model",
            title: ctx.t("settings.model.title"),
            description: ctx.t("settings.model.description"),
            keywords: "model prediction suggest gemini haiku fast",
          },
        ]
      },
      render: () => {
        void loadCatalog()
        return (
          <ui.SettingsSection
            title={ctx.t("settings.section")}
            footer={statusLine() ? <span>{statusLine()}</span> : undefined}
          >
            <ui.SettingsRow
              id="prompt-suggest-enabled"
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
              id="prompt-suggest-auto"
              title={ctx.t("settings.auto.title")}
              description={ctx.t("settings.auto.description")}
            >
              <ui.Switch
                label={ctx.t("settings.auto.title")}
                hideLabel
                checked={ctx.stores.prefs.value.autoSuggest}
                onChange={(checked) =>
                  ctx.stores.prefs.update((draft) => {
                    draft.autoSuggest = checked
                  })
                }
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="prompt-suggest-model"
              title={ctx.t("settings.model.title")}
              description={ctx.t("settings.model.description")}
            >
              <ui.Select
                label={ctx.t("settings.model.title")}
                options={modelOptions()}
                value={ctx.stores.prefs.value.model}
                onChange={(value) => {
                  shownErrors.clear()
                  ctx.stores.prefs.update((draft) => {
                    draft.model = value
                  })
                }}
              />
            </ui.SettingsRow>
          </ui.SettingsSection>
        )
      },
    })

    // Tab accepts visible ghost suggestion into editable draft (never sends)
    ctx.add(
      Command,
      (): Command => ({
        id: "accept",
        title: ctx.t("command.accept"),
        bind: "tab",
        editable: true,
        hidden: true,
        run: () => {
          if (!ghost.isShowingSuggestion() || hasBlockingOverlay()) return false
          const session = ctx.sessions.current()
          const composer = ctx.screen.current()?.composer
          if (!session || !composer || !composer.focused() || composer.text().trim().length > 0) {
            return false
          }
          const entry = suggestions.get(session.key)
          if (!entry || entry.dismissed) return false
          suggestions.set(session.key, { ...entry, dismissed: true })
          ghost.clear()
          composer.setText(entry.text)
          composer.focus()
        },
      }),
    )

    // Escape dismisses visible ghost suggestion
    ctx.add(
      Command,
      (): Command => ({
        id: "dismiss",
        title: ctx.t("command.dismiss"),
        bind: "escape",
        editable: true,
        hidden: true,
        run: () => {
          if (!ghost.isShowingSuggestion() || hasBlockingOverlay()) return false
          const session = ctx.sessions.current()
          const composer = ctx.screen.current()?.composer
          if (!session || !composer?.focused()) return false
          const entry = suggestions.get(session.key)
          if (!entry || entry.dismissed) return false
          suggestions.set(session.key, { ...entry, dismissed: true })
          ghost.clear()
        },
      }),
    )

    // Manual trigger via command palette or Option+Shift+P
    ctx.add(
      Command,
      (): Command => ({
        id: "suggest",
        title: ctx.t("command.suggest"),
        keywords: "predict autocomplete next prompt suggest",
        section: "prompt",
        bind: "alt+shift+p",
        editable: true,
        enabled: !!ctx.sessions.current() && ctx.stores.prefs.value.enabled,
        run: () => {
          void generateForCurrentSession(true)
        },
      }),
    )

    // Subscribe to server turn completions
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
          server.data.on("session.inbox.enqueued", (event) => {
            if (event.data.item.type !== "user") return
            const key = `${id}\n${event.data.sessionID}`
            suggestions.delete(key)
            if (untrack(() => ctx.sessions.current()?.key) === key) {
              cancelPending()
              ghost.clear()
            }
          }),
          server.data.on("session.execution.started", (event) => {
            const key = `${id}\n${event.data.sessionID}`
            suggestions.delete(key)
            pendingAutoSuggest.delete(key)
            if (untrack(() => ctx.sessions.current()?.key) === key) {
              cancelPending()
              ghost.clear()
            }
          }),
          server.data.on("session.execution.succeeded", (event) => {
            const key = `${id}\n${event.data.sessionID}`
            suggestions.delete(key)
            if (untrack(() => ctx.sessions.current()?.key) === key) {
              pendingAutoSuggest.delete(key)
              ghost.clear()
              scheduleAutoSuggest()
            } else {
              pendingAutoSuggest.add(key)
            }
          }),
        ]
        serverUnsubs.set(id, unsubs)
      }
    })

    // React to session switching, draft typing, or settings changes
    createEffect(() => {
      const enabled = ctx.stores.prefs.value.enabled
      const session = ctx.sessions.current()
      const composer = ctx.screen.current()?.composer
      const draft = composer?.text() ?? ""
      const status = session ? session.server.data.session.status(session.id) : undefined
      void session?.visit

      if (!enabled || !session || draft.trim().length > 0) {
        cancelPending()
        ghost.setState({ text: null, loading: false })
        return
      }

      if (shouldTriggerPendingAutoSuggest(status, pendingAutoSuggest.has(session.key))) {
        pendingAutoSuggest.delete(session.key)
        scheduleAutoSuggest()
        return
      }

      syncGhostForCurrentSession()
    })

    const onCompositionStart = () => {
      isComposing = true
      ghost.setState({ text: null, loading: false })
    }
    const onCompositionEnd = () => {
      isComposing = false
      syncGhostForCurrentSession()
    }
    document.addEventListener("compositionstart", onCompositionStart, true)
    document.addEventListener("compositionend", onCompositionEnd, true)

    void loadCatalog()

    return () => {
      cancelPending()
      for (const unsubs of serverUnsubs.values()) {
        for (const unsub of unsubs) unsub()
      }
      serverUnsubs.clear()
      document.removeEventListener("compositionstart", onCompositionStart, true)
      document.removeEventListener("compositionend", onCompositionEnd, true)
      ghost.dispose()
    }
  },
})
