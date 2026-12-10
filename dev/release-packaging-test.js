"use strict";
// Builds two independent clean source copies and verifies every Stable Release artifact.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const sourceRoot = path.resolve(__dirname, "..");
const version = fs.readFileSync(path.join(sourceRoot, "scripts/build.mjs"), "utf8")
  .match(/FORK_VERSION\s*=\s*"([^"]+)"/)[1];
assert.equal(version, "2026.10.1.0-fork");
const numericVersion = version.replace(/-fork$/, "");
const names = {
  stable: `BTR-${version}-stable.zip`,
  companion: `BTR-Region-Companion-${version}.zip`,
  userscript: `bilibili-thread-ripper-stability-region-${version}.user.js`,
  report: `BTR-${version}-release-report.txt`,
  diff: `BTR-${version}-production-diff.patch`,
  sums: `BTR-${version}-SHA256SUMS.txt`,
};
const checksumNames = [names.stable, names.companion, names.userscript, names.report, names.diff];
const required = Object.values(names);
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "btr-final-seal-"));
const roots = [path.join(tempRoot, "clean-build-1"), path.join(tempRoot, "clean-build-2")];
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function copyCleanSource(destination) {
  fs.cpSync(sourceRoot, destination, {
    recursive: true,
    filter(sourcePath) {
      const relative = path.relative(sourceRoot, sourcePath).split(path.sep);
      if (relative[0] === ".git" || relative[0] === "node_modules" || relative[0] === "dist") return false;
      if (relative[0] === "user_scripts" && relative.length > 1 && relative.at(-1).endsWith(".user.js")) return false;
      if (relative.includes("__pycache__")) return false;
      return true;
    }
  });
}

function runRelease(cleanRoot) {
  const result = spawnSync(npm, ["run", "release"], { cwd: cleanRoot, encoding: "utf8", env: process.env });
  if (result.status !== 0) {
    throw new Error(`Clean release failed in ${cleanRoot}\n${result.stdout || ""}\n${result.stderr || ""}`);
  }
  assert.match(result.stdout, /PASS provenance, frozen-module audit, runtime equivalence, Companion equality, two clean builds/);
  assert.match(result.stdout, /RELEASE TEST STATUS: deterministic=13\/13 PASS/);
  const dist = path.join(cleanRoot, "dist");
  const userScriptRoot = path.join(cleanRoot, "user_scripts", names.userscript);
  assert.ok(fs.existsSync(userScriptRoot), "release userscript source output is missing");
  for (const name of required) {
    const pathName = path.join(dist, name);
    assert.ok(fs.existsSync(pathName), `required artifact missing: ${name}`);
    assert.ok(fs.statSync(pathName).size > 0, `required artifact empty: ${name}`);
  }
  assert.deepEqual(fs.readFileSync(userScriptRoot), fs.readFileSync(path.join(dist, names.userscript)), "userscript copy differs from generated source output");
  const summary = fs.readFileSync(path.join(dist, names.sums), "utf8").trim().split(/\r?\n/);
  const parsed = summary.map(line => {
    const match = line.match(/^([a-f0-9]{64})  (.+)$/);
    assert.ok(match, `invalid SHA256SUMS line: ${line}`);
    return { hash: match[1], file: match[2] };
  });
  assert.deepEqual(parsed.map(item => item.file), checksumNames, "checksum entries must name exactly the five hashed deliverables in fixed order");
  for (const item of parsed) assert.equal(item.hash, hashFile(path.join(dist, item.file)), `${item.file} checksum mismatch`);
  assert.ok(fs.readFileSync(path.join(dist, names.report), "utf8").includes("BYTE-FOR-BYTE IDENTICAL"), "release report is missing runtime equivalence result");
  assert.ok(fs.readFileSync(path.join(dist, names.report), "utf8").includes("Clean build #1"), "release report is missing reproducibility details");
  const diffText = fs.readFileSync(path.join(dist, names.diff), "utf8");
  const diffFiles = [...diffText.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match => match[1]).sort();
  assert.deepEqual(diffFiles, ["CHANGELOG.md", "README.md", "RELEASE_NOTES.md", "region-companion/README.md", "user_scripts/README.md"].sort(), "production diff must contain only the five reviewed documentation files");
  return { cleanRoot, dist, hashes: Object.fromEntries(required.map(name => [name, hashFile(path.join(dist, name))])) };
}

