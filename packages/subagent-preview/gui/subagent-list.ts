import ui from "@opencode/ui"
import { getSubagentListLayout } from "./layout"
import {
  computeElapsedMs,
  formatDuration,
  isSubagentSort,
  SUBAGENT_SORTS,
  subagentTimestamp,
  type SubagentItem,
  type SubagentSort,
  type SubagentState,
  type SubagentToolEntry,
} from "./subagents"

export const DEFAULT_MAX_FINISHED = 6

export interface RenderSubagentListInput {
  readonly view: View
  readonly i18n: I18nService
  readonly mode: "popover" | "panel"
  readonly items: readonly SubagentItem[]
  readonly visible: readonly SubagentItem[]
  readonly hiddenCount: number
  readonly showAllFinished: boolean
  readonly sort: SubagentSort
  readonly now: number
  readonly expanded: Readonly<Record<string, boolean>>
  readonly formatModel?: (item: SubagentItem) => string | undefined
  readonly onChangeSort: (sort: SubagentSort) => void
  readonly onToggleRow: (id: string) => void
  readonly onToggleAll: (expand: boolean) => void
  readonly onToggleShowAll: (showAll: boolean) => void
  readonly onOpenSession: (id: string) => void
  readonly onPinPanel?: () => void
}

const HEADER_ROW: UiBoxProps = Object.freeze({
  w: "full",
  align: "center",
  justify: "between",
  gap: 8,
  px: 4,
  pb: 2,
  wrap: true,
})

const HEADING_ROW: UiBoxProps = Object.freeze({
  align: "center",
  gap: 6,
  grow: 1,
  minW: 0,
  shrink: true,
  wrap: true,
})

const ACTIONS_ROW: UiBoxProps = Object.freeze({
  align: "center",
  gap: 4,
})

const EMPTY_COL: UiBoxProps = Object.freeze({
  w: "full",
  py: 16,
  px: 8,
  align: "center",
})

const CARD_BASE: UiFrameProps = Object.freeze({
  direction: "col",
  w: "full",
  radius: 7,
  fill: "surface-1",
  borderWidth: 1,
  clip: 7,
})

const CARD_TOP_ROW: UiBoxProps = Object.freeze({
  w: "full",
  align: "center",
  gap: 2,
  pr: 4,
})

const ROW_TRIGGER: UiBoxProps = Object.freeze({
  grow: 1,
  minW: 0,
  shrink: true,
  align: "start",
  gap: 6,
  px: 8,
  py: 6,
  hover: "surface-hover",
  press: "surface-press",
  focusable: true,
  role: "button",
  cursor: "pointer",
})

const MAIN_COL: UiBoxProps = Object.freeze({
  grow: 1,
  minW: 0,
  shrink: true,
  gap: 2,
})

const TOP_LINE_ROW: UiBoxProps = Object.freeze({
  w: "full",
  align: "start",
  gap: 5,
})

const BODY_COL: UiBoxProps = Object.freeze({
  w: "full",
  gap: 6,
  pt: 6,
  pr: 10,
  pb: 8,
  pl: 26,
})

const TOOLS_COL: UiBoxProps = Object.freeze({
  w: "full",
  gap: 2,
})

const TOOL_ROW: UiBoxProps = Object.freeze({
  w: "full",
  align: "center",
  gap: 6,
})

const FOOTER_ROW: UiBoxProps = Object.freeze({
  w: "full",
  align: "center",
  justify: "between",
  gap: 8,
})

const TITLE_TEXT: UiTextProps = Object.freeze({
  size: 12,
  weight: "semibold",
  color: "text-strong",
})

const COUNTS_TEXT: UiTextProps = Object.freeze({
  size: 11,
  color: "text-weak",
})

const ITEM_TITLE_TEXT: UiTextProps = Object.freeze({
  size: 12,
  weight: "medium",
  color: "text-strong",
  lineHeight: 16,
  wrap: true,
  maxLines: 2,
  grow: 1,
  shrink: true,
})

const DATE_TEXT: UiTextProps = Object.freeze({
  size: 11,
  color: "text-weaker",
  tabular: true,
})

const ACTIVITY_PROSE_TEXT: UiTextProps = Object.freeze({
  size: 11,
  lineHeight: 15,
  color: "text-weak",
  wrap: true,
  maxLines: 2,
})

const ACTIVITY_CODE_TEXT: UiTextProps = Object.freeze({
  size: 11,
  lineHeight: 15,
  color: "text-weak",
  mono: true,
  wrap: true,
  maxLines: 2,
})

const DURATION_TEXT: UiTextProps = Object.freeze({
  size: 11,
  color: "text-weak",
  tabular: true,
  noWrap: true,
})

const TOOL_MARK_TEXT: UiTextProps = Object.freeze({
  size: 11,
  mono: true,
  w: 12,
  textAlign: "center",
})

const TOOL_SUMMARY_TEXT: UiTextProps = Object.freeze({
  size: 11,
  mono: true,
  truncate: true,
  grow: 1,
  shrink: true,
})

