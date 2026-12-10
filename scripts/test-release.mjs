import { runPython } from "./python-launcher.mjs";
runPython(new URL("../dev/release-gate-test.py", import.meta.url), process.argv.slice(2));