const pythonCheck = String.raw`
import io, json, pathlib, sys, zipfile
root, version, stable_name, companion_name, user_name = sys.argv[1:]
numeric = version.removesuffix("-fork")
root = pathlib.Path(root)
dist = root / "dist"
review_zip = root / "release_inputs/BTR-2026.9.30.6-startup-test.zip"
with zipfile.ZipFile(dist / stable_name) as stable:
    assert stable.testzip() is None
    names = set(stable.namelist())
    assert user_name in names
    assert "scripts/package-release.py" in names
    assert "dev/release-packaging-test.js" in names
    assert not any("warm-handoff" in name.lower() or "2026.9.30.61" in name for name in names)
    bundled_user = stable.read(user_name)
with zipfile.ZipFile(review_zip) as original_bundle:
    original_user_name = next(n for n in original_bundle.namelist() if n.endswith(".user.js"))
    original_user = original_bundle.read(original_user_name)
    original_companion_name = next(n for n in original_bundle.namelist() if "Companion" in n and n.endswith(".zip"))
    original_companion_data = original_bundle.read(original_companion_name)
actual_user = (dist / user_name).read_bytes()
assert bundled_user == actual_user
marker = b"(function () {"
final_runtime = actual_user[actual_user.index(marker):]
original_runtime = original_user[original_user.index(marker):]
normalize = lambda b: b.replace(version.encode(), b"__BTR_RELEASE_VERSION__").replace(b"2026.9.30.6-fork", b"__BTR_RELEASE_VERSION__")
assert normalize(final_runtime) == normalize(original_runtime), "Stable ZIP executable runtime changed"
with zipfile.ZipFile(dist / companion_name) as final_companion, zipfile.ZipFile(io.BytesIO(original_companion_data)) as baseline_companion:
    assert final_companion.testzip() is None
    assert json.loads(final_companion.read("manifest.json"))["version"] == numeric
    assert json.loads(final_companion.read("manifest.json"))["version_name"] == version
    final_exec = {n: final_companion.read(n) for n in final_companion.namelist() if n.startswith("src/") and n.endswith((".js", ".mjs"))}
    prior_exec = {n: baseline_companion.read(n) for n in baseline_companion.namelist() if n.startswith("src/") and n.endswith((".js", ".mjs"))}
    assert final_exec == prior_exec, "Region Companion executable runtime changed"
assert len(final_exec) == 4
with zipfile.ZipFile(dist / stable_name) as stable:
    assert f"dist/{companion_name}" in stable.namelist()
report = (dist / f"BTR-{version}-release-report.txt").read_text()
assert "30.6 Startup Handoff Test ZIP SHA-256" in report
assert "FROZEN MODULE AUDIT" in report
assert "REGION COMPANION" in report
assert "REPRODUCIBILITY" in report
`;

try {
  for (const root of roots) copyCleanSource(root);
  const results = roots.map(runRelease);
  for (const name of required) assert.equal(results[0].hashes[name], results[1].hashes[name], `${name} differs between independent clean releases`);
  const python = process.platform === "win32" ? "py" : "python3";
  const args = process.platform === "win32" ? ["-3", "-c", pythonCheck] : ["-c", pythonCheck];
  const verify = spawnSync(python, [...args, results[0].cleanRoot, version, names.stable, names.companion, names.userscript], { encoding: "utf8" });
  assert.equal(verify.status, 0, `archive runtime/provenance assertions failed\n${verify.stdout}\n${verify.stderr}`);
  console.log("PASS clean build: six required artifacts exist and are non-empty");
  console.log("PASS SHA256SUMS: exactly five deliverable entries match their files");
  console.log("PASS production diff: only the five reviewed documentation files");
  console.log("PASS Stable ZIP runtime and Region Companion executable equality");
  console.log("PASS two independent clean releases produce byte-identical artifacts");
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
