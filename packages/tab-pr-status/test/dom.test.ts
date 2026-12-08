import { describe, expect, test } from "bun:test"
import { shouldHidePopoverOnScroll } from "../src/dom"

describe("shouldHidePopoverOnScroll", () => {
  test("does not hide when scrolling inside the popover or its descendants", () => {
    const child = {} as EventTarget
    const outside = {} as EventTarget
    const popover = {
      contains(node: Node | null) {
        return node === (child as unknown as Node) || node === (popover as unknown as Node)
      },
    }

    expect(shouldHidePopoverOnScroll(null, outside)).toBe(false)
    expect(shouldHidePopoverOnScroll(popover, popover as unknown as EventTarget)).toBe(false)
    expect(shouldHidePopoverOnScroll(popover, child)).toBe(false)
    expect(shouldHidePopoverOnScroll(popover, outside)).toBe(true)
  })
})
