import { findCodeRegions, isInsideCode } from "./code-regions.js";
import { stripModelSpecialTokens } from "./model-special-tokens.js";
import { stripReasoningTagsFromText } from "./reasoning-tags.js";

const MEMORY_TAG_RE = /<\s*(\/?)\s*relevant[-_]memories\b[^<>]*>/gi;
const MEMORY_TAG_QUICK_RE = /<\s*\/?\s*relevant[-_]memories\b/i;

/**
 * Strip XML-style tool call tags that models sometimes emit as plain text.
 * Matches `<tool_call>...</tool_call>` and `<function_calls>...</function_calls>`
 * blocks including their content, and also lone opening/closing tags.
 * Skips matches inside fenced code blocks.
 *
 * Limitation: if the stream is truncated after an opening tag (no closing tag),
 * the block regex won’t match and the JSON payload between the dangling
 * opening tag and end-of-string will remain visible. This is a separate edge
 * case better addressed by stream-level truncation handling.
 */
const TOOL_CALL_BLOCK_RE =
  /<\s*(tool_call|function_calls?|tool_calls)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const TOOL_CALL_LONE_TAG_RE = /<\s*\/?\s*(tool_call|function_calls?|tool_calls)\b[^>]*>/gi;
const TOOL_CALL_QUICK_RE = /<\s*\/?\s*(?:tool_call|function_calls?|tool_calls)\b/i;

function stripToolCallXmlTags(text: string): string {
  if (!text || !TOOL_CALL_QUICK_RE.test(text)) {
    return text;
  }
  // First pass: strip full blocks (opening + content + closing)
  let codeRegions = findCodeRegions(text);
  let cleaned = text.replace(TOOL_CALL_BLOCK_RE, (match, _tag, offset) => {
    const endOffset = offset + match.length - 1;
    return (isInsideCode(offset, codeRegions) || isInsideCode(endOffset, codeRegions)) ? match : " ";
  });
  // Recompute code regions after block removal — offsets have shifted.
  codeRegions = findCodeRegions(cleaned);
  // Second pass: strip any remaining lone tags
  cleaned = cleaned.replace(TOOL_CALL_LONE_TAG_RE, (match, _tag, offset) => {
    const endOffset = offset + match.length - 1;
    return (isInsideCode(offset, codeRegions) || isInsideCode(endOffset, codeRegions)) ? match : " ";
  });
  return cleaned;
}

function stripRelevantMemoriesTags(text: string): string {
  if (!text || !MEMORY_TAG_QUICK_RE.test(text)) {
    return text;
  }
  MEMORY_TAG_RE.lastIndex = 0;

  const codeRegions = findCodeRegions(text);
  let result = "";
  let lastIndex = 0;
  let inMemoryBlock = false;

  for (const match of text.matchAll(MEMORY_TAG_RE)) {
    const idx = match.index ?? 0;
    if (isInsideCode(idx, codeRegions)) {
      continue;
    }

    const isClose = match[1] === "/";
    if (!inMemoryBlock) {
      result += text.slice(lastIndex, idx);
      if (!isClose) {
        inMemoryBlock = true;
      }
    } else if (isClose) {
      inMemoryBlock = false;
    }

    lastIndex = idx + match[0].length;
  }

  if (!inMemoryBlock) {
    result += text.slice(lastIndex);
  }

  return result;
}

export function stripAssistantInternalScaffolding(text: string): string {
  const withoutReasoning = stripReasoningTagsFromText(text, { mode: "preserve", trim: "start" });
  const withoutMemories = stripRelevantMemoriesTags(withoutReasoning);
  const withoutToolCalls = stripToolCallXmlTags(withoutMemories);
  const withoutSpecialTokens = stripModelSpecialTokens(withoutToolCalls);
  return withoutSpecialTokens.trimStart();
}
