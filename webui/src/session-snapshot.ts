// Applying a get_messages snapshot to the stores: turn grouping (the same count
// as the live binder, so file cards keep their turn), tool cards from the
// toolResult messages plus the assistant call args, the checklist, and the
// rows. Also the pre-compaction messages "load earlier" prepends.
import type { AgentMessage, AssistantMessage, ToolResultMessage, UserMessage } from "./protocol";
import { store, todo, tools } from "./stores";
import { turnPreview } from "./turn-preview";
import type { TurnInfo } from "./tool-store";

/** Files a tool call that no user row can place (pre-compaction history). */
export const ORPHAN_TURN: TurnInfo = { index: 0, timestamp: 0, preview: "" };

/** Tool-call args of a message list, by toolCallId (toolResults carry none). */
export function callArgsOf(messages: AgentMessage[]): Map<string, Record<string, unknown>> {
  const callArgs = new Map<string, Record<string, unknown>>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of (message as AssistantMessage).content ?? []) {
      if (block.type !== "toolCall") continue;
      const args = block.arguments;
      if (args && typeof args === "object" && !Array.isArray(args)) {
        callArgs.set(block.id, args as Record<string, unknown>);
      }
    }
  }
  return callArgs;
}

/** Replace the transcript and the per-turn derivation with a snapshot. */
export function applyMessages(messages: AgentMessage[]): void {
  tools.beginHydrate();
  const callArgs = callArgsOf(messages);
  for (const message of messages) {
    if (message.role === "user") {
      const user = message as UserMessage;
      tools.beginTurn(user.timestamp, turnPreview(user.content));
    } else if (message.role === "toolResult") {
      const result = message as ToolResultMessage;
      tools.addFromToolResult(result, callArgs.get(result.toolCallId) ?? {});
      if (result.toolName === "todo") {
        todo.setFromDetails((result as unknown as { details?: Record<string, unknown> }).details);
      }
    }
  }
  store.hydrate(messages, store.state);
}

/** Insert pre-compaction messages in front of the transcript, with their cards. */
export function applyEarlier(messages: AgentMessage[]): void {
  const callArgs = callArgsOf(messages);
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    const result = message as ToolResultMessage;
    tools.addFromToolResult(result, callArgs.get(result.toolCallId) ?? {}, ORPHAN_TURN);
  }
  store.prepend(messages);
}