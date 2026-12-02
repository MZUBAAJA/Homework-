import { spawn } from "node:child_process";
import path from "node:path";

export interface ReaInspectResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Invokes the cloned `morluto/rea` CLI (`scripts/rea.mjs`) for local
 * web-bundle / page / scenario inspection.
 */
export function runReaCli(
  args: string[],
  reaRoot = path.resolve(process.cwd(), "rea")
): Promise<ReaInspectResult> {
  return new Promise((resolve) => {
    const cliEntry = path.join(reaRoot, "scripts", "rea.mjs");
    const child = spawn(process.execPath, [cliEntry, ...args], {
      cwd: reaRoot,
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
