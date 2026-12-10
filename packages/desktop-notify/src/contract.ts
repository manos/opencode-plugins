import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

export const ShowNotificationInput = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  subtitle: Schema.NullOr(Schema.String),
  sound: Schema.Boolean,
  serverId: Schema.String,
  sessionID: Schema.NullOr(Schema.String),
  notifyWhenFocused: Schema.Boolean,
})

export const ShowNotificationOutput = Schema.Struct({
  shown: Schema.Boolean,
  reason: Schema.Literals(["shown", "duplicate", "focused", "unsupported"]),
})

export const ActivateSessionEvent = Schema.Struct({
  serverId: Schema.String,
  sessionID: Schema.String,
})

export const ToastFallbackEvent = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
})

export const DesktopNotifyIpc = Ipc.define({
  id: "desktop-notify",
  methods: {
    show: {
      input: ShowNotificationInput,
      output: ShowNotificationOutput,
    },
  },
  events: {
    activate: ActivateSessionEvent,
    toast: ToastFallbackEvent,
  },
})
