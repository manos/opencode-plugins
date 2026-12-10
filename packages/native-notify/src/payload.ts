export const MAX_TITLE_LENGTH = 200
export const MAX_BODY_LENGTH = 1000

export interface RawNotificationInput {
  readonly id?: string | null
  readonly title: string
  readonly body?: string | null
  readonly subtitle?: string | null
  readonly sound?: boolean | null
  readonly sessionID?: string | null
}

export interface NotificationEventPayload {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly subtitle: string | null
  readonly sound: boolean | null
  readonly sessionID: string | null
}

export interface NormalizeOptions {
  readonly sessionID?: string | null
  readonly createId?: () => string
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength - 3)}...`
}

function trimOptional(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function normalizeNotificationInput(
  input: RawNotificationInput,
  options: NormalizeOptions = {},
): NotificationEventPayload {
  const title = trimOptional(input.title)
  if (!title) {
    throw new Error("Notification title is required")
  }

  const rawBody = trimOptional(input.body) ?? ""
  const rawSubtitle = trimOptional(input.subtitle)
  const sessionID = trimOptional(input.sessionID) ?? trimOptional(options.sessionID)
  const id = trimOptional(input.id) ?? (options.createId ? options.createId() : crypto.randomUUID())
  const sound = typeof input.sound === "boolean" ? input.sound : null

  return {
    id,
    title: truncate(title, MAX_TITLE_LENGTH),
    body: truncate(rawBody, MAX_BODY_LENGTH),
    subtitle: rawSubtitle ? truncate(rawSubtitle, MAX_TITLE_LENGTH) : null,
    sound,
    sessionID,
  }
}

export function parseNotificationEventPayload(raw: unknown): NotificationEventPayload | null {
  if (!raw || typeof raw !== "object") return null
  const record = raw as Record<string, unknown>

  if (typeof record.id !== "string" || typeof record.title !== "string" || typeof record.body !== "string") {
    return null
  }
  if (record.subtitle !== null && typeof record.subtitle !== "string") return null
  if (record.sound !== null && typeof record.sound !== "boolean") return null
  if (record.sessionID !== null && typeof record.sessionID !== "string") return null

  return {
    id: record.id,
    title: record.title,
    body: record.body,
    subtitle: record.subtitle,
    sound: record.sound,
    sessionID: record.sessionID,
  }
}
