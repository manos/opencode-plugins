declare module "electron" {
  export interface NotificationConstructorOptions {
    title?: string
    subtitle?: string
    body?: string
    silent?: boolean
  }

  export class Notification {
    static isSupported(): boolean
    constructor(options?: NotificationConstructorOptions)
    on(event: "show" | "click" | "close" | "failed", listener: (...args: unknown[]) => void): this
    show(): void
    close(): void
  }

  export interface BrowserWindow {
    readonly id: number
    isDestroyed(): boolean
    isFocused(): boolean
    isMinimized(): boolean
    restore(): void
    show(): void
    focus(): void
  }

  export interface NativeImage {}

  export class WebContentsView {}

  export const app: {
    focus(options?: { steal?: boolean }): void
  }
}
