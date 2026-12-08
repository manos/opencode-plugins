import { Plugin } from "@opencode/plugin"
import { GitHubPrService } from "./github"
import { TabPrStatusRpc } from "./rpc"
import type { SessionPrQuery } from "./types"

interface BatchStatusInput {
  readonly sessions: readonly SessionPrQuery[]
  readonly includeBranchPr: boolean
  readonly force?: boolean
}

export default Plugin.define({
  id: "tab-pr-status",
  async setup(ctx) {
    const service = new GitHubPrService()
    const registration = await ctx.rpc.register(TabPrStatusRpc, {
      batchStatus: async (rawInput, callCtx) => {
        const input = rawInput as BatchStatusInput
        const results = await service.resolveSessions(input.sessions, {
          includeBranchPr: input.includeBranchPr,
          force: input.force,
          signal: callCtx.signal,
        })
        return { results }
      },
    })

    return async () => {
      await registration.dispose()
      service.clearCache()
    }
  },
})
