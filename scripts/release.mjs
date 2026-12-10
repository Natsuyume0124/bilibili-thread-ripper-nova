// Canonical sealed-candidate gate; explicit mode and artifact identity are required.
import { runPython } from "./python-launcher.mjs";
runPython(new URL("./promote-candidate.py", import.meta.url), process.argv.slice(2));
