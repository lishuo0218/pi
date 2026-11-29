// The composer: a rich draft (paths land in it as chips), pasted or dropped
// images, the delivery-mode toggle while a run is in progress, and the model
// picker. The shell owns what is sent and how.
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CommandInfo, Model, ModelEntry } from "./protocol";
import { IconArrowUp, IconImage, IconStop } from "./icons";
import { ModelPicker } from "./model-picker";
import { carriesPath, PATH_DRAG_TYPE } from "./path-drag";
import {
  chipPaths,
  clearDraft,
  draftText,
  insertDraftChip,
  insertDraftText,
  setDraftText,
} from "./rich-draft";
import { rememberSentChips } from "./user-chips";
import type { Theme } from "./theme";

export type DeliveryMode = "queue" | "steer" | "followUp";

const DELIVERY_OPTIONS: { mode: DeliveryMode; label: string; title: string }[] = [
  { mode: "queue", label: "排队", title: "加入队列，按顺序在当前任务后处理（prompt）" },
  { mode: "steer", label: "插话", title: "当前回合的工具执行结束后立即交给模型（steer）" },
  { mode: "followUp", label: "随后", title: "本轮任务完全结束后再处理（follow_up）" },
];

type Attachment = { id: number; data: string; mimeType: string; previewUrl: string };
let attachSeq = 0;

/** Line height of the draft at its 15px font size, for the auto-grow cap. */
const DRAFT_LINE = 15 * 1.6;
/** The draft grows up to this many lines, then scrolls. */
const DRAFT_MAX_LINES = 8;

