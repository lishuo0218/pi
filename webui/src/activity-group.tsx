// Folded processing row: "已思考 3 次 · 执行 2 条命令 · 编辑 1 个文件" standing in
// for the thinking blocks and tool cards between two answers, which expand in
// place (same components, same look, cards open) when clicked. The live group
// opens by itself; the turn's end shuts it.
import type { JSX } from "preact";
import { AssistantContentBlock, AssistantTail } from "./messages";
import { IconChevron } from "./icons";
import { Collapse } from "./collapse";
import { buttonA11y } from "./a11y";
import { ForceOpen, useFold } from "./turn-fold";
import type { DisplayUnit } from "./activity-groups";
import type { ToolStore } from "./tool-store";

/**
 * `已思考 3 次 · 执行 2 条命令 · 编辑 1 个文件 · 查看 4 个文件`, dropping the parts
 * that are zero. A run of calls the counts ignore (ask_user, todo, custom
 * tools) still has to read as something: it shows its step count.
 */
function groupLabel(unit: Extract<DisplayUnit, { kind: "group" }>): string {
  const parts: string[] = [];
  if (unit.thinking > 0) parts.push(`已思考 ${unit.thinking} 次`);
  if (unit.commands > 0) parts.push(`执行 ${unit.commands} 条命令`);
  if (unit.edits > 0) parts.push(`编辑 ${unit.edits} 个文件`);
  if (unit.views > 0) parts.push(`查看 ${unit.views} 个文件`);
  if (parts.length === 0) parts.push(`已处理 ${unit.segments.length} 个步骤`);
  return parts.join(" · ");
}

export function ActivityGroup({
  unit,
  toolStore,
  atTurnEnd,
}: {
  unit: Extract<DisplayUnit, { kind: "group" }>;
  toolStore: ToolStore;
  /** The group holds the last assistant message of its turn. */
  atTurnEnd: boolean;
}): JSX.Element {
  // The live group opens on its own; a click pins that for the rest of the turn,
  // and the turn's end shuts it like every other fold.
  const { open, toggle } = useFold(unit.live);
  return (
    <div class={`activity narrow${open ? " open" : ""}${unit.live ? " live" : ""}`}>
      <div class="activity-head sum" onClick={toggle} {...buttonA11y(toggle)} aria-expanded={open}>
        <span class="caret">
          <IconChevron />
        </span>
        <span class="activity-label">{groupLabel(unit)}</span>
      </div>
      <Collapse open={open}>
        <div class="activity-body">
          <ForceOpen.Provider value={open}>
            {unit.segments.map((segment) => (
              <AssistantContentBlock
                key={`${segment.rowId}-${segment.index}`}
                message={segment.message}
                index={segment.index}
                toolStore={toolStore}
              />
            ))}
          </ForceOpen.Provider>
        </div>
      </Collapse>
      {unit.tail === null ? null : <AssistantTail message={unit.tail} atTurnEnd={atTurnEnd} />}
    </div>
  );
}