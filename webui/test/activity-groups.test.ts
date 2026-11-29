// Folding of a turn's processing into one summarised line: which content ends
// up in the group, what it counts, where a split message draws its parts, and
// which unit carries the message's footer.
import { describe, expect, it } from "vitest";
import { groupActivities } from "../src/activity-groups.ts";
import type { AssistantContent, AssistantMessage } from "../src/protocol.ts";
import type { StreamRow } from "../src/session-store.ts";

function assistant(content: AssistantContent[], over: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "test",
    provider: "test",
    model: "test",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
    ...over,
  };
}

let rowSeq = 0;
function row(message: StreamRow["message"]): StreamRow {
  rowSeq += 1;
  return { kind: "message", message, id: `row-${rowSeq}` } as StreamRow;
}

const thinking = (text = "hmm"): AssistantContent => ({ type: "thinking", thinking: text });
const text = (value = "answer"): AssistantContent => ({ type: "text", text: value });
const bash = (id = "c1"): AssistantContent => ({ type: "toolCall", id, name: "bash", arguments: { command: "ls" } });
const edit = (path: string, id = `e-${path}`): AssistantContent => ({
  type: "toolCall",
  id,
  name: "edit",
  arguments: { path },
});
const view = (name: string, path: string): AssistantContent => ({
  type: "toolCall",
  id: `v-${name}-${path}`,
  name,
  arguments: { path },
});

/** The single group the rows fold into. */
function onlyGroup(rows: StreamRow[], running = false) {
  const units = groupActivities(rows, running);
  expect(units).toHaveLength(1);
  const group = units[0]!;
  if (group.kind !== "group") throw new Error("expected a group");
  return group;
}

describe("groupActivities", () => {
  it("folds thinking and bash across messages into one group", () => {
    const rows = [row(assistant([thinking(), bash("a")])), row(assistant([thinking(), bash("b")]))];
    const group = onlyGroup(rows);
    expect(group.thinking).toBe(2);
    expect(group.commands).toBe(2);
    expect(group.segments.map((s) => s.index)).toEqual([0, 1, 0, 1]);
    expect(group.live).toBe(false);
  });

  it("folds every tool call, not just bash: edits and views count too", () => {
    const rows = [
      row(assistant([thinking(), bash("a"), edit("src/a.ts"), view("read", "src/b.ts")])),
      row(assistant([view("grep", "src")])),
    ];
    const group = onlyGroup(rows);
    expect(group.kind === "group" && group.thinking).toBe(1);
    expect(group.commands).toBe(1);
    expect(group.edits).toBe(1);
    expect(group.views).toBe(2);
  });

  it("counts files, not calls: one file edited twice is one file", () => {
    const rows = [row(assistant([edit("src/a.ts", "1"), edit("src/a.ts", "2"), view("read", "A.TS")]))];
    const group = onlyGroup(rows);
    expect(group.edits).toBe(1);
    expect(group.views).toBe(1);
  });

  it("fills the group with tools it does not count", () => {
    const ask = { type: "toolCall", id: "q", name: "ask_user", arguments: {} } as AssistantContent;
    const group = onlyGroup([row(assistant([ask]))]);
    expect([group.thinking, group.commands, group.edits, group.views]).toEqual([0, 0, 0, 0]);
    expect(group.segments).toHaveLength(1);
  });

  it("ends the run at the answer text", () => {
    const rows = [row(assistant([thinking(), bash("a")])), row(assistant([thinking(), text()]))];
    const units = groupActivities(rows, false);
    expect(units.map((u) => u.kind)).toEqual(["group", "row"]);
    const last = units[1]!;
    if (last.kind !== "row") throw new Error("expected a row");
    expect(last.hidden).toEqual([0]);
    expect(last.end).toBe(true);
  });

  it("splits a message that talks, then acts: the text draws above its group", () => {
    const message = assistant([text("修一下"), bash("a")]);
    const units = groupActivities([row(message)], false);
    expect(units.map((u) => u.kind)).toEqual(["row", "group"]);
    const spoken = units[0]!;
    if (spoken.kind !== "row") throw new Error("expected a row");
    // Only the text draws: the bash card was folded into the group below.
    expect(spoken.hidden).toEqual([1]);
    // The message ends in its call, so the group carries its footer.
    expect(spoken.end).toBe(false);
    const group = units[1]!;
    if (group.kind !== "group") throw new Error("expected a group");
    expect(group.commands).toBe(1);
    expect(group.tail?.content).toEqual(message.content);
  });

  it("keeps the parts of a split message in content order", () => {
    const units = groupActivities([row(assistant([text("一"), bash("a"), text("二")]))], false);
    expect(units.map((u) => u.kind)).toEqual(["row", "group", "row"]);
    const [first, , last] = units;
    if (first?.kind !== "row" || last?.kind !== "row") throw new Error("expected rows");
    expect(first.hidden).toEqual([1, 2]);
    expect(first.end).toBe(false);
    expect(last.hidden).toEqual([0, 1]);
    expect(last.end).toBe(true);
    expect(first.id).not.toBe(last.id);
  });

  it("ignores empty texts and blocks that draw nothing", () => {
    const group = onlyGroup([row(assistant([thinking(), text(""), thinking("again")]))]);
    expect(group.thinking).toBe(2);
    expect(group.segments.map((s) => s.index)).toEqual([0, 2]);
  });

  it("closes the group at a user row", () => {
    const rows = [
      row(assistant([thinking()])),
      row({ role: "user", content: "hi", timestamp: 2 }),
      row(assistant([thinking(), bash("a")])),
    ];
    const units = groupActivities(rows, false);
    expect(units.map((u) => u.kind)).toEqual(["group", "row", "group"]);
  });

  it("gives the footer to the group that folded a message away", () => {
    const group = onlyGroup([row(assistant([thinking(), bash("a")]))]);
    expect(group.tail?.content).toHaveLength(2);
  });

  it("leaves the footer on the row that still draws", () => {
    const units = groupActivities([row(assistant([thinking(), text()]))], false);
    const last = units[units.length - 1]!;
    if (last.kind !== "row") throw new Error("expected a row");
    expect(last.end).toBe(true);
    expect(units[0]!.kind === "group" && units[0]!.tail).toBe(null);
  });

  it("marks only the newest group of a running turn live", () => {
    const rows = [
      row(assistant([thinking()])),
      row({ role: "user", content: "hi", timestamp: 2 }),
      row(assistant([thinking(), bash("a")])),
    ];
    const idle = groupActivities(rows, false);
    expect(idle.filter((u) => u.kind === "group" && u.live)).toHaveLength(0);
    const live = groupActivities(rows, true);
    expect(live.filter((u) => u.kind === "group" && u.live).map((u) => u.id)).toEqual([
      live[live.length - 1]!.id,
    ]);
  });

  it("does not open a finished group just because the turn runs on", () => {
    const units = groupActivities([row(assistant([thinking(), bash("a")])), row(assistant([text()]))], true);
    const group = units[0]!;
    if (group.kind !== "group") throw new Error("expected a group");
    expect(group.live).toBe(false);
  });

  it("keeps an empty streamed message as its own row so the running line shows", () => {
    const units = groupActivities([row(assistant([], { stopReason: "pending" }))], true);
    expect(units.map((u) => u.kind)).toEqual(["row"]);
  });
});