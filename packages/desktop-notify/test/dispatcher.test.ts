import { describe, expect, test } from "bun:test"
import {
  DesktopNotificationDispatcher,
  type NativeNotificationHandle,
  type NativeNotificationOptions,
  type TargetWindow,
} from "../src/dispatcher"

class FakeNotification implements NativeNotificationHandle {
  readonly options: NativeNotificationOptions
  readonly listeners = new Map<string, Array<() => void>>()
  shown = false
  closed = false

  constructor(options: NativeNotificationOptions) {
    this.options = options
  }

  on(event: "click" | "close" | "failed", listener: () => void): void {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
  }

  show(): void {
    this.shown = true
  }

  close(): void {
    this.closed = true
  }

  trigger(event: "click" | "close" | "failed"): void {
    for (const fn of this.listeners.get(event) ?? []) {
      fn()
    }
  }
}

class FakeWindow implements TargetWindow {
  readonly id: number
  destroyed = false
  focused = false
  minimized = false
  restoreCalls = 0
  showCalls = 0
  focusCalls = 0

  constructor(id: number, init?: { focused?: boolean; minimized?: boolean; destroyed?: boolean }) {
    this.id = id
    this.focused = init?.focused ?? false
    this.minimized = init?.minimized ?? false
    this.destroyed = init?.destroyed ?? false
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  isFocused(): boolean {
    return this.focused
  }

  isMinimized(): boolean {
    return this.minimized
  }

  restore(): void {
    this.minimized = false
    this.restoreCalls++
  }

  show(): void {
    this.showCalls++
  }

  focus(): void {
    this.focused = true
    this.focusCalls++
  }
}

describe("DesktopNotificationDispatcher", () => {
  test("shows a native notification even when a window is focused if notifyWhenFocused is true", () => {
    const created: FakeNotification[] = []
    const win = new FakeWindow(1, { focused: true })
    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {},
      getWindow: (id) => (id === 1 ? win : undefined),
      getFocusedWindow: () => win,
      listWindows: () => [win],
      emitActivate: () => {},
      emitToast: () => {},
    })

    const res = dispatcher.show(
      {
        id: "n-1",
        title: "Build Done",
        body: "All green",
        subtitle: "routeplan.me",
        sound: true,
        serverId: "sidecar",
        sessionID: "ses_1",
        notifyWhenFocused: true,
      },
      1,
    )

    expect(res).toEqual({ shown: true, reason: "shown" })
    expect(created).toHaveLength(1)
    expect(created[0].shown).toBe(true)
    expect(created[0].options).toEqual({
      title: "Build Done",
      body: "All green",
      subtitle: "routeplan.me",
      silent: false,
    })
  })

  test("skips OS notification when focused and notifyWhenFocused is false", () => {
    const created: FakeNotification[] = []
    const win = new FakeWindow(1, { focused: true })
    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {},
      getWindow: () => win,
      getFocusedWindow: () => win,
      listWindows: () => [win],
      emitActivate: () => {},
      emitToast: () => {},
    })

    const res = dispatcher.show(
      {
        id: "n-2",
        title: "Build Done",
        body: "",
        subtitle: null,
        sound: false,
        serverId: "sidecar",
        sessionID: "ses_1",
        notifyWhenFocused: false,
      },
      1,
    )

