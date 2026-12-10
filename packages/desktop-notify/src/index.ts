import { Plugin } from "@opencode/plugin"
import { setupDesktopNotifyServer } from "./server"

export default Plugin.define({
  id: "desktop-notify",
  async setup(ctx) {
    return setupDesktopNotifyServer({
      rpc: {
        register: (definition, handlers) => ctx.rpc.register(definition, handlers as never) as never,
      },
      tool: {
        transform: (callback) => ctx.tool.transform(callback as never),
      },
    })
  },
})
