export interface SubagentListBoxLayout {
  readonly w: "full"
  readonly h?: "full"
  readonly maxH?: number
  readonly minH?: number
  readonly grow?: number
  readonly gap: number
  readonly pad?: number
  readonly px?: number
  readonly py?: number
  readonly fill?: "bg-base"
  readonly scrollY?: boolean
}

export interface SubagentListLayout {
  readonly root: SubagentListBoxLayout
  readonly list: SubagentListBoxLayout
}

const POPOVER_LAYOUT: SubagentListLayout = Object.freeze({
  root: Object.freeze({
    w: "full",
    gap: 6,
    pad: 6,
  }),
  list: Object.freeze({
    w: "full",
    maxH: 360,
    gap: 6,
    scrollY: true,
  }),
})

const PANEL_LAYOUT: SubagentListLayout = Object.freeze({
  root: Object.freeze({
    w: "full",
    h: "full",
    gap: 6,
    px: 12,
    py: 10,
    fill: "bg-base",
  }),
  list: Object.freeze({
    w: "full",
    grow: 1,
    minH: 0,
    gap: 6,
    scrollY: true,
  }),
})

export function getSubagentListLayout(mode: "popover" | "panel"): SubagentListLayout {
  return mode === "popover" ? POPOVER_LAYOUT : PANEL_LAYOUT
}