const ERROR_BOX: UiFrameProps = Object.freeze({
  direction: "col",
  w: "full",
  px: 8,
  py: 5,
  radius: 5,
  fill: "status-danger-bg",
  border: "status-danger",
  borderWidth: 1,
})

const ERROR_TEXT: UiTextProps = Object.freeze({
  size: 11,
  color: "status-danger-strong",
  wrap: true,
})

const OUTPUT_TEXT: UiTextProps = Object.freeze({
  size: 11,
  lineHeight: 16,
  color: "text-base",
  wrap: true,
  selectable: true,
})

const FOOTER_META_TEXT: UiTextProps = Object.freeze({
  size: 11,
  color: "text-weak",
  truncate: true,
  shrink: true,
})

function toolStatusMark(status: SubagentToolEntry["status"]): string {
  switch (status) {
    case "running":
      return "…"
    case "error":
      return "×"
    case "completed":
      return "✓"
  }
}

function toolStatusColor(status: SubagentToolEntry["status"]): Color {
  switch (status) {
    case "running":
      return "text-base"
    case "error":
      return "status-danger"
    case "completed":
      return "text-weak"
  }
}

function cardBorderColor(state: SubagentState): Color {
  switch (state) {
    case "running":
      return "accent"
    case "failed":
      return "status-danger"
    case "interrupted":
      return "status-warning"
    case "done":
      return "border-weak"
  }
}

function stateIcon(state: SubagentState): { readonly name: IconName; readonly color: Color } {
  switch (state) {
    case "running":
      return { name: "running", color: "accent" }
    case "failed":
      return { name: "circle-x", color: "status-danger" }
    case "interrupted":
      return { name: "warning", color: "status-warning" }
    case "done":
      return { name: "circle-check", color: "status-success" }
  }
}

function formatCountsLabel(items: readonly SubagentItem[]): string {
  let running = 0
  let failed = 0
  let stopped = 0
  let done = 0
  for (const item of items) {
    if (item.state === "running") running += 1
    else if (item.state === "failed") failed += 1
    else if (item.state === "interrupted") stopped += 1
    else done += 1
  }
  const parts: string[] = []
  if (running > 0) parts.push(`${running} running`)
  if (failed > 0) parts.push(`${failed} failed`)
  if (stopped > 0) parts.push(`${stopped} stopped`)
  if (done > 0) parts.push(`${done} done`)
  return parts.join(" · ")
}

export function buildSortOptions(i18n: I18nService): UiSelectOption[] {
  return SUBAGENT_SORTS.map((sort) => ({
    value: sort,
    label: i18n.T(`sort.${sort}`),
  }))
}

