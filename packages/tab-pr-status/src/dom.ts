import { extractSessionIdFromHref } from "./pr-parser"
import type { PrInfo, PrState, SessionPrStatus } from "./types"

const SVG_NS = "http://www.w3.org/2000/svg"

function createPrIconSvg(state: PrState): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("fill", "currentColor")
  svg.setAttribute("aria-hidden", "true")

  const path = document.createElementNS(SVG_NS, "path")
  if (state === "merged") {
    // GitHub Octicon git-merge (16px)
    path.setAttribute(
      "d",
      "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z",
    )
  } else if (state === "draft") {
    // GitHub Octicon git-pull-request-draft (16px)
    path.setAttribute(
      "d",
      "M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z",
    )
  } else if (state === "closed") {
    // GitHub Octicon git-pull-request-closed (16px)
    path.setAttribute(
      "d",
      "M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.28a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L10.81 3.25l.97.97a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215l-.97-.97-.97.97a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l.97-.97-.97-.97a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l.97.97ZM3.25 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z",
    )
  } else {
    // GitHub Octicon git-pull-request (16px) for open / pending / failing
    path.setAttribute(
      "d",
      "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
    )
  }
  svg.appendChild(path)
  return svg
}

function statusSignature(status: SessionPrStatus): string {
  const prs = status.prs
    .map((p) => `${p.owner}/${p.repo}#${p.number}:${p.state}:${p.statusLabel}:${p.additions}:${p.deletions}:${p.title}`)
    .join("|")
  return `${status.aggregateState ?? ""}|${prs}`
}

export function shouldHidePopoverOnScroll(
  popover: Pick<Node, "contains"> | null,
  target: EventTarget | null,
): boolean {
  if (!popover) return false
  if (target && (target === (popover as unknown) || popover.contains(target as Node))) {
    return false
  }
  return true
}

