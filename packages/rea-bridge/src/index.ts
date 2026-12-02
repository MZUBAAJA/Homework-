import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ReaInspectResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Invokes `morluto/rea`:
 * 1) Uses local `REA_REPO_PATH` or `./rea/scripts/rea.mjs` if present.
 * 2) Falls back to `npx --yes rea-agents` so it works out of the box in fresh clones.
 */
export function runReaCli(
  args: string[],
  reaRoot = process.env.REA_REPO_PATH ?? path.resolve(process.cwd(), "rea")
): Promise<ReaInspectResult> {
  return new Promise((resolve) => {
    const cliEntry = path.join(reaRoot, "scripts", "rea.mjs");
    const hasLocal = fs.existsSync(cliEntry);
    const cmd = hasLocal ? process.execPath : process.platform === "win32" ? "npx.cmd" : "npx";
    const cmdArgs = hasLocal ? [cliEntry, ...args] : ["--yes", "rea-agents", ...args];

    const child = spawn(cmd, cmdArgs, {
      cwd: hasLocal ? reaRoot : process.cwd(),
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("close", (code) => {
      resolve({ ok: code === 0, stdout, stderr });
    });
  });
}
