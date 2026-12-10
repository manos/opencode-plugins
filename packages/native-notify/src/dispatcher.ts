export interface NativeNotificationOptions {
  readonly title: string
  readonly body: string
  readonly subtitle?: string
  readonly silent: boolean
}

export interface NativeNotificationHandle {
  on(event: "click" | "close" | "failed", listener: () => void): void
  show(): void
  close(): void
}

export interface TargetWindow {
  readonly id: number
  isDestroyed(): boolean
  isFocused(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

export interface ShowNotificationRequest {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly subtitle: string | null
  readonly sound: boolean
  readonly serverId: string
  readonly sessionID: string | null
  readonly notifyWhenFocused: boolean
}

export interface ShowNotificationResult {
  readonly shown: boolean
  readonly reason: "shown" | "duplicate" | "focused" | "unsupported"
}

export interface DispatcherDeps {
  readonly isSupported: () => boolean
  readonly createNotification: (options: NativeNotificationOptions) => NativeNotificationHandle
  readonly focusApp: () => void
  readonly getWindow: (id: number) => TargetWindow | undefined
  readonly getFocusedWindow: () => TargetWindow | undefined
  readonly listWindows: () => readonly TargetWindow[]
  readonly emitActivate: (payload: { serverId: string; sessionID: string }, windowId: number) => void
  readonly emitToast: (payload: { title: string; body: string }, windowId: number) => void
}

export interface DispatcherOptions {
  readonly maxDedupeEntries?: number
  readonly maxActiveNotifications?: number
}

const DEFAULT_MAX_DEDUPE_ENTRIES = 200
const DEFAULT_MAX_ACTIVE_NOTIFICATIONS = 40

export class DesktopNotificationDispatcher {
  private readonly deps: DispatcherDeps
  private readonly maxDedupeEntries: number
  private readonly maxActiveNotifications: number
  private readonly seenIds = new Set<string>()
  private readonly activeNotifications = new Set<NativeNotificationHandle>()

  constructor(deps: DispatcherDeps, options: DispatcherOptions = {}) {
    this.deps = deps
    this.maxDedupeEntries = Math.max(1, options.maxDedupeEntries ?? DEFAULT_MAX_DEDUPE_ENTRIES)
    this.maxActiveNotifications = Math.max(
      1,
      options.maxActiveNotifications ?? DEFAULT_MAX_ACTIVE_NOTIFICATIONS,
    )
  }

  activeCount(): number {
    return this.activeNotifications.size
  }

  show(request: ShowNotificationRequest, callerWindowId: number): ShowNotificationResult {
    const dedupeKey = `${request.serverId}\n${request.id}`
    if (this.seenIds.has(dedupeKey)) {
      return { shown: false, reason: "duplicate" }
    }

    if (!request.notifyWhenFocused) {
      const focusedWindow = this.findFocusedWindow()
      if (focusedWindow) {
        this.recordSeenId(dedupeKey)
        this.deps.emitToast({ title: request.title, body: request.body }, focusedWindow.id)
        return { shown: false, reason: "focused" }
      }
    }

    if (!this.deps.isSupported()) {
      return { shown: false, reason: "unsupported" }
    }

    this.recordSeenId(dedupeKey)

    const options: NativeNotificationOptions = {
      title: request.title,
      body: request.body,
      ...(request.subtitle ? { subtitle: request.subtitle } : {}),
      silent: !request.sound,
    }

    const notification = this.deps.createNotification(options)
    this.trackNotification(notification)

    const release = () => {
      this.activeNotifications.delete(notification)
    }

    notification.on("close", release)
    notification.on("failed", () => {
      release()
      const target = this.pickTargetWindow(callerWindowId)
      if (target) {
        this.deps.emitToast({ title: request.title, body: request.body }, target.id)
      }
    })
    notification.on("click", () => {
      release()
      this.deps.focusApp()
      const target = this.pickTargetWindow(callerWindowId)
      if (target) {
        if (target.isMinimized()) target.restore()
        target.show()
        target.focus()
        if (request.sessionID) {
          this.deps.emitActivate(
            { serverId: request.serverId, sessionID: request.sessionID },
            target.id,
          )
        }
      }
    })

    notification.show()
    return { shown: true, reason: "shown" }
  }

  dispose(): void {
    for (const notification of this.activeNotifications) {
      try {
        notification.close()
      } catch {
        // Ignore teardown errors when the app is shutting down.
      }
    }
    this.activeNotifications.clear()
    this.seenIds.clear()
  }

  private findFocusedWindow(): TargetWindow | undefined {
    for (const win of this.deps.listWindows()) {
      if (!win.isDestroyed() && win.isFocused()) return win
    }
    return undefined
  }

  private pickTargetWindow(callerWindowId: number): TargetWindow | undefined {
    const caller = this.deps.getWindow(callerWindowId)
    if (caller && !caller.isDestroyed()) return caller

    const focused = this.deps.getFocusedWindow()
    if (focused && !focused.isDestroyed()) return focused

    return this.deps.listWindows().find((win) => !win.isDestroyed())
  }

  private trackNotification(notification: NativeNotificationHandle): void {
    while (this.activeNotifications.size >= this.maxActiveNotifications) {
      const oldest = this.activeNotifications.values().next().value
      if (!oldest) break
      this.activeNotifications.delete(oldest)
    }
    this.activeNotifications.add(notification)
  }

  private recordSeenId(key: string): void {
    this.seenIds.add(key)
    while (this.seenIds.size > this.maxDedupeEntries) {
      const oldest = this.seenIds.values().next().value
      if (oldest === undefined) break
      this.seenIds.delete(oldest)
    }
  }
}
