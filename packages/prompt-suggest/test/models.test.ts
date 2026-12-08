import { describe, expect, test } from "bun:test"
import { formatModelKey, parseModelKey, pickAutoModel, type CatalogModel } from "../src/models"

const catalog: CatalogModel[] = [
  { providerID: "openai", id: "gpt-6.1-sol", name: "GPT-6.1 Sol", enabled: true, status: "active" },
  { providerID: "google", id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", enabled: true, status: "active" },
  { providerID: "google", id: "gemini-4-argon", name: "Gemini 4 Argon", enabled: true, status: "active" },
  { providerID: "anthropic", id: "claude-haiku-5-5", name: "Claude Haiku 5.5", enabled: true, status: "active" },
  { providerID: "azure", id: "gpt-6-luna", name: "GPT-6 Luna", enabled: true, status: "active" },
  { providerID: "google", id: "disabled-model", name: "Disabled", enabled: false, status: "active" },
]

describe("model key helpers and auto selection", () => {
  test("formats and parses provider/model keys", () => {
    expect(formatModelKey({ providerID: "google", id: "gemini-4-hydrogen" })).toBe("google/gemini-4-hydrogen")
    expect(parseModelKey("google/gemini-4-hydrogen")).toEqual({
      providerID: "google",
      id: "gemini-4-hydrogen",
    })
    expect(parseModelKey("auto")).toBeNull()
    expect(parseModelKey("")).toBeNull()
    expect(parseModelKey("noslash")).toBeNull()
  })

  test("picks fast small model preferring session provider first, then fast catalog models", () => {
    // Prefers fast model on active session's provider when available
    expect(pickAutoModel(catalog, "anthropic")?.id).toBe("claude-haiku-5-5")
    expect(pickAutoModel(catalog, "azure")?.id).toBe("gpt-6-luna")
    expect(pickAutoModel(catalog, "google")?.id).toBe("gemini-4-hydrogen")

    // Falls back to global fast model when session provider has no small model
    const picked = pickAutoModel(catalog, "openai")
    expect(picked).toEqual({ providerID: "google", id: "gemini-4-hydrogen" })
  })

  test("ignores disabled or inactive models", () => {
    expect(
      pickAutoModel(
        [{ providerID: "google", id: "gemini-4-hydrogen", name: "H", enabled: false, status: "active" }],
        "google",
      ),
    ).toBeNull()
  })
})