export function Composer(props: {
  running: boolean;
  commands: CommandInfo[];
  injected: { v: number; text: string } | null;
  readOnly: boolean;
  theme: Theme;
  model: { id: string; name: string; provider: string } | null;
  models: Model[];
  /** Models added in models.json; each row offers edit and delete. */
  customEntries: ModelEntry[];
  thinkingLevel: string | null;
  thinkingLevels: string[] | null;
  onSetModel: (provider: string, modelId: string) => void;
  onSetThinking: (level: string) => void;
  onAddModel: () => void;
  onEditModel: (entry: ModelEntry) => void;
  onDeleteModel: (entry: ModelEntry) => void;
  onSendWithMode: (mode: DeliveryMode, text: string, images: { data: string; mimeType: string }[]) => void;
  onStop: () => void;
}): JSX.Element {
  // Derived message text of the editor, refreshed on every edit: the editor itself
  // is uncontrolled DOM because chips are not Preact nodes.
  const [draft, setDraft] = useState("");
  const [focus, setFocus] = useState(false);
  // A tree path is hovering the composer: the box shows it accepts the drop.
  const [dropActive, setDropActive] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // Delivery mode matters only while a run is in progress (F-16); queue is
  // the idle default and equals a plain prompt.
  const [mode, setMode] = useState<DeliveryMode>("queue");
  const editorRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const lastInjected = useRef(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // Reserve room at the bottom of the message stream equal to the composer's
  // real height (auto-grow textarea aware) so it never covers content.
  // layout effect: set the variable before first paint, no overlap flash.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = (): void => {
      document.documentElement.style.setProperty("--composer-space", `${el.offsetHeight}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Esc cancelling a drag never sends dragleave to the composer, so a highlight
  // left over from a cancelled drag has to be cleared from dragend.
  useEffect(() => {
    if (!dropActive) return;
    const clear = (): void => setDropActive(false);
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [dropActive]);

  // set_editor_text injection (F-23).
  useEffect(() => {
    if (props.injected && props.injected.v > lastInjected.current) {
      lastInjected.current = props.injected.v;
      const editor = editorRef.current;
      if (editor === null) return;
      setDraftText(editor, props.injected.text);
      syncDraft();
    }
  }, [props.injected]);

  const slashQuery = draft.startsWith("/") && !draft.includes(" ") ? draft.slice(1).toLowerCase() : null;
  const slashMatches = slashQuery !== null
    ? props.commands.filter((c) => c.name.toLowerCase().includes(slashQuery)).slice(0, 8)
    : [];

  const autoGrow = (): void => {
    const editor = editorRef.current;
    if (editor === null) return;
    editor.style.height = "auto";
    editor.style.height = `${Math.min(Math.max(editor.scrollHeight, DRAFT_LINE), DRAFT_LINE * DRAFT_MAX_LINES)}px`;
  };

  /** Pull the editor's text into state after any edit, typed or scripted. */
  const syncDraft = (): void => {
    const editor = editorRef.current;
    if (editor === null) return;
    setDraft(draftText(editor));
    autoGrow();
  };

  const addFiles = (files: FileList | File[]): void => {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    for (const file of images) {
      const reader = new FileReader();
      reader.onload = (): void => {
        const url = String(reader.result);
        const base64 = url.slice(url.indexOf(",") + 1);
        setAttachments((prev) => [
          ...prev,
          { id: ++attachSeq, data: base64, mimeType: file.type, previewUrl: url },
        ]);
      };
      reader.readAsDataURL(file);
    }
  };

  const submit = (): void => {
    if (props.readOnly) return;
    const trimmed = draft.trim();
    if (!trimmed && attachments.length === 0) return;
    const images = attachments.map((a) => ({ data: a.data, mimeType: a.mimeType }));
    const sendMode = props.running ? mode : "queue";
    const message = trimmed || "请看这些图片";
    const editor = editorRef.current;
    if (editor !== null) {
      // Read the chips before clearing: the bubble marks these spans exactly.
      rememberSentChips(message, chipPaths(editor));
      clearDraft(editor);
      // syncDraft puts back the placeholder, which an emptied editor needs.
      syncDraft();
    }
    setAttachments([]);
    requestAnimationFrame(autoGrow);
    props.onSendWithMode(sendMode, message, images);
  };

  const onPaste = (e: ClipboardEvent): void => {
    if (props.readOnly) return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length > 0) {
      e.preventDefault();
      addFiles(files);
      return;
    }
    // Paste as text only: clipboard HTML would drop styled markup into the draft.
    const text = e.clipboardData?.getData("text/plain") ?? "";
    const editor = editorRef.current;
    if (text === "" || editor === null) return;
    e.preventDefault();
    insertDraftText(editor, text);
    syncDraft();
  };

  return (
    <div class="composer-wrap" ref={wrapRef}>
      {slashQuery !== null && slashMatches.length > 0 ? (
        <div class="slash-menu">
          {slashMatches.map((c) => (
            <button
              key={c.name}
              class="slash-item"
              onClick={() => {
                const editor = editorRef.current;
                if (editor === null) return;
                setDraftText(editor, `/${c.name} `);
                syncDraft();
              }}
            >
              <span class="slash-name">/{c.name}</span>
              {c.description ? <span class="slash-desc">{c.description}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <div
        class={`composer${focus ? " focus" : ""}${dropActive ? " drop-active" : ""}`}
        onDragOver={(e) => {
          if (props.readOnly || !carriesPath(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDropActive(true);
        }}
        onDragLeave={(e) => {
          const next = e.relatedTarget;
          if (next instanceof Node && e.currentTarget.contains(next)) return;
          setDropActive(false);
        }}
        onDrop={(e) => {
          const path = e.dataTransfer?.getData(PATH_DRAG_TYPE) ?? "";
          setDropActive(false);
          const editor = editorRef.current;
          if (props.readOnly || path === "" || editor === null) return;
          e.preventDefault();
          insertDraftChip(editor, path, props.theme);
          syncDraft();
        }}
      >
        {attachments.length > 0 ? (
          <div class="attach-row">
            {attachments.map((a) => (
              <div key={a.id} class="attach-thumb">
                <img src={a.previewUrl} alt="附件" />
                <button
                  class="attach-remove"
                  onClick={() => setAttachments((prev) => prev.filter((p) => p.id !== a.id))}
                  data-tip="移除"
                  aria-label="移除附件"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <div
          ref={editorRef}
          class={`draft${draft === "" ? " empty" : ""}`}
          contentEditable={!props.readOnly}
          data-placeholder={props.readOnly ? "本页只读" : "输入消息…"}
          aria-label="消息"
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onInput={syncDraft}
          onKeyDown={(e) => {
            // Enter during IME composition confirms the candidate, it does not send.
            if (e.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          onPaste={onPaste}
        />
        <div class="toolbar">
          {props.running ? (
            <div class="delivery-toggle" role="group" aria-label="投递方式">
              {DELIVERY_OPTIONS.map((opt) => (
                <button
                  key={opt.mode}
                  data-tip={opt.title}
                  class={`delivery-opt${mode === opt.mode ? " active" : ""}`}
                  aria-pressed={mode === opt.mode}
                  onClick={() => setMode(opt.mode)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          ) : null}
          <button
            class="icon-btn"
            data-tip="附加图片"
            aria-label="附加图片"
            onClick={() => fileRef.current?.click()}
          >
            <IconImage size={17} />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              const files = (e.target as HTMLInputElement).files;
              if (files) addFiles(files);
              (e.target as HTMLInputElement).value = "";
            }}
          />
          <div class="spacer" />
          <span class={`composer-hint${focus ? " faded" : ""}`}>Enter 发送 · / 命令</span>
          <ModelPicker
            model={props.model}
            models={props.models}
            customEntries={props.customEntries}
            thinkingLevel={props.thinkingLevel}
            thinkingLevels={props.thinkingLevels}
            onSetModel={props.onSetModel}
            onSetThinking={props.onSetThinking}
            onAddModel={props.onAddModel}
            onEditModel={props.onEditModel}
            onDeleteModel={props.onDeleteModel}
          />
          {props.running ? (
            <button class="composer-stop" data-tip="停止当前回合" aria-label="停止" onClick={() => props.onStop()}>
              <IconStop size={11} />
            </button>
          ) : (
            <button
              class="composer-send"
              data-tip="发送（Enter）"
              aria-label="发送"
              onClick={submit}
              disabled={!draft.trim() && attachments.length === 0}
            >
              <IconArrowUp size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}