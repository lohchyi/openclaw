import { findCodeRegions, isInsideCode } from "./code-regions.js";
import { stripReasoningTagsFromText } from "./reasoning-tags.js";

const MEMORY_TAG_RE = /<\s*(\/?)\s*relevant[-_]memories\b[^<>]*>/gi;
const MEMORY_TAG_QUICK_RE = /<\s*\/?\s*relevant[-_]memories\b/i;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/u;
const SUSPICIOUS_PREAMBLE_QUICK_RE =
  /<\s*final\b|<\s*think\b|\b(?:let me|i need to|i should|i'm going to|i am going to|the user|sophie[, ]|cybera[, ]|shodan[, ]|for the record)\b|[\u3400-\u9fff\uf900-\ufaff]/iu;
const SUSPICIOUS_LINE_RE =
  /^\s*(?:[-*]\s+)?(?:let me\b|i need to\b|i should\b|i'm going to\b|i am going to\b|need to\b|sophie[, :]?\b|cybera[, :]?\b|shodan[, :]?\b|for the record\b|now i\b|supporting evidence\b|root cause\b)/iu;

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

function stripCodeForScoring(text: string): string {
  const codeRegions = findCodeRegions(text);
  if (codeRegions.length === 0) {
    return text;
  }

  let result = "";
  let lastIndex = 0;
  for (const region of codeRegions) {
    result += text.slice(lastIndex, region.start);
    lastIndex = region.end;
  }
  result += text.slice(lastIndex);
  return result;
}

function scoreSuspiciousPreamble(text: string): number {
  const scorableText = stripCodeForScoring(text);
  if (!scorableText.trim()) {
    return 0;
  }
  let score = 0;
  if (/<\s*think\b|<\s*final\b|chain[- ]of[- ]thought|internal reasoning/iu.test(scorableText)) {
    score += 3;
  }
  const lines = scorableText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 8);
  let suspiciousLineCount = 0;
  for (const line of lines) {
    if (SUSPICIOUS_LINE_RE.test(line)) {
      suspiciousLineCount += 1;
      score += 1;
    }
  }
  if (CJK_RE.test(scorableText)) {
    score += suspiciousLineCount > 0 ? 2 : 1;
  }
  if (suspiciousLineCount >= 2) {
    score += 1;
  }
  return score;
}

function looksUserFacingStart(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith("```") || /^<\s*(think|final)\b/i.test(trimmed)) {
    return false;
  }
  const firstLine = trimmed.split("\n", 1)[0] ?? "";
  if (SUSPICIOUS_LINE_RE.test(firstLine)) {
    return false;
  }
  return true;
}

function stripLeakedReasoningPreamble(text: string): string {
  if (!text || !SUSPICIOUS_PREAMBLE_QUICK_RE.test(text)) {
    return text;
  }

  const paragraphCandidates = text.split(/\n{2,}/).filter((part) => part.trim());
  for (let i = 1; i < Math.min(paragraphCandidates.length, 5); i += 1) {
    const prefix = paragraphCandidates.slice(0, i).join("\n\n");
    const suffix = paragraphCandidates.slice(i).join("\n\n").trimStart();
    if (scoreSuspiciousPreamble(prefix) >= 3 && looksUserFacingStart(suffix)) {
      return suffix;
    }
  }

  // Line-split pass uses the same threshold as the paragraph pass (≥3)
  // to avoid false positives on common conversational openers.
  const lineCandidates = text.split("\n");
  for (let i = 1; i < Math.min(lineCandidates.length, 7); i += 1) {
    const prefix = lineCandidates.slice(0, i).join("\n");
    const suffix = lineCandidates.slice(i).join("\n").trimStart();
    if (scoreSuspiciousPreamble(prefix) >= 3 && looksUserFacingStart(suffix)) {
      return suffix;
    }
  }

  return text;
}

// ---------------------------------------------------------------------------
// Structural contamination detector
// Catches garbled reasoning bleed that the preamble stripper misses — duplicated
// metadata blocks, system/instruction fragments, code debris, CSS leaks, etc.
// ---------------------------------------------------------------------------

