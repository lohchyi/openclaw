import { describe, expect, it } from "vitest";
import { stripAssistantInternalScaffolding } from "./assistant-visible-text.js";

describe("stripAssistantInternalScaffolding", () => {
  function expectVisibleText(input: string, expected: string) {
    expect(stripAssistantInternalScaffolding(input)).toBe(expected);
  }

  function createLiteralRelevantMemoriesCodeBlock() {
    return [
      "```xml",
      "<relevant-memories>",
      "sample",
      "</relevant-memories>",
      "```",
      "",
      "Visible text",
    ].join("\n");
  }

  function expectLiteralVisibleText(input: string) {
    expectVisibleText(input, input);
  }

  it.each([
    {
      name: "strips reasoning tags",
      input: ["<thinking>", "secret", "</thinking>", "Visible"].join("\n"),
      expected: "Visible",
    },
    {
      name: "strips relevant-memories scaffolding blocks",
      input: [
        "<relevant-memories>",
        "The following memories may be relevant to this conversation:",
        "- Internal memory note",
        "</relevant-memories>",
        "",
        "User-visible answer",
      ].join("\n"),
      expected: "User-visible answer",
    },
    {
      name: "supports relevant_memories tag variants",
      input: [
        "<relevant_memories>",
        "Internal memory note",
        "</relevant_memories>",
        "Visible",
      ].join("\n"),
      expected: "Visible",
    },
    {
      name: "hides unfinished relevant-memories blocks",
      input: ["Hello", "<relevant-memories>", "internal-only"].join("\n"),
      expected: "Hello\n",
    },
    {
      name: "trims leading whitespace after stripping scaffolding",
      input: [
        "<thinking>",
        "secret",
        "</thinking>",
        "   ",
        "<relevant-memories>",
        "internal note",
        "</relevant-memories>",
        "  Visible",
      ].join("\n"),
      expected: "Visible",
    },
    {
      name: "preserves unfinished reasoning text while still stripping memory blocks",
      input: [
        "Before",
        "<thinking>",
        "secret",
        "<relevant-memories>",
        "internal note",
        "</relevant-memories>",
        "After",
      ].join("\n"),
      expected: "Before\n\nsecret\n\nAfter",
    },
    {
      name: "keeps relevant-memories tags inside fenced code",
      input: createLiteralRelevantMemoriesCodeBlock(),
      expected: undefined,
    },
    {
      name: "keeps literal relevant-memories prose",
      input: "Use `<relevant-memories>example</relevant-memories>` literally.",
      expected: undefined,
    },
    {
      name: "strips suspicious planning preamble before visible reply",
      input: [
        "Let me keep this short.",
        "I need to answer directly.",
        "",
        "You're right. We should add the outbound cleaner.",
      ].join("\n"),
      expected: "You're right. We should add the outbound cleaner.",
    },
    {
      name: "strips cjk reasoning lead-in before visible reply",
      input: [
        "我先想一下这个问题。",
        "Cybera said the post-send filter is the right seam.",
        "You're right. We should patch the send path.",
      ].join("\n"),
      expected: "You're right. We should patch the send path.",
    },
    {
      name: "keeps legitimate self-referential reply text",
      input: "I'm frustrated, but I can still help.",
      expected: undefined,
    },
    {
      name: "keeps ordinary multi-paragraph replies with mild meta phrasing",
      input: [
        "For the record, the quick patch helped.",
        "",
        "We should still harden the outbound cleaner before send.",
      ].join("\n"),
      expected: undefined,
    },
    {
      name: "keeps ordinary cjk multi-paragraph replies",
      input: ["这是正常的第一段回复。", "", "这是正常的第二段回复。"].join("\n"),
      expected: undefined,
    },
    {
      name: "ignores suspicious-looking text inside fenced code blocks",
      input: [
        "```txt",
        "Let me keep this short.",
        "I need to answer directly.",
        "```",
        "",
        "Visible user-facing reply.",
      ].join("\n"),
      expected: undefined,
    },
  ] as const)("$name", ({ input, expected }) => {
    if (expected === undefined) {
      expectLiteralVisibleText(input);
      return;
    }
    expectVisibleText(input, expected);
  });
});
