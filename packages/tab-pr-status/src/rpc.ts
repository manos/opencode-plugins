import { Rpc } from "@opencode/plugin/rpc"

const PrInfoSchema = {
  type: "object",
  properties: {
    owner: { type: "string" },
    repo: { type: "string" },
    number: { type: "number" },
    title: { type: "string" },
    url: { type: "string" },
    state: {
      type: "string",
      enum: ["failing", "pending", "open", "draft", "merged", "closed"],
    },
    statusLabel: { type: "string" },
    additions: { type: "number" },
    deletions: { type: "number" },
    headBranch: { type: "string" },
    updatedAt: { type: "string" },
  },
  required: [
    "owner",
    "repo",
    "number",
    "title",
    "url",
    "state",
    "statusLabel",
    "additions",
    "deletions",
    "headBranch",
    "updatedAt",
  ],
  additionalProperties: false,
} as const

const SessionStatusSchema = {
  type: "object",
  properties: {
    sessionId: { type: "string" },
    aggregateState: {
      anyOf: [
        { type: "null" },
        { type: "string", enum: ["failing", "pending", "open", "draft", "merged", "closed"] },
      ],
    },
    prs: {
      type: "array",
      items: PrInfoSchema,
    },
  },
  required: ["sessionId", "aggregateState", "prs"],
  additionalProperties: false,
} as const

export const TabPrStatusRpc = Rpc.define({
  id: "tab-pr-status",
  methods: {
    batchStatus: {
      input: {
        type: "object",
        properties: {
          sessions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sessionId: { type: "string" },
                directory: { type: "string" },
                prUrls: {
                  type: "array",
                  items: { type: "string" },
                },
              },
              required: ["sessionId", "prUrls"],
              additionalProperties: false,
            },
          },
          includeBranchPr: { type: "boolean" },
          force: { type: "boolean" },
        },
        required: ["sessions", "includeBranchPr"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          results: {
            type: "object",
            additionalProperties: SessionStatusSchema,
          },
        },
        required: ["results"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
