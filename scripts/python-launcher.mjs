import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
export function runPython(script, args = []) {
  const choices = process.env.BTR_PYTHON ? [[process.env.BTR_PYTHON, []]]
    : process.platform === "win32" ? [["py", ["-3"]], ["python", []]]
    : [["python3", []], ["python", []]];
  for (const [command, prefix] of choices) {
    // Probe the real interpreter with a deadline; never launch a Store alias unbounded.
    const probe = spawnSync(command, [...prefix, "-c", "import sys; print('BTR_PYTHON3' if sys.version_info >= (3, 9) else 'UNSUPPORTED')"],
      { encoding: "utf8", timeout: 5000, windowsHide: true });
    if (probe.error || probe.status !== 0 || probe.stdout.trim() !== "BTR_PYTHON3") continue;
    const result = spawnSync(command, [...prefix, fileURLToPath(script), ...args], { stdio: "inherit", windowsHide: true });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1; return;
  }
  throw new Error("A working Python 3.9+ interpreter is required; set BTR_PYTHON to its executable.");
}