    expect(res).toEqual({ shown: false, reason: "focused" })
    expect(created).toHaveLength(0)
  })

  test("deduplicates notifications across multiple windows by id", () => {
    const created: FakeNotification[] = []
    const win1 = new FakeWindow(1)
    const win2 = new FakeWindow(2)
    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {},
      getWindow: (id) => (id === 1 ? win1 : win2),
      getFocusedWindow: () => undefined,
      listWindows: () => [win1, win2],
      emitActivate: () => {},
      emitToast: () => {},
    })

    const payload = {
      id: "shared-event-id",
      title: "Done",
      body: "Ready",
      subtitle: null,
      sound: true,
      serverId: "sidecar",
      sessionID: "ses_42",
      notifyWhenFocused: true,
    }

    expect(dispatcher.show(payload, 1)).toEqual({ shown: true, reason: "shown" })
    expect(dispatcher.show(payload, 2)).toEqual({ shown: false, reason: "duplicate" })
    expect(created).toHaveLength(1)
  })

  test("clicking a notification restores and focuses OpenCode and activates the target session", () => {
    const created: FakeNotification[] = []
    const win = new FakeWindow(7, { minimized: true })
    let appFocusCalls = 0
    const activations: Array<{ serverId: string; sessionID: string; windowId: number }> = []

    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {
        appFocusCalls++
      },
      getWindow: (id) => (id === 7 ? win : undefined),
      getFocusedWindow: () => undefined,
      listWindows: () => [win],
      emitActivate: (payload, windowId) => {
        activations.push({ ...payload, windowId })
      },
      emitToast: () => {},
    })

    dispatcher.show(
      {
        id: "click-1",
        title: "RoutePlan Complete",
        body: "Ready to sync",
        subtitle: null,
        sound: true,
        serverId: "sidecar",
        sessionID: "ses_routeplan",
        notifyWhenFocused: true,
      },
      7,
    )

    expect(dispatcher.activeCount()).toBe(1)
    created[0].trigger("click")

    expect(appFocusCalls).toBe(1)
    expect(win.restoreCalls).toBe(1)
    expect(win.showCalls).toBe(1)
    expect(win.focusCalls).toBe(1)
    expect(activations).toEqual([{ serverId: "sidecar", sessionID: "ses_routeplan", windowId: 7 }])
    expect(dispatcher.activeCount()).toBe(0)
  })

  test("falls back to another open window when the originating window was closed", () => {
    const created: FakeNotification[] = []
    const closedWin = new FakeWindow(1, { destroyed: true })
    const liveWin = new FakeWindow(2)
    const activations: Array<{ serverId: string; sessionID: string; windowId: number }> = []

    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {},
      getWindow: (id) => (id === 1 ? closedWin : liveWin),
      getFocusedWindow: () => undefined,
      listWindows: () => [closedWin, liveWin],
      emitActivate: (payload, windowId) => {
        activations.push({ ...payload, windowId })
      },
      emitToast: () => {},
    })

    dispatcher.show(
      {
        id: "click-2",
        title: "Alert",
        body: "",
        subtitle: null,
        sound: false,
        serverId: "sidecar",
        sessionID: "ses_fallback",
        notifyWhenFocused: true,
      },
      1,
    )

    created[0].trigger("click")

    expect(liveWin.showCalls).toBe(1)
    expect(liveWin.focusCalls).toBe(1)
    expect(activations).toEqual([{ serverId: "sidecar", sessionID: "ses_fallback", windowId: 2 }])
  })

  test("returns unsupported when OS notifications are unavailable", () => {
    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => false,
      createNotification: () => {
        throw new Error("should not be called")
      },
      focusApp: () => {},
      getWindow: () => undefined,
      getFocusedWindow: () => undefined,
      listWindows: () => [],
      emitActivate: () => {},
      emitToast: () => {},
    })

    const res = dispatcher.show(
      {
        id: "unsup-1",
        title: "Hi",
        body: "",
        subtitle: null,
        sound: true,
        serverId: "sidecar",
        sessionID: null,
        notifyWhenFocused: true,
      },
      1,
    )

    expect(res).toEqual({ shown: false, reason: "unsupported" })
  })

  test("evicts oldest dedupe ids once maxDedupeEntries is exceeded", () => {
    const created: FakeNotification[] = []
    const dispatcher = new DesktopNotificationDispatcher(
      {
        isSupported: () => true,
        createNotification: (opts) => {
          const n = new FakeNotification(opts)
          created.push(n)
          return n
        },
        focusApp: () => {},
        getWindow: () => undefined,
        getFocusedWindow: () => undefined,
        listWindows: () => [],
        emitActivate: () => {},
        emitToast: () => {},
      },
      { maxDedupeEntries: 2 },
    )

    const base = {
      title: "Ping",
      body: "",
      subtitle: null,
      sound: true,
      serverId: "sidecar",
      sessionID: null,
      notifyWhenFocused: true,
    }

    expect(dispatcher.show({ ...base, id: "a" }, 1).shown).toBe(true)
    expect(dispatcher.show({ ...base, id: "b" }, 1).shown).toBe(true)
    expect(dispatcher.show({ ...base, id: "c" }, 1).shown).toBe(true)
    // "a" was evicted by FIFO cap of 2
    expect(dispatcher.show({ ...base, id: "a" }, 1).shown).toBe(true)
    // "c" is still tracked
    expect(dispatcher.show({ ...base, id: "c" }, 1)).toEqual({ shown: false, reason: "duplicate" })
    expect(created).toHaveLength(4)
  })

  test("scopes deduplication by serverId so two servers do not suppress each other", () => {
    const created: FakeNotification[] = []
    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {},
      getWindow: () => undefined,
      getFocusedWindow: () => undefined,
      listWindows: () => [],
      emitActivate: () => {},
      emitToast: () => {},
    })

    const base = {
      id: "build-done",
      title: "Build Done",
      body: "",
      subtitle: null,
      sound: true,
      sessionID: null,
      notifyWhenFocused: true,
    }

    expect(dispatcher.show({ ...base, serverId: "sidecar" }, 1)).toEqual({ shown: true, reason: "shown" })
    expect(dispatcher.show({ ...base, serverId: "remote-1" }, 1)).toEqual({ shown: true, reason: "shown" })
    expect(dispatcher.show({ ...base, serverId: "sidecar" }, 2)).toEqual({ shown: false, reason: "duplicate" })
    expect(created).toHaveLength(2)
  })

  test("emits toast to the actual focused window once when notifyWhenFocused is false", () => {
    const bgWin = new FakeWindow(1, { focused: false })
    const focusedWin = new FakeWindow(2, { focused: true })
    const toasts: Array<{ title: string; body: string; windowId: number }> = []

    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: () => {
        throw new Error("should not create OS notification")
      },
      focusApp: () => {},
      getWindow: (id) => (id === 1 ? bgWin : focusedWin),
      getFocusedWindow: () => focusedWin,
      listWindows: () => [bgWin, focusedWin],
      emitActivate: () => {},
      emitToast: (payload, windowId) => {
        toasts.push({ ...payload, windowId })
      },
    })

    const payload = {
      id: "focused-toast-1",
      title: "Done",
      body: "Passed",
      subtitle: null,
      sound: true,
      serverId: "sidecar",
      sessionID: "ses_1",
      notifyWhenFocused: false,
    }

    // Even when triggered from background window 1, toast routes to focused window 2
    expect(dispatcher.show(payload, 1)).toEqual({ shown: false, reason: "focused" })
    // Second window forwarding the same event is deduped so toast only fires once
    expect(dispatcher.show(payload, 2)).toEqual({ shown: false, reason: "duplicate" })
    expect(toasts).toEqual([{ title: "Done", body: "Passed", windowId: 2 }])
  })

  test("falls back to emitting toast when Electron fires an async failed event", () => {
    const created: FakeNotification[] = []
    const win = new FakeWindow(3)
    const toasts: Array<{ title: string; body: string; windowId: number }> = []

    const dispatcher = new DesktopNotificationDispatcher({
      isSupported: () => true,
      createNotification: (opts) => {
        const n = new FakeNotification(opts)
        created.push(n)
        return n
      },
      focusApp: () => {},
      getWindow: (id) => (id === 3 ? win : undefined),
      getFocusedWindow: () => undefined,
      listWindows: () => [win],
      emitActivate: () => {},
      emitToast: (payload, windowId) => {
        toasts.push({ ...payload, windowId })
      },
    })

    dispatcher.show(
      {
        id: "fail-1",
        title: "Deploy failed",
        body: "See logs",
        subtitle: null,
        sound: true,
        serverId: "sidecar",
        sessionID: "ses_1",
        notifyWhenFocused: true,
      },
      3,
    )

    expect(dispatcher.activeCount()).toBe(1)
    created[0].trigger("failed")

    expect(dispatcher.activeCount()).toBe(0)
    expect(toasts).toEqual([{ title: "Deploy failed", body: "See logs", windowId: 3 }])
  })

  test("caps activeNotifications when Electron omits close events and cleans up on dispose", () => {
    const created: FakeNotification[] = []
    const dispatcher = new DesktopNotificationDispatcher(
      {
        isSupported: () => true,
        createNotification: (opts) => {
          const n = new FakeNotification(opts)
          created.push(n)
          return n
        },
        focusApp: () => {},
        getWindow: () => undefined,
        getFocusedWindow: () => undefined,
        listWindows: () => [],
        emitActivate: () => {},
        emitToast: () => {},
      },
      { maxActiveNotifications: 2 },
    )

    const base = {
      title: "Ping",
      body: "",
      subtitle: null,
      sound: true,
      serverId: "sidecar",
      sessionID: null,
      notifyWhenFocused: true,
    }

    dispatcher.show({ ...base, id: "1" }, 1)
    dispatcher.show({ ...base, id: "2" }, 1)
    dispatcher.show({ ...base, id: "3" }, 1)

    expect(dispatcher.activeCount()).toBe(2)

    dispatcher.dispose()
    expect(dispatcher.activeCount()).toBe(0)
    expect(created[1].closed).toBe(true)
    expect(created[2].closed).toBe(true)
  })
})
