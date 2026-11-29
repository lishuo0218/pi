// The files the agent changed in one turn, kept at the end of that turn in the
// stream. Collapsed by default to a single line: file count plus the lines this
// turn added and removed; expanding lists each file with its own counts. A row
// opens the preview column on that file's changes for this turn.
// The open flag is owned by the message stream (keyed by turn index): the
// running turn's card moves to a new host unit on every streamed row, so
// instance state here would collapse it while the model is still working.
import type { JSX } from "preact";
import type { SessionTurn } from "./session-files";
import { IconChevron } from "./icons";
import { PathLabel, relativeToCwd, splitPath } from "./path-label";
import { FileIcon } from "./file-icon";
import { Collapse } from "./collapse";
import { openPreview } from "./preview-target";
import type { Theme } from "./theme";

/** "+N −M" badges; a zero count on either side is left out. */
function LineStats({ added, removed }: { added: number; removed: number }): JSX.Element | null {
  if (added + removed === 0) return null;
  return (
    <span class="file-stats">
      {added > 0 ? <span class="stat-add">+{added}</span> : null}
      {removed > 0 ? <span class="stat-del">−{removed}</span> : null}
    </span>
  );
}

export function TurnFilesCard({
  turn,
  cwd,
  theme,
  open,
  onToggle,
}: {
  turn: SessionTurn;
  /** pi's working directory, for the shortened paths. */
  cwd: string | null;
  theme: Theme;
  open: boolean;
  onToggle: () => void;
}): JSX.Element {
  return (
    <div class={`turn-files-card${open ? " open" : ""}`}>
      <button
        class="turn-files-head sum"
        data-tip={open ? "收起本轮的改动" : "展开本轮的改动"}
        onClick={onToggle}
        aria-expanded={open}
      >
        <span class="caret">
          <IconChevron />
        </span>
        <span class="turn-files-count">改动 {turn.files.length} 个文件</span>
        <LineStats added={turn.added} removed={turn.removed} />
      </button>
      <Collapse open={open}>
        <ul class="turn-files-body">
          {turn.files.map((file) => {
            const shown = relativeToCwd(file.path, cwd) ?? file.path;
            const { dir, name } = splitPath(shown);
            // A still-running edit has no diff yet: open the content instead.
            const diff = file.diff === "" ? undefined : { text: file.diff, label: "本轮改动" };
            return (
              <li key={file.path}>
                <button
                  class="file-item"
                  data-tip={diff === undefined ? `预览 ${file.path}` : `在预览中查看本轮的改动：${file.path}`}
                  onClick={() => openPreview(file.path, diff)}
                >
                  <FileIcon path={file.path} theme={theme} />
                  <PathLabel dir={dir} name={name} tip={file.path} />
                  <LineStats added={file.added} removed={file.removed} />
                </button>
              </li>
            );
          })}
        </ul>
      </Collapse>
    </div>
  );
}