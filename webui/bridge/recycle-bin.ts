// Sending a file or folder to the Windows recycle bin through the shell COM
// API, so a delete stays recoverable and no npm dependency is needed. Same
// mechanism as the session delete; the folder arm reuses it for the file tree.
import { execFile } from "node:child_process";

/** Move `target` (a file, or a folder when `dir`) to the recycle bin. */
export async function recyclePath(target: string, dir: boolean): Promise<void> {
  if (process.platform !== "win32") throw new Error("回收站删除仅支持 Windows");
  const method = dir ? "DeleteDirectory" : "DeleteFile";
  const escaped = target.replaceAll("'", "''");
  // Add-Type first: some PowerShell installs do not preload the assembly. Both
  // calls take the same three arguments: path, dialog mode, recycle flag.
  const script =
    "Add-Type -AssemblyName Microsoft.VisualBasic; " +
    `[Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')`;
  await new Promise<void>((resolvePromise, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], (error) => {
      if (error) reject(error);
      else resolvePromise();
    });
  });
}