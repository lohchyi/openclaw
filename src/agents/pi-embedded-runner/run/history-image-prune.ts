import type { AgentMessage } from "@mariozechner/pi-agent-core";

export const PRUNED_HISTORY_IMAGE_MARKER = "[image data removed - already processed by model]";

/**
 * Number of most-recent assistant turns whose preceding user/toolResult image
 * blocks are kept intact. Counts all assistant turns, not just image-bearing
 * ones, so text-only turns consume the window.
 */
const PRESERVE_RECENT_ASSISTANT_TURNS = 3;

/**
 * Idempotent cleanup that prunes image blocks from older turns to limit
 * persisted context growth. Called each run; mutates only user/toolResult
 * turns that are older than
 * {@link PRESERVE_RECENT_ASSISTANT_TURNS} assistant replies. Skipping recent
 * turns also reduces prompt-cache churn, though prefix stability additionally
 * depends on the replay sanitizer being idempotent.
 */
export function pruneProcessedHistoryImages(messages: AgentMessage[]): boolean {
  let assistantSeen = 0;
  let pruneBeforeIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant") {
      assistantSeen++;
      if (assistantSeen > PRESERVE_RECENT_ASSISTANT_TURNS) {
        pruneBeforeIndex = i;
        break;
      }
    }
  }
  if (pruneBeforeIndex < 0) {
    return false;
  }

  let didMutate = false;
  for (let i = 0; i < pruneBeforeIndex; i++) {
    const message = messages[i];
    if (
      !message ||
      (message.role !== "user" && message.role !== "toolResult") ||
      !Array.isArray(message.content)
    ) {
      continue;
    }
    for (let j = 0; j < message.content.length; j++) {
      const block = message.content[j];
      if (!block || typeof block !== "object") {
        continue;
      }
      if ((block as { type?: string }).type !== "image") {
        continue;
      }
      message.content[j] = {
        type: "text",
        text: PRUNED_HISTORY_IMAGE_MARKER,
      } as (typeof message.content)[number];
      didMutate = true;
    }
  }

  return didMutate;
}