/** Matches a Conversation-info / Sender / metadata JSON block that leaked into text. */
const CONTAM_METADATA_BLOCK_RE =
  /(?:^|\n)(?:Conversation info|Sender|System:|Inbound Context)[^]*?(?:```\s*\n)?/gi;

/** Matches repeated `"key": "value"` JSON lines not inside code fences. */
const CONTAM_JSON_LINES_RE = /(?:^|\n)\s*"[\w_]+"\s*:\s*"[^"]*"/g;

/** Matches blocks that look like duplicated conversation metadata envelopes. */
const CONTAM_ENVELOPE_RE =
  /\{\s*"(?:message_id|sender_id|schema)"[^}]*\}(?:\s*\{\s*"(?:message_id|sender_id|label|name|username)"[^}]*\})+/gs;

/** Matches CSS/HTML-style debris (font-family declarations, color definitions, etc.). */
const CONTAM_CSS_RE =
  /(?:^|\n)\s*(?:[a-z-]+\s*:\s*[^;]+;\s*){3,}(?:\n|$)/gm;

/** Matches repeated structural markers like ````{json}` or repeated backtick fences. */
const CONTAM_FENCE_RE = /```[^`\n]*```/g;

/** Matches lines that are purely code-like debris (e.g. `.copyOf(randID));`).
 *  Narrow: requires leading `.` (method chain debris) OR trailing `));` (double-close debris)
 *  to avoid stripping valid prose like `client.send(...)` or `npm.install("pkg")`. */
const CONTAM_CODE_DEBRIS_RE =
  /(?:^|\n)\s*(?:\.\w+\([^)]*\)\)?;?|\}\s*\)?\s*;?\s*$)/gm;

/** Matches copyright / powered-by / notification-settings footers that leaked. */
const CONTAM_FOOTER_RE =
  /(?:^|\n)(?:Copyright ©|Powered by|Manage your notification settings|All rights reserved\.).*$/gim;

/** Matches the OpenClaw-style schema envelope that sometimes leaks. */
const CONTAM_SCHEMA_RE = /"schema"\s*:\s*"openclaw\.[^"]+"/g;

function isInsideAnyCodeRegion(start: number, end: number, text: string): boolean {
  const codeRegions = findCodeRegions(text);
  for (const region of codeRegions) {
    if (start < region.end && end > region.start) {
      return true;
    }
  }
  return false;
}

function stripStructuralContamination(text: string): string {
  if (!text || text.length < 50) {
    return text;
  }

  // 1. Strip duplicated metadata JSON envelopes
  let result = text.replace(CONTAM_ENVELOPE_RE, (match, offset) => {
    if (isInsideAnyCodeRegion(offset, offset + match.length, text)) return match;
    return "";
  });

  // 2. Strip CSS/HTML debris blocks
  result = result.replace(CONTAM_CSS_RE, (match, offset) => {
    if (isInsideAnyCodeRegion(offset, offset + match.length, result)) return match;
    return "";
  });

  // 3. Strip empty/repeated fence markers
  result = result.replace(CONTAM_FENCE_RE, "");

  // 4. Strip leaked code debris lines
  result = result.replace(CONTAM_CODE_DEBRIS_RE, (match, offset) => {
    if (isInsideAnyCodeRegion(offset, offset + match.length, result)) return match;
    return "";
  });

  // 5. Strip leaked footer lines (copyright, powered-by, etc.)
  result = result.replace(CONTAM_FOOTER_RE, "");

  // 6. Strip schema envelope leaks
  result = result.replace(CONTAM_SCHEMA_RE, (match, offset) => {
    if (isInsideAnyCodeRegion(offset, offset + match.length, result)) return match;
    return "";
  });

  // 7. Collapse excessive blank lines left behind
  result = result.replace(/\n{3,}/g, "\n\n");

  return result.trim();
}

export function stripAssistantInternalScaffolding(text: string): string {
  const withoutReasoning = stripReasoningTagsFromText(text, { mode: "preserve", trim: "start" });
  const withoutMemories = stripRelevantMemoriesTags(withoutReasoning);
  const withoutPreamble = stripLeakedReasoningPreamble(withoutMemories);
  const withoutContamination = stripStructuralContamination(withoutPreamble);
  return withoutContamination.trimStart();
}

// Expose for testing
export { stripStructuralContamination };
