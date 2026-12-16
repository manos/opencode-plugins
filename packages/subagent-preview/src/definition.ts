import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"
import running from "./icons/running.svg?raw"
import { SUBAGENT_SORTS } from "./subagents"

const Prefs = Schema.Struct({
  enabled: Schema.Boolean,
  includeCompleted: Schema.Boolean,
  showWhenSingle: Schema.Boolean,
  sort: Schema.Literals(SUBAGENT_SORTS),
})

export const definition = Plugin.define({
  icons: { running },
  stores: {
    prefs: Store.global(Prefs, {
      enabled: true,
      includeCompleted: true,
      showWhenSingle: false,
      sort: "newest",
    }),
  },
  i18n: {
    en: {
      "settings.section": "Subagent preview",
      "settings.enabled.title": "Show subagent preview pill",
      "settings.enabled.description":
        "Display a composer pill with collapsible live previews when subagents run in a session",
      "settings.completed.title": "Keep finished subagents in list",
      "settings.completed.description":
        "Show completed and failed subagents alongside active ones so you can inspect their results",
      "settings.single.title": "Show for a single subagent",
      "settings.single.description":
        "Show the preview pill even when only one subagent exists in the session (off by default; shows when 2 or more exist)",
      "panel.title": "Subagents",
      "command.togglePanel": "Toggle subagent preview panel",
      "menu.openPanel": "Subagent preview",
    },
  },
})
