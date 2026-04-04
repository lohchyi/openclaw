import type { AgentMessage } from "@mariozechner/pi-agent-core";

export const PRUNED_HISTORY_IMAGE_MARKER = "[image data removed - already processed by model]";

/** Assistant turns to keep before pruning images. Counts all turns, not just image-bearing ones. */
const PRESERVE_RECENT_ASSISTANT_TURNS = 3;

/**
 * Prune image blocks from older turns to limit persisted context growth.
 * Skips the most recent {@link PRESERVE_RECENT_ASSISTANT_TURNS} assistant
 * turns, which also reduces prompt-cache churn (though prefix stability
 * additionally depends on the replay sanitizer being idempotent).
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
