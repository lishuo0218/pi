// Which content of the transcript folds into one summarised line: every run of
// thinking blocks and tool calls between two drawn texts (the assistant's own
// words), across messages, reads as one line — "已思考 3 次 · 执行 2 条命令 ·
// 编辑 1 个文件 · 查看 4 个文件". A drawn text ends the run, and so does a row
// that is not an assistant message.
import { MUTATING_TOOLS, VIEW_TOOLS, pathKey } from "./file-tools";
import { toolPathArg } from "./path-label";
import type { AssistantContent, AssistantMessage } from "./protocol";
import type { StreamRow } from "./session-store";

/** One folded content block, located by the row and content index it came from. */
export type ActivitySegment = {
  rowId: string;
  message: AssistantMessage;
  /** Index in `message.content`. */
  index: number;
};

/**
 * What the stream renders, in order. A group stands in for the assistant
 * content that folded; a row is a transcript row drawn as before, minus the
 * blocks a group took.
 */
export type DisplayUnit =
  | {
      kind: "group";
      id: string;
      segments: ActivitySegment[];
      /** Thinking blocks folded here. */
      thinking: number;
      /** bash calls folded here. */
      commands: number;
      /** Distinct files edited or written here. */
      edits: number;
      /** Distinct files read, searched or listed here. */
      views: number;
      /** Belongs to the running turn: expanded by default. */
      live: boolean;
      /** Message whose footer / running line renders under this group. */
      tail: AssistantMessage | null;
    }
  | {
      kind: "row";
      id: string;
      row: StreamRow;
      /** Content indices a group took over; not drawn by this unit. */
      hidden: number[];
      /**
       * This unit holds the message's end (running line, error, footer), so it
       * draws it. False for the text slices before the message's last one.
       */
      end: boolean;
    };

/** What one folded block counts as in the summary line. */
type Category = "thinking" | "command" | "edit" | "view" | "other";

/** One block of a message, in content order: activity that folds, or a text. */
type Piece =
  | { kind: "activity"; index: number; category: Category; file: string | null }
  | { kind: "text"; index: number };

function toolCategory(name: string): Category {
  if (name === "bash") return "command";
  if (MUTATING_TOOLS.has(name)) return "edit";
  if (VIEW_TOOLS.has(name)) return "view";
  return "other";
}

/**
 * The message's blocks in order: foldable activity and the texts that end it.
 * A block that draws nothing (an empty text) belongs to neither.
 *
 * A call whose path is still streaming has no file yet and counts on its own.
 */
function piecesOf(message: AssistantMessage): Piece[] {
  const pieces: Piece[] = [];
  for (let index = 0; index < message.content.length; index++) {
    const block = message.content[index]!;
    if (block.type === "text") {
      if (block.text !== "") pieces.push({ kind: "text", index });
    } else if (block.type === "thinking") {
      if (block.thinking !== "") pieces.push({ kind: "activity", index, category: "thinking", file: null });
    } else {
      const path = toolPathArg(block.arguments);
      pieces.push({
        kind: "activity",
        index,
        category: toolCategory(block.name),
        file: path === null ? null : pathKey(path),
      });
    }
  }
  return pieces;
}

/** Everything the run folded so far, and the files it touched, one per path. */
type Run = {
  segments: ActivitySegment[];
  editing: Set<string>;
  viewing: Set<string>;
  thinking: number;
  commands: number;
  /** Count of calls with no path yet: each stands for its own unnamed file. */
  anonymous: number;
};

function emptyRun(): Run {
  return { segments: [], editing: new Set(), viewing: new Set(), thinking: 0, commands: 0, anonymous: 0 };
}

export function groupActivities(rows: StreamRow[], running: boolean): DisplayUnit[] {
  const units: DisplayUnit[] = [];
  const run = emptyRun();
  let tail: AssistantMessage | null = null;

  const flush = (): void => {
    if (run.segments.length === 0) return;
    units.push({
      kind: "group",
      // Row ids are stable across renders, so clicks and scroll survive.
      id: `group-${run.segments[0]!.rowId}`,
      segments: run.segments,
      thinking: run.thinking,
      commands: run.commands,
      edits: run.editing.size,
      views: run.viewing.size,
      live: false,
      tail,
    });
    run.segments = [];
    run.editing = new Set();
    run.viewing = new Set();
    run.thinking = 0;
    run.commands = 0;
    run.anonymous = 0;
    tail = null;
  };

  for (const row of rows) {
    const message = row.message.role === "assistant" ? (row.message as AssistantMessage) : null;
    const pieces = message === null ? [] : piecesOf(message);
    if (message === null || pieces.length === 0) {
      // A user row, or a message with nothing to draw (a streamed one before
      // its first delta): keep it so its running line still shows.
      flush();
      units.push({ kind: "row", id: row.id, row, hidden: [], end: true });
      continue;
    }
    const split = pieces.length > 1;
    for (const [i, piece] of pieces.entries()) {
      const ends = i === pieces.length - 1;
      if (piece.kind === "activity") {
        run.segments.push({ rowId: row.id, message, index: piece.index });
        if (piece.category === "thinking") run.thinking += 1;
        else if (piece.category === "command") run.commands += 1;
        else if (piece.category === "edit") run.editing.add(piece.file ?? `#${run.anonymous++}`);
        else if (piece.category === "view") run.viewing.add(piece.file ?? `#${run.anonymous++}`);
        // Nothing draws below the last block: the message's footer and running
        // line belong under the group instead of a row of its own.
        if (ends) tail = message;
        continue;
      }
      // The text draws, so the folded run ends here: the group goes above it,
      // which is where those calls happened.
      flush();
      units.push({
        kind: "row",
        id: split ? `${row.id}#${piece.index}` : row.id,
        row,
        // A split message draws its text blocks one unit at a time; each unit
        // hides everything but its own text.
        hidden: split ? message.content.map((_, j) => j).filter((j) => j !== piece.index) : [],
        end: ends,
      });
    }
  }
  flush();

  // The newest group of a running turn opens by itself; last unit only, so a
  // finished answer below it does not re-open old activity.
  const last = units[units.length - 1];
  if (running && last?.kind === "group") last.live = true;
  return units;
}