export function renderSubagentList(input: RenderSubagentListInput): UiNode {
  const {
    view,
    i18n,
    mode,
    items,
    visible,
    hiddenCount,
    showAllFinished,
    sort,
    now,
    expanded,
    formatModel,
    onChangeSort,
    onToggleRow,
    onToggleAll,
    onToggleShowAll,
    onOpenSession,
    onPinPanel,
  } = input

  const countsLabel = formatCountsLabel(items)
  const allExpanded = visible.length > 0 && visible.every((item) => expanded[item.id] === true)
  const sortOptions = buildSortOptions(i18n)

  const header = ui.row(HEADER_ROW, [
    ui.row(HEADING_ROW, [
      ui.text(i18n.T("panel.title"), TITLE_TEXT),
      countsLabel ? ui.text(countsLabel, COUNTS_TEXT) : null,
    ]),
    ui.row(ACTIONS_ROW, [
      visible.length > 0
        ? ui.select({
            key: "sap-sort",
            label: i18n.T("sort.label"),
            value: sort,
            options: sortOptions,
            onChange: view.Handler((ev) => {
              if (isSubagentSort(ev.value)) onChangeSort(ev.value)
            }),
          })
        : null,
      visible.length > 0
        ? ui.button({
            key: "sap-toggle-all",
            text: allExpanded ? i18n.T("action.collapseAll") : i18n.T("action.expandAll"),
            help: allExpanded ? i18n.T("action.collapseAllHelp") : i18n.T("action.expandAll"),
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => onToggleAll(!allExpanded)),
          })
        : null,
      mode === "popover" && onPinPanel
        ? ui.iconButton({
            key: "sap-pin-panel",
            icon: "layout-right",
            variant: "ghost",
            size: "small",
            label: i18n.T("action.pinPanel"),
            help: i18n.T("action.pinPanel"),
            onPress: view.Handler(() => onPinPanel()),
          })
        : null,
    ]),
  ])

  const listChildren: (UiNode | null)[] = []

  if (visible.length === 0) {
    listChildren.push(
      ui.col(EMPTY_COL, [
        ui.text(i18n.T("list.empty"), { size: 12, color: "text-weak", textAlign: "center" }),
      ]),
    )
  } else {
    for (const item of visible) {
      const rowExpanded = expanded[item.id] === true
      const status = stateIcon(item.state)
      const ts = subagentTimestamp(item)
      const modelLabel = formatModel ? formatModel(item) : item.model
      const indent = item.depth > 0 ? Math.min(item.depth, 3) * 12 : undefined
      const activityTextProps =
        item.preview.activityKind === "code" ? ACTIVITY_CODE_TEXT : ACTIVITY_PROSE_TEXT

      const headerTrigger = ui.row(
        ROW_TRIGGER,
        {
          key: `sap-row:${item.id}`,
          label: item.title,
          onPress: view.Handler(() => onToggleRow(item.id)),
        },
        [
          ui.icon(rowExpanded ? "chevron-down" : "chevron-right", {
            size: 13,
            color: "icon-weak",
            mt: 2,
          }),
          ui.icon(status.name, { size: 13, color: status.color, mt: 2 }),
          ui.col(MAIN_COL, [
            ui.row(TOP_LINE_ROW, [
              ui.text(item.title, ITEM_TITLE_TEXT, { help: item.title }),
              item.agent ? ui.badge({ text: item.agent, variant: "neutral", help: item.agent }) : null,
            ]),
            ts != null ? ui.text(i18n.Date(ts, "monthDayTime"), DATE_TEXT) : null,
            !rowExpanded && item.preview.currentActivity
              ? ui.text(item.preview.currentActivity, activityTextProps, {
                  help: item.preview.currentActivity,
                })
              : null,
          ]),
          item.startedAt != null
            ? ui.text(formatDuration(computeElapsedMs(item, now)), DURATION_TEXT)
            : null,
        ],
      )

      const openIconBtn = ui.iconButton({
        key: `sap-open:${item.id}`,
        icon: "arrow-up-right",
        variant: "ghost",
        size: "small",
        label: `Open ${item.title}`,
        help: i18n.T("action.openSessionHelp"),
        onPress: view.Handler(() => onOpenSession(item.id)),
      })

      let bodyNode: UiNode | null = null
      if (rowExpanded) {
        const toolsLabel = i18n.T("tools.count", { count: item.preview.toolCount })
        const footerMeta = modelLabel ? `${toolsLabel} · ${modelLabel}` : toolsLabel
        const hasBodyDetail =
          Boolean(item.preview.error) ||
          item.preview.recentTools.length > 0 ||
          Boolean(item.preview.latestText)

        bodyNode = ui.col(BODY_COL, [
          item.preview.error
            ? ui.frame(ERROR_BOX, [ui.text(item.preview.error, ERROR_TEXT)])
            : null,
          item.preview.recentTools.length > 0
            ? ui.col(
                TOOLS_COL,
                item.preview.recentTools.map((tool) => {
                  const color = toolStatusColor(tool.status)
                  return ui.row(TOOL_ROW, { key: `sap-tool:${item.id}:${tool.id}` }, [
                    ui.text(toolStatusMark(tool.status), TOOL_MARK_TEXT, { color }),
                    ui.text(tool.summary, TOOL_SUMMARY_TEXT, { color, help: tool.summary }),
                  ])
                }),
              )
            : null,
          item.preview.latestText
            ? ui.frame(
                {
                  direction: "col",
                  w: "full",
                  maxH: mode === "panel" ? 220 : 132,
                  px: 8,
                  py: 6,
                  radius: 5,
                  fill: "bg-base",
                  border: "border-weak",
                  borderWidth: 1,
                  scrollY: true,
                },
                [ui.text(item.preview.latestText, OUTPUT_TEXT)],
              )
            : null,
          !hasBodyDetail && item.preview.currentActivity
            ? ui.text(item.preview.currentActivity, activityTextProps, {
                help: item.preview.currentActivity,
              })
            : null,
          ui.row(FOOTER_ROW, [
            ui.text(footerMeta, FOOTER_META_TEXT, { help: modelLabel ? `${toolsLabel} · ${modelLabel}` : undefined }),
            ui.button({
              key: `sap-open-link:${item.id}`,
              text: i18n.T("action.openSession"),
              icon: "arrow-up-right",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => onOpenSession(item.id)),
            }),
          ]),
        ])
      }

      listChildren.push(
        ui.frame(
          CARD_BASE,
          {
            key: `sap-card:${item.id}`,
            border: cardBorderColor(item.state),
            ml: indent,
          },
          [
            ui.row(CARD_TOP_ROW, [headerTrigger, openIconBtn]),
            rowExpanded ? ui.divider() : null,
            bodyNode,
          ],
        ),
      )
    }

    if (hiddenCount > 0) {
      listChildren.push(
        ui.button({
          key: "sap-show-more",
          w: "full",
          text: i18n.T("action.showMore", { count: hiddenCount }),
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => onToggleShowAll(true)),
        }),
      )
    } else if (showAllFinished && items.length > DEFAULT_MAX_FINISHED) {
      listChildren.push(
        ui.button({
          key: "sap-show-fewer",
          w: "full",
          text: i18n.T("action.showFewer"),
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => onToggleShowAll(false)),
        }),
      )
    }
  }

  const layout = getSubagentListLayout(mode)

  return ui.col(layout.root, [
    header,
    ui.divider(),
    ui.col(layout.list, listChildren),
  ])
}
