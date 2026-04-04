import { findCodeRegions, isInsideCode } from "./code-regions.js";
import { stripReasoningTagsFromText } from "./reasoning-tags.js";

const MEMORY_TAG_RE = /<\s*(\/?)\s*relevant[-_]memories\b[^<>]*>/gi;
const MEMORY_TAG_QUICK_RE = /<\s*\/?\s*relevant[-_]memories\b/i;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/u;
const SUSPICIOUS_PREAMBLE_QUICK_RE =
  /<\s*final\b|<\s*think\b|\b(?:let me|i need to|i should|i'm going to|i am going to|the user|sophie[, ]|cybera[, ]|shodan[, ]|for the record)\b|[\u3400-\u9fff\uf900-\ufaff]/iu;
const SUSPICIOUS_LINE_RE =
  /^\s*(?:[-*]\s+)?(?:let me\b|i need to\b|i should\b|i'm going to\b|i am going to\b|need to\b|the user\b|sophie[, :]?\b|cybera[, :]?\b|shodan[, :]?\b|for the record\b|now i\b|wait[, ]|actually[, ]|supporting evidence\b|root cause\b)/iu;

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
  if (trimmed.startsWith("```") || trimmed.startsWith("<think") || trimmed.startsWith("<final")) {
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

export function stripAssistantInternalScaffolding(text: string): string {
  const withoutReasoning = stripReasoningTagsFromText(text, { mode: "preserve", trim: "start" });
  const withoutMemories = stripRelevantMemoriesTags(withoutReasoning);
  return stripLeakedReasoningPreamble(withoutMemories).trimStart();
}
