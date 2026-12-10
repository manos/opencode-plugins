import { describe, expect, test } from "bun:test"
import {
  MAX_BODY_LENGTH,
  MAX_TITLE_LENGTH,
  normalizeNotificationInput,
  parseNotificationEventPayload,
} from "../src/payload"

describe("normalizeNotificationInput", () => {
  test("trims fields, applies defaults, and generates an id when omitted", () => {
    const result = normalizeNotificationInput(
      {
        title: "  Build Complete  ",
        body: "  All checks passed  ",
        subtitle: "  routeplan.me  ",
      },
      { sessionID: "ses_abc123", createId: () => "notif-1" },
    )

    expect(result).toEqual({
      id: "notif-1",
      title: "Build Complete",
      body: "All checks passed",
      subtitle: "routeplan.me",
      sound: null,
      sessionID: "ses_abc123",
    })
  })

  test("rejects missing or blank titles", () => {
    expect(() => normalizeNotificationInput({ title: "" })).toThrow("Notification title is required")
    expect(() => normalizeNotificationInput({ title: "   \n\t  " })).toThrow("Notification title is required")
  })

  test("prefers explicit sessionID and id over defaults", () => {
    const result = normalizeNotificationInput(
      {
        id: "  custom-id  ",
        title: "Deploy finished",
        sessionID: "  ses_explicit  ",
        sound: false,
      },
      { sessionID: "ses_default", createId: () => "generated-id" },
    )

    expect(result).toEqual({
      id: "custom-id",
      title: "Deploy finished",
      body: "",
      subtitle: null,
      sound: false,
      sessionID: "ses_explicit",
    })
  })

  test("normalizes blank optional fields to null or empty string", () => {
    const result = normalizeNotificationInput(
      {
        id: "   ",
        title: "Ready",
        body: "   ",
        subtitle: "   ",
        sessionID: "   ",
      },
      { createId: () => "fallback-id" },
    )

    expect(result).toEqual({
      id: "fallback-id",
      title: "Ready",
      body: "",
      subtitle: null,
      sound: null,
      sessionID: null,
    })
  })

  test("truncates overlong title, subtitle, and body with ellipsis", () => {
    const longTitle = "A".repeat(MAX_TITLE_LENGTH + 40)
    const longBody = "B".repeat(MAX_BODY_LENGTH + 80)

    const result = normalizeNotificationInput(
      {
        title: longTitle,
        subtitle: longTitle,
        body: longBody,
      },
      { createId: () => "long-1" },
    )

    expect(result.title.length).toBe(MAX_TITLE_LENGTH)
    expect(result.title.endsWith("...")).toBe(true)
    expect(result.subtitle?.length).toBe(MAX_TITLE_LENGTH)
    expect(result.subtitle?.endsWith("...")).toBe(true)
    expect(result.body.length).toBe(MAX_BODY_LENGTH)
    expect(result.body.endsWith("...")).toBe(true)
  })
})

describe("parseNotificationEventPayload", () => {
  test("parses valid RPC event payloads", () => {
    expect(
      parseNotificationEventPayload({
        id: "evt-1",
        title: "Done",
        body: "All passed",
        subtitle: null,
        sound: true,
        sessionID: "ses_1",
      }),
    ).toEqual({
      id: "evt-1",
      title: "Done",
      body: "All passed",
      subtitle: null,
      sound: true,
      sessionID: "ses_1",
    })
  })

  test("returns null for malformed event payloads", () => {
    expect(parseNotificationEventPayload(null)).toBeNull()
    expect(parseNotificationEventPayload({ id: "x" })).toBeNull()
    expect(parseNotificationEventPayload({ id: 123, title: "Hi", body: "" })).toBeNull()
  })
})
