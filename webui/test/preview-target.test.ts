// Preview target: the module-level request the file tree, the tool cards and the
// turn's changed-files card open, including the diff each one carries.
import { beforeEach, describe, expect, it } from "vitest";
import { setPiCwd } from "../src/pi-cwd.ts";
import { closePreview, closePreviewUnder, getPreviewRequest, movePreview, openPreview } from "../src/preview-target.ts";

beforeEach(() => {
  closePreview();
});

describe("openPreview", () => {
  it("opens a plain file with no diff to show", () => {
    openPreview("src/a.ts");
    const request = getPreviewRequest();
    expect({ path: request?.path, diff: request?.diff }).toEqual({ path: "src/a.ts", diff: undefined });
  });

  it("carries the diff and what it covers", () => {
    openPreview("src/a.ts", { text: "+1 b", label: "本次改动" });
    expect(getPreviewRequest()?.diff).toEqual({ text: "+1 b", label: "本次改动" });
  });

  it("bumps seq on every open, so reopening reads the file again", () => {
    openPreview("src/a.ts", { text: "+1 b", label: "本轮改动" });
    const first = getPreviewRequest()?.seq ?? 0;
    openPreview("src/a.ts", { text: "+1 b", label: "本轮改动" });
    expect(getPreviewRequest()?.seq).toBe(first + 1);
  });

  it("drops the request on close", () => {
    openPreview("src/a.ts");
    closePreview();
    expect(getPreviewRequest()).toBeNull();
  });
});

describe("movePreview", () => {
  it("follows a renamed file", () => {
    openPreview("src/a.ts");
    movePreview("src/a.ts", "src/b.ts");
    expect(getPreviewRequest()?.path).toBe("src/b.ts");
  });

  it("follows a renamed folder for a file inside it", () => {
    openPreview("src/ui/a.ts");
    movePreview("src/ui", "src/view");
    expect(getPreviewRequest()?.path).toBe("src/view/a.ts");
  });

  it("keeps the diff the preview was opened with", () => {
    openPreview("src/a.ts", { text: "+1 b", label: "本次改动" });
    movePreview("src/a.ts", "src/b.ts");
    expect(getPreviewRequest()?.diff?.label).toBe("本次改动");
  });

  it("leaves a preview of another path alone", () => {
    openPreview("src/a.ts");
    movePreview("src/other.ts", "src/renamed.ts");
    expect(getPreviewRequest()?.path).toBe("src/a.ts");
  });

  it("does not mistake a name prefix for a folder", () => {
    openPreview("src/other.ts");
    movePreview("src/ot", "src/x");
    expect(getPreviewRequest()?.path).toBe("src/other.ts");
  });

  it("follows a rename of a preview opened with the absolute path a tool card carried", () => {
    setPiCwd("C:\\work\\proj");
    openPreview("C:\\work\\proj\\src\\a.ts");
    movePreview("src/a.ts", "src/b.ts");
    expect(getPreviewRequest()?.path).toBe("src/b.ts");
  });
});

describe("closePreviewUnder", () => {
  it("closes a preview of the deleted file", () => {
    openPreview("src/a.ts");
    closePreviewUnder("src/a.ts");
    expect(getPreviewRequest()).toBeNull();
  });

  it("closes a preview of a file inside the deleted folder", () => {
    openPreview("src/ui/a.ts");
    closePreviewUnder("src/ui");
    expect(getPreviewRequest()).toBeNull();
  });

  it("keeps a preview of a path that only shares the name prefix", () => {
    openPreview("src/other.ts");
    closePreviewUnder("src/ot");
    expect(getPreviewRequest()?.path).toBe("src/other.ts");
  });
});
