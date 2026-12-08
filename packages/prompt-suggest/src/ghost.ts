export interface GhostState {
  readonly text: string | null
  readonly loading: boolean
}

function isVisible(el: Element): boolean {
  if (el.getClientRects().length === 0) return false
  const style = window.getComputedStyle(el)
  return style.visibility !== "hidden" && style.display !== "none"
}

export function findActiveComposerEditor(doc: Document = document): HTMLElement | null {
  const candidates = [...doc.querySelectorAll<HTMLElement>('[data-component="composer-editor"][contenteditable="true"]')].filter(
    isVisible,
  )
  if (candidates.length === 0) return null
  const focused = candidates.find((el) => el === doc.activeElement)
  if (focused) return focused
  return candidates.length === 1 ? candidates[0] : candidates[candidates.length - 1]
}

export function hasBlockingOverlay(doc: Document = document): boolean {
  const overlays = doc.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], [data-component="composer-suggestions"]')
  for (const el of overlays) {
    if (isVisible(el)) return true
  }
  return false
}

export class GhostOverlayController {
  private ghostEl: HTMLDivElement | null = null
  private hiddenPlaceholder: { el: HTMLElement; prevVisibility: string } | null = null
  private state: GhostState = { text: null, loading: false }
  private observer: MutationObserver | null = null
  private scheduledFrame: number | null = null
  private readonly canRender: () => boolean

  constructor(options: { readonly canRender: () => boolean }) {
    this.canRender = options.canRender
  }

  start(): void {
    if (this.observer) return
    this.observer = new MutationObserver(() => this.scheduleSync())
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
    })
    this.scheduleSync()
  }

  setState(next: GhostState): void {
    this.state = next
    this.sync()
  }

  isShowingSuggestion(): boolean {
    return Boolean(this.ghostEl && this.state.text && !this.state.loading)
  }

  clear(): void {
    this.state = { text: null, loading: false }
    this.removeGhost()
  }

  dispose(): void {
    if (this.observer) {
      this.observer.disconnect()
      this.observer = null
    }
    if (this.scheduledFrame !== null) {
      cancelAnimationFrame(this.scheduledFrame)
      this.scheduledFrame = null
    }
    this.removeGhost()
  }

  private scheduleSync(): void {
    if (this.scheduledFrame !== null) return
    this.scheduledFrame = requestAnimationFrame(() => {
      this.scheduledFrame = null
      this.sync()
    })
  }

  private sync(): void {
    const label = this.state.loading ? "Suggesting next prompt..." : this.state.text
    if (!label || !this.canRender() || hasBlockingOverlay()) {
      this.removeGhost()
      return
    }

    const editor = findActiveComposerEditor()
    if (!editor) {
      this.removeGhost()
      return
    }

    const editorText = (editor.textContent ?? "").replace(/\u200B/g, "").trim()
    if (editorText.length > 0) {
      this.removeGhost()
      return
    }

    const container = editor.parentElement
    if (!container) {
      this.removeGhost()
      return
    }

    // Hide OpenCode's native placeholder sibling while our ghost is visible
    const nativePlaceholder = this.findNativePlaceholder(container, editor)
    if (this.hiddenPlaceholder && this.hiddenPlaceholder.el !== nativePlaceholder) {
      this.restorePlaceholder()
    }
    if (nativePlaceholder && !this.hiddenPlaceholder) {
      this.hiddenPlaceholder = {
        el: nativePlaceholder,
        prevVisibility: nativePlaceholder.style.visibility,
      }
      nativePlaceholder.style.visibility = "hidden"
    }

    if (!this.ghostEl || this.ghostEl.parentElement !== container) {
      this.ghostEl?.remove()
      const el = document.createElement("div")
      el.setAttribute("data-prompt-suggest-ghost", "true")
      el.setAttribute("aria-hidden", "true")
      container.appendChild(el)
      this.ghostEl = el
    }

    this.ghostEl.setAttribute("data-prompt-suggest-loading", this.state.loading ? "true" : "false")

    const textSpan = document.createElement("span")
    textSpan.setAttribute("data-prompt-suggest-text", "true")
    textSpan.textContent = label

    if (this.state.loading) {
      this.ghostEl.replaceChildren(textSpan)
    } else {
      const hint = document.createElement("span")
      hint.setAttribute("data-prompt-suggest-hint", "true")
      hint.textContent = "Tab"
      this.ghostEl.replaceChildren(textSpan, hint)
    }
  }

  private findNativePlaceholder(container: HTMLElement, editor: HTMLElement): HTMLElement | null {
    for (const child of container.children) {
      if (child === editor || child === this.ghostEl) continue
      if (!(child instanceof HTMLElement)) continue
      if (child.hasAttribute("data-prompt-suggest-ghost")) continue
      const cls = child.className || ""
      if (cls.includes("pointer-events-none") || child.dataset.slot?.includes("placeholder")) {
        return child
      }
    }
    return null
  }

  private restorePlaceholder(): void {
    if (!this.hiddenPlaceholder) return
    const { el, prevVisibility } = this.hiddenPlaceholder
    el.style.visibility = prevVisibility
    this.hiddenPlaceholder = null
  }

  private removeGhost(): void {
    if (this.ghostEl) {
      this.ghostEl.remove()
      this.ghostEl = null
    }
    this.restorePlaceholder()
  }
}
