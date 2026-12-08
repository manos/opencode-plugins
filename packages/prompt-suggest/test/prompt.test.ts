import { describe, expect, test } from "bun:test"
import { buildSuggestionPrompt, collectRecentTurns, parseSuggestion } from "../src/prompt"

describe("collectRecentTurns", () => {
  test("extracts user and assistant text turns in chronological order, skipping tool noise", () => {
    // OpenCode message.list(order: "desc") returns newest first
    const descMessages = [
      {
        id: "m5",
        type: "idle",
        outcome: "succeeded",
      },
      {
        id: "m4",
        type: "assistant",
        content: [
          { type: "tool", name: "shell", state: { status: "completed", content: [{ type: "text", text: "big log" }] } },
          { type: "text", text: "All 15 tests pass. Ready to commit and push?" },
        ],
      },
      {
        id: "m3",
        type: "user",
        text: "fix the pagination bug",
      },
      {
        id: "m2",
        type: "assistant",
        content: [{ type: "text", text: "Found the cursor bug on line 168." }],
      },
      {
        id: "m1",
        type: "user",
        text: "why did my icons disappear?",
      },
    ]

    const turns = collectRecentTurns(descMessages, 3)
    expect(turns).toEqual([
      { role: "user", text: "why did my icons disappear?" },
      { role: "assistant", text: "Found the cursor bug on line 168." },
      { role: "user", text: "fix the pagination bug" },
      { role: "assistant", text: "All 15 tests pass. Ready to commit and push?" },
    ])
  })

  test("stops at a completed compaction boundary and ignores interrupted idle turns", () => {
    const descMessages = [
      {
        id: "m4",
        type: "assistant",
        content: [{ type: "text", text: "Done with the refactor." }],
      },
      {
        id: "m3",
        type: "user",
        text: "refactor dom.ts",
      },
      {
        id: "m2",
        type: "compaction",
        status: "completed",
      },
      {
        id: "m1",
        type: "user",
        text: "old pre-compaction message",
      },
    ]

    expect(collectRecentTurns(descMessages, 4)).toEqual([
      { role: "user", text: "refactor dom.ts" },
      { role: "assistant", text: "Done with the refactor." },
    ])
  })

  test("builds bounded prompt with conversation context", () => {
    const prompt = buildSuggestionPrompt([
      { role: "user", text: "run tests" },
      { role: "assistant", text: "Tests passed. Want me to commit?" },
    ])
    expect(prompt).toContain("User: run tests")
    expect(prompt).toContain("Assistant: Tests passed. Want me to commit?")
    expect(buildSuggestionPrompt([])).toBeNull()
  })
})

describe("parseSuggestion", () => {
  test("cleans plain text, fenced blocks, quotes, and prefixes", () => {
    expect(parseSuggestion("Commit and push")).toBe("Commit and push")
    expect(parseSuggestion('"Yes, commit and push"')).toBe("Yes, commit and push")
    expect(parseSuggestion("```\nRun the full test suite\n```")).toBe("Run the full test suite")
    expect(parseSuggestion('```json\n{"prompt": "Deploy to staging"}\n```')).toBe("Deploy to staging")
    expect(parseSuggestion("Next prompt: Open a PR for this")).toBe("Open a PR for this")
    expect(parseSuggestion("  Line one\n  line two  ")).toBe("Line one line two")
  })

  test("returns null for NONE, null, empty, or overly long responses", () => {
    expect(parseSuggestion("")).toBeNull()
    expect(parseSuggestion("   ")).toBeNull()
    expect(parseSuggestion("NONE")).toBeNull()
    expect(parseSuggestion("none.")).toBeNull()
    expect(parseSuggestion('{"prompt": null}')).toBeNull()
    expect(parseSuggestion("a".repeat(300))).toBeNull()
  })
})
