// File operations behind the file tree: create, rename, and the refusals that
// keep the page inside the working directory. The delete success path sends the
// entry to the real recycle bin, so only its refusals are exercised here.
import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleFileOps } from "../bridge/file-ops.ts";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs.length = 0;
});

/** A temp working directory with one subfolder, `src`. */
async function tempCwd(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-webui-file-ops-"));
  dirs.push(dir);
  await mkdir(join(dir, "src"));
  await writeFile(join(dir, "src", "a.ts"), "const a = 1;\n");
  return dir;
}

/** True when something occupies `path`. */
async function present(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The error a refused operation reports, or null when it succeeded. */
function errorOf(result: unknown): string | null {
  const reply = result as { ok?: unknown; error?: unknown };
  return typeof reply.error === "string" ? reply.error : null;
}

describe("create", () => {
  it("creates an empty file in the working directory", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "create", path: "", name: "notes.md", dir: false }, cwd);
    expect(errorOf(result)).toBeNull();
    expect(await readFile(join(cwd, "notes.md"), "utf-8")).toBe("");
  });

  it("creates a folder inside a subfolder", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "create", path: "src", name: "lib", dir: true }, cwd);
    expect(errorOf(result)).toBeNull();
    expect((await stat(join(cwd, "src", "lib"))).isDirectory()).toBe(true);
  });

  it("refuses a name that already exists", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "create", path: "src", name: "a.ts", dir: false }, cwd);
    expect(errorOf(result)).toBe("已存在同名文件或文件夹");
  });

  it("refuses a folder that would land on an existing file", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "create", path: "src", name: "a.ts", dir: true }, cwd);
    expect(errorOf(result)).toBe("已存在同名文件或文件夹");
  });

  it("refuses names with separators, relative markers or edge spaces", async () => {
    const cwd = await tempCwd();
    for (const name of ["a/b.ts", "..", ".", " a.ts", "a.ts "]) {
      const result = await handleFileOps({ action: "create", path: "", name, dir: false }, cwd);
      expect({ name, error: errorOf(result) !== null }).toEqual({ name, error: true });
    }
  });

  it("refuses a folder outside the working directory", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "create", path: "..", name: "outside", dir: true }, cwd);
    expect(errorOf(result)).toBe("outside working directory");
  });

  it("refuses a field of the wrong type", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "create", path: "", name: 3, dir: false }, cwd);
    expect(errorOf(result)).toBe("请求无效");
  });
});

describe("rename", () => {
  it("renames a file in place, keeping its content", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "rename", path: "src/a.ts", name: "b.ts" }, cwd);
    expect(errorOf(result)).toBeNull();
    expect(await present(join(cwd, "src", "a.ts"))).toBe(false);
    expect(await readFile(join(cwd, "src", "b.ts"), "utf-8")).toBe("const a = 1;\n");
  });

  it("renames a folder and everything under it", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "rename", path: "src", name: "lib" }, cwd);
    expect(errorOf(result)).toBeNull();
    expect(await present(join(cwd, "lib", "a.ts"))).toBe(true);
  });

  it("refuses a name already in the folder", async () => {
    const cwd = await tempCwd();
    await writeFile(join(cwd, "src", "b.ts"), "");
    const result = await handleFileOps({ action: "rename", path: "src/a.ts", name: "b.ts" }, cwd);
    expect(errorOf(result)).toBe("已存在同名文件或文件夹");
  });

  it("refuses to rename the working directory itself", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "rename", path: "", name: "elsewhere" }, cwd);
    expect(errorOf(result)).toBe("不能重命名工作目录");
  });

  it("refuses a path outside the working directory", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "rename", path: "../a.ts", name: "b.ts" }, cwd);
    expect(errorOf(result)).toBe("outside working directory");
  });

  // Windows resolves both names to the same file, so the existence check has to
  // step aside for the case-only rename it exists to allow.
  it.runIf(process.platform === "win32")("allows a rename that only changes case", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "rename", path: "src/a.ts", name: "A.ts" }, cwd);
    expect(errorOf(result)).toBeNull();
    const entries = (await readFile(join(cwd, "src", "A.ts"), "utf-8")).trim();
    expect(entries).toBe("const a = 1;");
  });
});

describe("delete", () => {
  it("refuses to delete the working directory itself", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "delete", path: "" }, cwd);
    expect(errorOf(result)).toBe("不能删除工作目录");
  });

  it("refuses a path outside the working directory", async () => {
    const cwd = await tempCwd();
    const result = await handleFileOps({ action: "delete", path: "../outside" }, cwd);
    expect(errorOf(result)).toBe("outside working directory");
  });
});

describe("dispatch", () => {
  it("refuses an unknown action", async () => {
    const cwd = await tempCwd();
    expect(errorOf(await handleFileOps({ action: "chmod" }, cwd))).toBe("未知操作");
  });

  it("refuses a body that is not an object", async () => {
    const cwd = await tempCwd();
    expect(errorOf(await handleFileOps(null, cwd))).toBe("请求无效");
  });
});