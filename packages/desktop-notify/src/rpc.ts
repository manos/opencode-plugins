import { Rpc } from "@opencode/plugin/rpc"

export const DesktopNotifyRpc = Rpc.define({
  id: "desktop-notify",
  methods: {
    send: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          subtitle: { type: "string" },
          sound: { type: "boolean" },
          sessionID: { type: "string" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          sessionID: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
        required: ["id", "title", "body", "sessionID"],
        additionalProperties: false,
      },
      errors: {
        invalid_input: {
          type: "object",
          properties: {
            message: { type: "string" },
          },
          required: ["message"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {
    notify: {
      schema: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          subtitle: { anyOf: [{ type: "string" }, { type: "null" }] },
          sound: { anyOf: [{ type: "boolean" }, { type: "null" }] },
          sessionID: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
        required: ["id", "title", "body", "subtitle", "sound", "sessionID"],
        additionalProperties: false,
      },
    },
  },
})
