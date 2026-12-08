export type PrState = "failing" | "pending" | "open" | "draft" | "merged" | "closed"

export interface PrRef {
  readonly owner: string
  readonly repo: string
  readonly number: number
}

export interface PrInfo {
  readonly owner: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly url: string
  readonly state: PrState
  readonly statusLabel: string
  readonly additions: number
  readonly deletions: number
  readonly headBranch: string
  readonly updatedAt: string
}

export interface SessionPrQuery {
  readonly sessionId: string
  readonly directory?: string
  readonly prUrls: readonly string[]
}

export interface SessionPrStatus {
  readonly sessionId: string
  readonly aggregateState: PrState | null
  readonly prs: readonly PrInfo[]
}

export interface RawStatusCheckNode {
  readonly __typename?: string
  readonly status?: string | null
  readonly conclusion?: string | null
  readonly state?: string | null
}

export interface RawGitHubPr {
  readonly owner?: string
  readonly repo?: string
  readonly number: number
  readonly title: string
  readonly url: string
  readonly state: string
  readonly isDraft?: boolean
  readonly mergeable?: string | null
  readonly reviewDecision?: string | null
  readonly additions?: number
  readonly deletions?: number
  readonly headRefName?: string
  readonly updatedAt?: string
  readonly statusCheckRollup?:
    | readonly RawStatusCheckNode[]
    | { readonly state?: string | null; readonly contexts?: { readonly nodes?: readonly (RawStatusCheckNode | null)[] } }
    | null
  readonly commits?: {
    readonly nodes?: readonly (
      | {
          readonly commit?: {
            readonly statusCheckRollup?: {
              readonly state?: string | null
              readonly contexts?: { readonly nodes?: readonly (RawStatusCheckNode | null)[] }
            } | null
          } | null
        }
      | null
    )[]
  } | null
}