export class SidebarBadgeController {
  private statuses = new Map<string, SessionPrStatus>()
  private observer: MutationObserver | null = null
  private scheduledFrame: number | null = null
  private popoverEl: HTMLDivElement | null = null
  private popoverSessionId: string | null = null
  private hideTimer: number | null = null
  private enabled = true
  private readonly openExternal: (url: string) => void

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.hidePopoverNow()
  }

  private readonly onWindowScroll = (event: Event) => {
    if (shouldHidePopoverOnScroll(this.popoverEl, event.target)) {
      this.hidePopoverNow()
    }
  }

  constructor(options: { readonly openExternal: (url: string) => void }) {
    this.openExternal = options.openExternal
  }

  start(): void {
    if (this.observer) return
    this.observer = new MutationObserver(() => this.scheduleSync())
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "data-orientation"],
    })
    window.addEventListener("keydown", this.onKeyDown)
    window.addEventListener("scroll", this.onWindowScroll, true)
    this.scheduleSync()
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.hidePopoverNow()
      this.removeAllBadges()
      return
    }
    this.scheduleSync()
  }

  setStatuses(next: Record<string, SessionPrStatus>): void {
    this.statuses = new Map(Object.entries(next))
    this.scheduleSync()
    if (this.popoverSessionId && this.popoverEl) {
      const updated = this.statuses.get(this.popoverSessionId)
      if (!updated || updated.prs.length === 0) {
        this.hidePopoverNow()
      } else {
        this.populatePopover(this.popoverEl, updated.prs)
      }
    }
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
    window.removeEventListener("keydown", this.onKeyDown)
    window.removeEventListener("scroll", this.onWindowScroll, true)
    this.hidePopoverNow()
    this.removeAllBadges()
  }

  private scheduleSync(): void {
    if (this.scheduledFrame !== null) return
    this.scheduledFrame = requestAnimationFrame(() => {
      this.scheduledFrame = null
      this.syncAllTabs()
    })
  }

  private syncAllTabs(): void {
    if (!this.enabled) {
      this.removeAllBadges()
      return
    }

    const tabs = document.querySelectorAll<HTMLElement>('[data-titlebar-tab][data-orientation="vertical"]')
    for (const tab of tabs) {
      const link = tab.querySelector<HTMLAnchorElement>('a[data-slot="tab-link"]')
      const sessionId = extractSessionIdFromHref(link?.getAttribute("href") ?? null)
      const status = sessionId ? this.statuses.get(sessionId) : undefined

      if (!sessionId || !status || !status.aggregateState || status.prs.length === 0) {
        this.clearTabBadge(tab)
        continue
      }

      const sig = statusSignature(status)
      const existing = tab.querySelector<HTMLButtonElement>("[data-tab-pr-pill]")
      if (existing && existing.dataset.tabPrSig === sig && existing.dataset.tabPrSession === sessionId) {
        continue
      }

      this.renderTabBadge(tab, sessionId, status, sig)
    }
  }

  private renderTabBadge(tab: HTMLElement, sessionId: string, status: SessionPrStatus, sig: string): void {
    const state = status.aggregateState
    if (!state) {
      this.clearTabBadge(tab)
      return
    }

    let pill = tab.querySelector<HTMLButtonElement>("[data-tab-pr-pill]")
    if (!pill) {
      pill = document.createElement("button")
      pill.type = "button"
      pill.setAttribute("data-tab-pr-pill", "true")

      pill.addEventListener("pointerdown", (e) => {
        e.stopPropagation()
      })
      pill.addEventListener("mousedown", (e) => {
        e.stopPropagation()
      })
      pill.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        const sid = pill?.dataset.tabPrSession
        if (!sid) return
        const current = this.statuses.get(sid)
        if (!current || current.prs.length === 0) return
        if (current.prs.length === 1) {
          this.openExternal(current.prs[0].url)
        } else if (pill) {
          this.showPopover(tab, sid, current.prs)
        }
      })
      pill.addEventListener("pointerenter", () => {
        const sid = pill?.dataset.tabPrSession
        if (!sid) return
        const current = this.statuses.get(sid)
        if (!current || current.prs.length === 0) return
        this.cancelHide()
        this.showPopover(tab, sid, current.prs)
      })
      pill.addEventListener("pointerleave", () => {
        this.scheduleHide()
      })

      tab.appendChild(pill)
    }

    pill.dataset.tabPrSession = sessionId
    pill.dataset.tabPrSig = sig
    pill.dataset.tabPrState = state
    pill.setAttribute(
      "aria-label",
      status.prs.length === 1
        ? `${status.prs[0].statusLabel}: #${status.prs[0].number} ${status.prs[0].title}`
        : `${status.prs.length} pull requests`,
    )

    pill.replaceChildren(createPrIconSvg(state))
    if (status.prs.length > 1) {
      const count = document.createElement("span")
      count.setAttribute("data-tab-pr-count", "true")
      count.textContent = String(status.prs.length)
      pill.appendChild(count)
    }

    tab.setAttribute("data-tab-pr-badge", "true")
    if (status.prs.length > 1) {
      tab.setAttribute("data-tab-pr-multi", "true")
    } else {
      tab.removeAttribute("data-tab-pr-multi")
    }
  }

  private clearTabBadge(tab: HTMLElement): void {
    tab.removeAttribute("data-tab-pr-badge")
    tab.removeAttribute("data-tab-pr-multi")
    tab.querySelector("[data-tab-pr-pill]")?.remove()
  }

  private removeAllBadges(): void {
    const tabs = document.querySelectorAll<HTMLElement>("[data-tab-pr-badge]")
    for (const tab of tabs) {
      this.clearTabBadge(tab)
    }
    const stray = document.querySelectorAll("[data-tab-pr-pill]")
    for (const el of stray) {
      el.remove()
    }
  }

  private showPopover(anchorTab: HTMLElement, sessionId: string, prs: readonly PrInfo[]): void {
    if (!this.popoverEl) {
      const el = document.createElement("div")
      el.setAttribute("data-tab-pr-popover", "true")
      el.setAttribute("role", "dialog")
      el.addEventListener("pointerenter", () => this.cancelHide())
      el.addEventListener("pointerleave", () => this.scheduleHide())
      document.body.appendChild(el)
      this.popoverEl = el
    }

    const theme = anchorTab.closest("[data-theme]")?.getAttribute("data-theme")
    if (theme) this.popoverEl.setAttribute("data-theme", theme)
    const scheme = anchorTab.closest("[data-color-scheme]")?.getAttribute("data-color-scheme")
    if (scheme) this.popoverEl.setAttribute("data-color-scheme", scheme)

    this.popoverSessionId = sessionId
    this.populatePopover(this.popoverEl, prs)

    const rect = anchorTab.getBoundingClientRect()
    const sidebar = anchorTab.closest<HTMLElement>('[data-slot="vertical-tabs-sidebar"]')
    const rightEdge = sidebar ? sidebar.getBoundingClientRect().right : rect.right

    this.popoverEl.style.left = `${Math.round(rightEdge + 8)}px`
    this.popoverEl.style.top = `${Math.round(rect.top)}px`

    // Clamp to viewport bounds after layout
    const popRect = this.popoverEl.getBoundingClientRect()
    if (popRect.bottom > window.innerHeight - 12) {
      const top = Math.max(12, window.innerHeight - popRect.height - 12)
      this.popoverEl.style.top = `${Math.round(top)}px`
    }
    if (popRect.right > window.innerWidth - 12) {
      const left = Math.max(12, rect.left - popRect.width - 8)
      this.popoverEl.style.left = `${Math.round(left)}px`
    }
  }

  private populatePopover(container: HTMLDivElement, prs: readonly PrInfo[]): void {
    const fragment = document.createDocumentFragment()

    for (const pr of prs) {
      const item = document.createElement("button")
      item.type = "button"
      item.setAttribute("data-tab-pr-popover-item", "true")
      item.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.openExternal(pr.url)
        this.hidePopoverNow()
      })

      const title = document.createElement("div")
      title.setAttribute("data-tab-pr-popover-title", "true")
      title.textContent = pr.title

      const meta = document.createElement("div")
      meta.setAttribute("data-tab-pr-popover-meta", "true")

      const statusSpan = document.createElement("span")
      statusSpan.setAttribute("data-tab-pr-popover-status", "true")
      statusSpan.setAttribute("data-tab-pr-state", pr.state)
      statusSpan.appendChild(createPrIconSvg(pr.state))
      const label = document.createElement("span")
      label.textContent = pr.statusLabel
      statusSpan.appendChild(label)

      const sep = document.createElement("span")
      sep.setAttribute("data-tab-pr-popover-sep", "true")
      sep.textContent = "·"

      const repo = document.createElement("span")
      repo.setAttribute("data-tab-pr-popover-repo", "true")
      repo.textContent = `${pr.owner}/${pr.repo}`

      const num = document.createElement("span")
      num.setAttribute("data-tab-pr-popover-num", "true")
      num.textContent = `#${pr.number}`

      meta.append(statusSpan, sep, repo, num)

      if (pr.additions > 0 || pr.deletions > 0) {
        const diff = document.createElement("span")
        diff.setAttribute("data-tab-pr-popover-diff", "true")

        const add = document.createElement("span")
        add.setAttribute("data-tab-pr-popover-add", "true")
        add.textContent = `+${pr.additions}`

        const del = document.createElement("span")
        del.setAttribute("data-tab-pr-popover-del", "true")
        del.textContent = `-${pr.deletions}`

        diff.append(add, del)
        meta.appendChild(diff)
      }

      item.append(title, meta)
      fragment.appendChild(item)
    }

    container.replaceChildren(fragment)
  }

  private cancelHide(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer)
      this.hideTimer = null
    }
  }

  private scheduleHide(): void {
    this.cancelHide()
    this.hideTimer = window.setTimeout(() => {
      this.hidePopoverNow()
    }, 140)
  }

  private hidePopoverNow(): void {
    this.cancelHide()
    if (this.popoverEl) {
      this.popoverEl.remove()
      this.popoverEl = null
    }
    this.popoverSessionId = null
  }
}
