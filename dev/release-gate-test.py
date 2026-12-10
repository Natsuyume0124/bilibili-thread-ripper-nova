"""Hermetic adversarial tests for sealed-candidate validation and version promotion."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
import warnings
import copy
import io

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("promote_candidate", ROOT / "scripts/promote-candidate.py")
promote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(promote)
pkg_spec = importlib.util.spec_from_file_location("package_candidate", ROOT / "scripts/package-candidate.py")
package = importlib.util.module_from_spec(pkg_spec)
pkg_spec.loader.exec_module(package)

BASE_VERSION = "2026.10.7.6-fork"
RELEASE_VERSION = "2026.10.8.0-fork"
FROZEN = promote.FROZEN
PASSED = 0
FAILED = 0
TEST_RESULTS = []


def record(name, ok, detail=""):
    global PASSED, FAILED
    TEST_RESULTS.append({"name": name, "status": "PASS" if ok else "FAIL", "detail": detail})
    if ok:
        PASSED += 1
        print(f"PASS {name}")
    else:
        FAILED += 1
        print(f"FAIL {name}: {detail}")


def expect_fail(name, callback, contains=None):
    try:
        callback()
    except Exception as error:
        if contains and contains not in str(error):
            record(name, False, f"expected {contains!r}, got {error!r}")
        else:
            record(name, True)
    else:
        record(name, False, "operation unexpectedly succeeded")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def copy_source(destination):
    ignore = shutil.ignore_patterns(".git", "node_modules", "dist", "release_inputs", "__pycache__", "*.user.js", "BTR-*.patch", "BTR-*.zip")
    shutil.copytree(ROOT, destination, ignore=ignore)


def run_build(workspace, version, output):
    result = subprocess.run(["node", "scripts/build.mjs", "--release", "--version", version, "--output", str(output)], cwd=workspace, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return Path(output).read_bytes()


def build_manifest(workspace, candidate_zip, user_name, user_hash):
    with zipfile.ZipFile(candidate_zip) as archive:
        members = {name: archive.read(name) for name in archive.namelist() if not name.endswith("/")}
    source_hashes = promote.file_hashes(members, "src/")
    companion = promote.file_hashes(members, "region-companion/src/")
    companion = {name.removeprefix("region-companion/"): value for name, value in companion.items()}
    environment = json.loads(subprocess.run(["node", "dev/test-environment.js"], cwd=workspace,
        capture_output=True, text=True, check=True, timeout=10).stdout)
    executed = list(promote.REQUIRED_GROUPS)
    if environment["browser"]["status"] == "PASS": executed.extend(promote.BROWSER_GROUPS)
    if environment["realVideo"]["status"] == "PASS": executed.extend(promote.REAL_VIDEO_GROUPS)
    return {
        "compressionProvenance": promote.compression_environment(),
        "schemaVersion": 1,
        "candidateVersion": BASE_VERSION,
        "candidateZipName": candidate_zip.name,
        "candidateZipSha256": promote.sha256_file(candidate_zip),
        "candidateUserscriptName": user_name,
        "candidateUserscriptSha256": user_hash,
        "releaseVersion": RELEASE_VERSION,
        "approvedRuntimeChanges": ["src/native-mse-player.js", "src/page-hook.js"],
        "productionSourceHashes": source_hashes,
        "frozenMediaPlaneHashes": {name: source_hashes[name] for name in FROZEN},
        "regionCompanion": {
            "version": json.loads(members["region-companion/manifest.json"]) ["version"],
            "versionName": json.loads(members["region-companion/manifest.json"]) ["version_name"],
            "manifestSha256": sha(members["region-companion/manifest.json"]),
            "sourceHashes": companion,
        },
        "testGateResults": {
            "status": "PASS", "requiredGroups": list(promote.REQUIRED_GROUPS),
            "executedGroups": executed, "passed": len(executed), "failed": 0,
            "browser": environment["browser"],
            "realVideo": environment["realVideo"],
        },
        "liveUserGateStatus": "NOT RUN",
        "releaseAuthorityState": "NOT_APPROVED",
        "sourceDiffSha256": sha(b"source-diff-fixture"),
        "toolingDiffSha256": sha(b"tooling-diff-fixture"),
    }


def make_bad_zip(path, names, symlink_name=None):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED) as archive:
            for name in names:
                info = zipfile.ZipInfo(name.replace("\\", "/"))
                if name == symlink_name:
                    info.create_system = 3
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                archive.writestr(info, b"x")
    # Patch both local and central raw filename fields after ZipInfo serialization.
    # Both slash spellings have identical encoded length; headers/offsets/CRC stay valid.
    data = path.read_bytes()
    for name in names:
        if "\\" in name:
            encoded = name.replace("\\", "/").encode("ascii")
            assert data.count(encoded) == 2
            data = data.replace(encoded, name.encode("ascii"))
    path.write_bytes(data)
    return path


def run_cli(args):
    return subprocess.run([sys.executable, str(ROOT / "scripts/promote-candidate.py"), *args], cwd=ROOT, capture_output=True, text=True, timeout=30)


def main():
    global PASSED, FAILED
    with tempfile.TemporaryDirectory(prefix="btr-release-gate-hermetic-") as temp_name:
        temp = Path(temp_name)
        workspace = temp / "workspace"
        copy_source(workspace)
        # Stale build directories and old output files must not influence either build.
        (workspace / "dist").mkdir(exist_ok=True)
        (workspace / "dist/stale.user.js").write_text("STALE", encoding="utf-8")
        (workspace / "user_scripts/old.user.js").write_text("STALE", encoding="utf-8")
        user_name = f"BTR-{BASE_VERSION}-final-integration-candidate.user.js"
        user_path = temp / user_name
        user_data = run_build(workspace, BASE_VERSION, user_path)
        archive = temp / "candidate.zip"
        package.write_candidate(workspace, user_path, archive)
        manifest = build_manifest(workspace, archive, user_name, sha(user_data))
        manifest_path = temp / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        output = temp / "dry-run"

        def verify(**kwargs):
            return promote.verify_candidate(
                kwargs.pop("candidate_zip", archive), kwargs.pop("expected_zip_hash", sha(archive.read_bytes())),
                kwargs.pop("expected_user_hash", sha(user_data)), kwargs.pop("manifest_path", manifest_path),
                kwargs.pop("workspace", workspace), kwargs.pop("output_dir", output), **kwargs,
            )

        report, release_script = verify()
        record("correct candidate ZIP and Userscript hashes", sha(archive.read_bytes()) == manifest["candidateZipSha256"] and sha(user_data) == manifest["candidateUserscriptSha256"])
        record("0.7.6 source reconstructs and cross-version promotion dry-run passes", report["candidateRebuildByteIdentical"] and report["normalizedRuntimeEquivalent"])
        record("release @version and output filename use 2026.10.8.0-fork", f"@version      {RELEASE_VERSION}" in release_script.read_text(encoding="utf-8") and release_script.name.endswith(f"{RELEASE_VERSION}.user.js"))
        record("candidate/release normalized runtime equivalence", report["normalizedRuntimeEquivalent"])
        record("two isolated clean builds are byte-identical", report["cleanBuildGate"] == "PASS")
        record("stale dist and old user_scripts Userscript cannot influence package", "user_scripts/old.user.js" not in zipfile.ZipFile(archive).namelist() and "dist/stale.user.js" not in zipfile.ZipFile(archive).namelist())
        record("actual browser/real-video status and reason are preserved", all(report[k]["status"] == manifest["testGateResults"][k]["status"] and report[k]["reason"] == manifest["testGateResults"][k]["reason"] for k in ("browser", "realVideo")))
        record("empty Downloads directory has no effect on hermetic tests", not (temp / "Downloads").exists())
        sums_file = output / report["sha256SumsFilename"]
        sums_lines = sums_file.read_text(encoding="ascii").splitlines()
        sums_actual = {line.split("  ", 1)[1]: line.split("  ", 1)[0] for line in sums_lines}
        record("SHA256SUMS records actual release Userscript and package hashes", sums_actual == {release_script.name: sha(release_script.read_bytes()), report["packageFilename"]: sha((output / report["packageFilename"]).read_bytes())})
        record("promotion report preserves actual PASS and NOT RUN gates", report["testGate"] == "PASS" and report["cleanBuildGate"] == "PASS" and all(report[k]["status"] == manifest["testGateResults"][k]["status"] for k in ("browser", "realVideo")))
        with zipfile.ZipFile(output / report["packageFilename"]) as promoted:
            record("dry-run package has one release Userscript and portable paths", len([n for n in promoted.namelist() if n.endswith(".user.js")]) == 1 and all(promote.ASCII_PATH.fullmatch(n) for n in promoted.namelist()))

        # ZIP and hash rejection cases, all built inside this isolated temporary workspace.
        expect_fail("wrong candidate ZIP hash fails", lambda: promote.read_archive(archive, "0" * 64), "mismatch")
        wrong_user_zip = temp / "wrong-user.zip"
        with zipfile.ZipFile(archive) as original:
            wrong_members = {name: original.read(name) for name in original.namelist()}
        wrong_members[user_name] += b"\n// changed candidate bytes\n"
        promote.write_deterministic_zip(wrong_user_zip, wrong_members)
        wrong_user_manifest = dict(manifest)
        wrong_user_manifest["candidateZipName"] = wrong_user_zip.name
        wrong_user_manifest["candidateZipSha256"] = sha(wrong_user_zip.read_bytes())
        wrong_user_manifest_path = temp / "wrong-user-manifest.json"
        wrong_user_manifest_path.write_text(json.dumps(wrong_user_manifest), encoding="utf-8")
        expect_fail("wrong candidate Userscript hash fails", lambda: verify(candidate_zip=wrong_user_zip, expected_zip_hash=sha(wrong_user_zip.read_bytes()), manifest_path=wrong_user_manifest_path), "Userscript SHA-256 mismatch")
        missing_zip = temp / "missing.zip"
        expect_fail("missing candidate ZIP fails closed", lambda: promote.read_archive(missing_zip, sha(b"")), "missing or empty")
        record("missing candidate ZIP official mode fails", run_cli(["--mode", "official"]).returncode != 0)
        base_cli = ["--mode", "official", "--candidate-zip", str(archive), "--candidate-zip-sha256", sha(archive.read_bytes()), "--candidate-userscript-sha256", sha(user_data), "--candidate-version", BASE_VERSION, "--release-version", RELEASE_VERSION, "--manifest", str(manifest_path), "--workspace", str(workspace), "--output-dir", str(temp / "cli")]
        record("missing candidate ZIP hash official mode fails", run_cli([item for item in base_cli if item != "--candidate-zip-sha256" and item != sha(archive.read_bytes())]).returncode != 0)
        no_user_hash = base_cli[:base_cli.index("--candidate-userscript-sha256")]
        no_user_hash.extend(base_cli[base_cli.index("--candidate-userscript-sha256") + 2:])
        record("missing Userscript hash official mode fails", run_cli(no_user_hash).returncode != 0)
        skip_official = base_cli + ["--approved", "--pm-approval-id", "PM-TEST", "--skip-tests"]
        record("official --skip-tests fails closed", run_cli(skip_official).returncode != 0)
        skip_clean_official = base_cli + ["--approved", "--pm-approval-id", "PM-TEST", "--skip-clean-builds"]
        record("official --skip-clean-builds fails closed", run_cli(skip_clean_official).returncode != 0)
        record("unknown --skip-provenance bypass fails closed", run_cli(base_cli + ["--skip-provenance"]).returncode != 0)

        bad = temp / "bad.zip"
        make_bad_zip(bad, ["candidate.user.js", "other.user.js"])
        expect_fail("duplicate Userscript fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "exactly one Userscript")
        make_bad_zip(bad, ["candidate.user.js", "candidate.user.js"])
        expect_fail("duplicate ZIP member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "duplicate member")
        make_bad_zip(bad, ["candidate.user.js", "Readme.txt", "README.TXT"])
        expect_fail("case-insensitive duplicate ZIP member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "case-insensitive duplicate")
        make_bad_zip(bad, ["candidate.user.js", "../evil.js"])
        expect_fail("ZIP traversal member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "traversal")
        make_bad_zip(bad, ["candidate.user.js", "src//evil.js"])
        expect_fail("ZIP repeated separator member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "traversal")
        make_bad_zip(bad, ["candidate.user.js", "collision", "collision/child.js"])
        expect_fail("ZIP file/directory path collision fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "path collision")
        make_bad_zip(bad, ["candidate.user.js", "/absolute.js"])
        expect_fail("ZIP absolute member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "non-portable")
        make_bad_zip(bad, ["candidate.user.js", "C:/drive.js"])
        expect_fail("ZIP drive-qualified member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "non-portable")
        make_bad_zip(bad, ["candidate.user.js", "bad\\name.js"])
        with zipfile.ZipFile(bad) as malicious:
            record("raw ZIP fixture preserves literal backslash on every platform", any("\\" in info.orig_filename for info in malicious.infolist()))
        expect_fail("ZIP backslash member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "non-portable")
        make_bad_zip(bad, ["candidate.user.js", "café.js"])
        expect_fail("ZIP non-ASCII member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "non-portable")
        make_bad_zip(bad, ["candidate.user.js", "link.js"], symlink_name="link.js")
        expect_fail("ZIP symlink member fails", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "symlink")
        bad.write_bytes(b"not a zip")
        expect_fail("corrupt ZIP fails integrity validation", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "invalid")

        # Provenance and approval failures.
        expect_fail("workspace candidate rebuild mismatch fails", lambda: verify(workspace=temp / "not-a-workspace"), "workspace src")
        meta_path = workspace / "user_scripts/adapter/meta.json"
        meta_original = meta_path.read_bytes()
        altered_meta = json.loads(meta_original)
        altered_meta["pageFiles"] = altered_meta["pageFiles"][1:]
        meta_path.write_text(json.dumps(altered_meta), encoding="utf-8")
        expect_fail("candidate source reconstruction mismatch fails", lambda: verify(), "not byte-identical")
        meta_path.write_bytes(meta_original)
        expect_fail("unauthorized production source mutation fails", lambda: mutate_and_verify(workspace, "src/page-hook.js", b"\n// unauthorized\n", verify), "workspace src")
        expect_fail("third src runtime modification fails", lambda: mutate_and_verify(workspace, "src/bridge.js", b"\n// extra\n", verify), "workspace src")
        expect_fail("frozen Media Plane mutation fails", lambda: mutate_and_verify(workspace, FROZEN[0], b"\n// frozen\n", verify), "workspace src")
        expect_fail("Region Companion unauthorized change fails", lambda: mutate_and_verify(workspace, "region-companion/src/service-worker.js", b"\n// changed\n", verify), "Region Companion")
        expect_fail("manifest / CLI approval disagreement fails", lambda: verify(cli_approved=True), "approval conflict")
        expect_fail("official release without explicit PM approval fails", lambda: verify(official=True), "explicit PM approval")
        expect_fail("official release with skipped tests fails", lambda: verify(official=True, cli_approved=True, pm_approval_id="PM-TEST", skip_tests=True), "rejects")

        skipped, _ = verify(skip_tests=True, skip_clean_builds=True)
        record("dry-run skipped tests are reported SKIPPED", skipped["testGate"] == "SKIPPED")
        record("dry-run skipped clean builds are reported SKIPPED", skipped["cleanBuildGate"] == "SKIPPED")

        # Manifest schema and fail-closed version checks.
        manifest_original = manifest_path.read_bytes()
        malformed = dict(manifest)
        malformed.pop("productionSourceHashes")
        manifest_path.write_text(json.dumps(malformed), encoding="utf-8")
        expect_fail("malformed manifest fails", lambda: promote.check_manifest_shape(json.loads(manifest_path.read_text())), "missing fields")
        manifest_path.write_bytes(manifest_original)
        bad_schema = dict(manifest)
        bad_schema["schemaVersion"] = 99
        expect_fail("unsupported manifest schema fails", lambda: promote.check_manifest_shape(bad_schema), "schemaVersion")
        bad_changes = dict(manifest)
        bad_changes["approvedRuntimeChanges"] = ["src/native-mse-player.js", "src/page-hook.js", "src/bridge.js"]
        expect_fail("manifest runtime change scope fails closed", lambda: promote.check_manifest_shape(bad_changes), "reviewed runtime scope")
        bad_gate = dict(manifest)
        bad_gate["testGateResults"] = {**manifest["testGateResults"], "executedGroups": [promote.REQUIRED_GROUPS[0]], "failed": 1}
        expect_fail("missing required test group and failed count fail gate", lambda: promote.validate_test_gate(bad_gate), "did not all pass")
        bad_pass_count = dict(manifest)
        bad_pass_count["testGateResults"] = {**manifest["testGateResults"], "passed": 0}
        expect_fail("test gate pass count cannot contradict executed groups", lambda: promote.validate_test_gate(bad_pass_count), "did not all pass")
        bad_status = dict(manifest)
        bad_status["testGateResults"] = {**manifest["testGateResults"], "browser": {"status": "NOT RUN"}}
        expect_fail("NOT RUN without reason fails schema", lambda: promote.validate_test_gate(bad_status), "requires an exact reason")

        # Protocol unit fault injections. These validate the actual execution parser;
        # they are not represented as independently executed runtime test evidence.
        from copy import deepcopy
        template = {
            "schemaVersion": 2, "executionId": "fresh-process-nonce", "candidateVersion": BASE_VERSION,
            "requiredGroups": list(promote.REQUIRED_GROUPS), "executedGroups": list(promote.REQUIRED_GROUPS),
            "passed": len(promote.REQUIRED_GROUPS), "failed": 0,
            "groupResults": [{"group": g, "status": "PASS", "exitCode": 0, "counts": {"skipped": 0}} for g in promote.REQUIRED_GROUPS],
            "browser": {"status": "NOT RUN", "reason": "Chromium unavailable"},
            "realVideo": {"status": "NOT RUN", "reason": "BTR_TEST_BVID/BTR_TEST_CID unavailable"},
        }
        def protocol(data, code=0):
            return promote.validate_executed_results(data, code, "fresh-process-nonce", BASE_VERSION)
        for label, mutate in [
            ("imaginary group with fabricated PASS", lambda x: x.update(requiredGroups=["imaginary"], executedGroups=["imaginary"], passed=1)),
            ("real required group omitted", lambda x: x["requiredGroups"].pop()),
            ("real group renamed to imaginary", lambda x: x["requiredGroups"].__setitem__(0, "imaginary")),
            ("deterministic group failed", lambda x: x["groupResults"][0].update(status="FAIL", exitCode=1)),
            ("duplicate actual group identities", lambda x: x["groupResults"].append(x["groupResults"][0])),
            ("stale summary reused older version", lambda x: x.update(candidateVersion="2026.10.7.4-fork")),
            ("stale execution nonce", lambda x: x.update(executionId="old-process-nonce")),
            ("browser FAIL cannot authorize", lambda x: x["browser"].update(status="FAIL")),
            ("real-video FAIL cannot authorize", lambda x: x["realVideo"].update(status="FAIL")),
            ("browser fabricated PASS lacks executed group", lambda x: x["browser"].update(status="PASS")),
            ("real-video fabricated PASS lacks executed group", lambda x: x["realVideo"].update(status="PASS")),
            ("actual SKIPPED never becomes PASS", lambda x: x["groupResults"][0].update(status="SKIPPED")),
            ("hidden skipped test count rejected", lambda x: x["groupResults"][0].update(counts={"skipped": 1})),
            ("missing actual execution records", lambda x: x.pop("groupResults")),
        ]:
            case = deepcopy(template); mutate(case)
            expect_fail("protocol unit: " + label, lambda case=case: protocol(case))
        expect_fail("protocol unit: process nonzero even with PASS output", lambda: protocol(template, 1), "nonzero")
        expect_fail("protocol unit: truncated result JSON is rejected", lambda: json.loads('{"schemaVersion":'))
        imaginary_manifest = deepcopy(manifest)
        imaginary_manifest["testGateResults"].update(requiredGroups=["imaginary"], executedGroups=["imaginary"], passed=1)
        imaginary_path = temp / "imaginary.json"; imaginary_path.write_text(json.dumps(imaginary_manifest))
        expect_fail("integration: fabricated manifest cannot enter official path", lambda: verify(manifest_path=imaginary_path, official=True, cli_approved=True, pm_approval_id="FAKE"), "invented")
        forged = deepcopy(manifest); forged.update(releaseAuthorityState="APPROVED", pmApprovalId="FAKE", liveUserGateStatus="APPROVED")
        forged_path = temp / "forged.json"; forged_path.write_text(json.dumps(forged))
        expect_fail("integration: self-declared approval is not authenticated authorization", lambda: verify(manifest_path=forged_path, official=True, cli_approved=True, pm_approval_id="FAKE"), "External human")
        expect_fail("integration: mismatched approval candidate hash", lambda: verify(manifest_path=forged_path, expected_zip_hash="0" * 64, official=True, cli_approved=True, pm_approval_id="FAKE"), "hashes disagree")
        expect_fail("integration: missing test evidence", lambda: promote.validate_executed_results(None, 0, "fresh-process-nonce", BASE_VERSION), "evidence")
        wrong_binding = deepcopy(forged)
        wrong_binding["approvalArtifact"] = {"candidateZipSha256": "0" * 64, "candidateVersion": "2026.10.7.3-fork"}
        wrong_binding_path = temp / "wrong-approval-binding.json"; wrong_binding_path.write_text(json.dumps(wrong_binding))
        expect_fail("integration: approval artifact/version mismatch cannot authorize", lambda: verify(manifest_path=wrong_binding_path, official=True, cli_approved=True, pm_approval_id="FAKE"), "External human")
        forged_claim_actual_fail = deepcopy(template); forged_claim_actual_fail["groupResults"][0]["exitCode"] = 2
        expect_fail("protocol unit: manifest PASS with actual group FAIL is rejected", lambda: protocol(forged_claim_actual_fail), "failed or skipped")
        truncated = temp / "truncated-execution.json"; truncated.write_text('{"schemaVersion":')
        expect_fail("execution parser: truncated process JSON rejected", lambda: promote.parse_executed_json(truncated), "truncated")
        for field in ("browser", "realVideo"):
            actual_fail = deepcopy(template); actual_fail[field]["status"] = "FAIL"
            pass_claim = deepcopy(manifest["testGateResults"]); pass_claim[field]["status"] = "PASS"
            expect_fail(f"execution comparison: {field} FAIL passed as PASS", lambda actual=actual_fail, claim=pass_claim: promote.compare_execution_claims(claim, actual), "disagrees")
        # Use actual artifact/workspace bytes to exercise the post-execution TOCTOU seal.
        before_hash = sha(archive.read_bytes()); original_archive = archive.read_bytes()
        archive.write_bytes(original_archive + b"changed-after-execution")
        expect_fail("artifact seal: candidate changed after test rejected", lambda: promote.verify_after_execution(archive, before_hash, workspace, manifest), "changed after")
        archive.write_bytes(original_archive)
        # Valid forward slash fixture is tested independently of the malicious one.
        forward = temp / "forward.zip"; make_bad_zip(forward, ["candidate.user.js", "bad/name.js"])
        forward_members, _ = promote.read_archive(forward, sha(forward.read_bytes()))
        record("valid forward-slash counterpart passes", "bad/name.js" in forward_members)
        # Execute ZipInfo's Windows normalization branch without requiring a Windows VM.
        make_bad_zip(bad, ["candidate.user.js", "bad\\name.js"])
        old_sep, old_altsep = os.sep, os.altsep
        try:
            os.sep, os.altsep = "\\", "/"
            with zipfile.ZipFile(bad) as reader:
                record("Windows reader branch normalizes but retains raw backslash", any(i.orig_filename != i.filename and "\\" in i.orig_filename for i in reader.infolist()))
            expect_fail("Windows reader branch still fails closed", lambda: promote.read_archive(bad, sha(bad.read_bytes())), "non-portable")
            good_members, _ = promote.read_archive(forward, sha(forward.read_bytes()))
            record("Windows reader branch forward-slash counterpart passes", "bad/name.js" in good_members)
        finally:
            os.sep, os.altsep = old_sep, old_altsep
        # Trusted runner substitution is rejected even with consistently rehashed input.
        with zipfile.ZipFile(archive) as z: trusted_members = {n: z.read(n) for n in z.namelist()}
        substituted = dict(trusted_members); substituted["dev/run-tests.js"] += b"\n// fabricated test runner\n"
        expect_fail("integration: rehashed candidate fake runner rejected", lambda: promote.execute_verified_tests(substituted, manifest), "trusted release workspace")

        # Independently create a different legal DEFLATE representation. This simulates
        # compressor variation, not a claimed native Windows/zlib-ng execution.
        original = archive.read_bytes()
        def repack(transform=None, reverse=False, comment=b"", level=1):
            output = io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(original)) as src, zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=level) as dst:
                infos = src.infolist()
                if reverse: infos = list(reversed(infos))
                for index, info in enumerate(infos):
                    info = copy.copy(info); data = src.read(info.filename)
                    if transform:
                        changed = transform(index, info, data)
                        if changed is None: continue
                        info, data = changed
                    dst.writestr(info, data, compress_type=info.compress_type, compresslevel=level)
                dst.comment = comment
            return output.getvalue()
        variant = repack()
        foreign = dict(promote.compression_environment(), zlibRuntime="external-compressor-fixture")
        record("compressor variation fixture changes DEFLATE bytes only", variant != original and promote.archive_payload_signature(variant) == promote.archive_payload_signature(original))
        comparison = promote.compare_candidate_archives(original, variant, foreign)
        record("explicit compressor variation accepted with exact payload and metadata", comparison["mode"] == "CROSS_PLATFORM_DEFLATE_ONLY" and not comparison["originalRawByteIdentical"])
        expect_fail("compressor variation without provenance rejected", lambda: promote.compare_candidate_archives(original, variant), "provenance")
        expect_fail("same compressor raw mismatch still rejected", lambda: promote.compare_candidate_archives(original, variant, promote.compression_environment()), "provenance")
        expect_fail("malformed compressor provenance rejected", lambda: promote.compare_candidate_archives(original, variant, {"zlibRuntime": "other"}), "provenance")
        record("same environment original raw identity retained", promote.compare_candidate_archives(original, original)["originalRawByteIdentical"])
        for label, edit in [
            ("content", lambda i, info, data: (info, data + b"tamper") if i == 0 else (info, data)),
            ("missing member", lambda i, info, data: None if i == 0 else (info, data)),
            ("renamed member", lambda i, info, data: (rename(info, "extra-renamed.txt"), data) if i == 0 else (info, data)),
            ("timestamp", lambda i, info, data: (set_info(info, "date_time", (2000, 1, 1, 0, 0, 0)), data) if i == 0 else (info, data)),
            ("permissions", lambda i, info, data: (set_info(info, "external_attr", (stat.S_IFREG | 0o600) << 16), data) if i == 0 else (info, data)),
            ("symlink", lambda i, info, data: (set_info(info, "external_attr", (stat.S_IFLNK | 0o777) << 16), data) if i == 0 else (info, data)),
            ("member comment", lambda i, info, data: (set_info(info, "comment", b"changed"), data) if i == 0 else (info, data)),
            ("extra metadata", lambda i, info, data: (set_info(info, "extra", b"\x34\x12\x00\x00"), data) if i == 0 else (info, data)),
            ("compression method", lambda i, info, data: (set_info(info, "compress_type", zipfile.ZIP_STORED), data) if i == 0 else (info, data)),
        ]:
            changed = repack(edit)
            expect_fail("cross-platform archive rejects " + label, lambda changed=changed: promote.compare_candidate_archives(original, changed, foreign))
        expect_fail("cross-platform archive rejects member order change", lambda: promote.compare_candidate_archives(original, repack(reverse=True), foreign))
        expect_fail("cross-platform archive rejects archive comment", lambda: promote.compare_candidate_archives(original, repack(comment=b"changed"), foreign))
        expect_fail("cross-platform archive rejects trailing data", lambda: promote.compare_candidate_archives(original, variant + b"trailing", foreign))
        crc_bad = bytearray(variant)
        with zipfile.ZipFile(io.BytesIO(variant)) as z:
            first = z.infolist()[0]; offset = first.header_offset
            import struct
            n, e = struct.unpack_from("<HH", crc_bad, offset + 26)
            crc_bad[offset + 30 + n + e] ^= 1
        expect_fail("cross-platform archive rejects corrupt compressed data/CRC", lambda: promote.compare_candidate_archives(original, bytes(crc_bad), foreign))
        extra_bytes = io.BytesIO(variant)
        with zipfile.ZipFile(extra_bytes, "a") as z: z.writestr("extra-member.txt", b"extra")
        expect_fail("cross-platform archive rejects extra member", lambda: promote.compare_candidate_archives(original, extra_bytes.getvalue(), foreign))
        expect_fail("cross-platform archive rejects ZIP preamble", lambda: promote.compare_candidate_archives(original, b"preamble" + variant, foreign))
        duplicate_bytes = io.BytesIO(variant)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(duplicate_bytes, "a") as z: z.writestr(user_name, user_data)
        expect_fail("cross-platform archive rejects duplicate entry", lambda: promote.compare_candidate_archives(original, duplicate_bytes.getvalue(), foreign))
        expect_fail("cross-platform archive rejects unsafe file type", lambda: promote.compare_candidate_archives(original, repack(lambda i, info, data: (set_info(info, "external_attr", (stat.S_IFIFO | 0o644) << 16), data) if i == 0 else (info, data)), foreign))
        # Complete clean reconstruction of the alternate compressor artifact.
        varied_path = temp / "compressor-variant.zip"; varied_path.write_bytes(variant)
        with zipfile.ZipFile(varied_path) as z: varied_members = {n: z.read(n) for n in z.namelist()}
        rebuilt = promote.clean_rebuilds(varied_members, BASE_VERSION, user_name, varied_path, foreign)
        record("cross-platform clean rebuild still requires two raw-identical local ZIPs", rebuilt["comparison"]["mode"] == "CROSS_PLATFORM_DEFLATE_ONLY" and rebuilt["userscript"] == user_data)
        for reason in ("Chromium unavailable", "Playwright unavailable", "Environment-specific reason"):
            actual = deepcopy(template); actual["browser"]["reason"] = reason
            claim = deepcopy(actual)
            promote.compare_execution_claims(claim, actual)
            record("NOT RUN exact reason preserved: " + reason, protocol(actual)["browser"]["reason"] == reason)
            mismatch = deepcopy(claim); mismatch["browser"]["reason"] = reason + " changed"
            expect_fail("NOT RUN reason mismatch rejects: " + reason, lambda: promote.compare_execution_claims(mismatch, actual), "disagrees")
        actual_pass = deepcopy(template)
        actual_pass["browser"] = {"status": "PASS", "reason": ""}
        actual_pass["executedGroups"].extend(promote.BROWSER_GROUPS)
        actual_pass["passed"] += len(promote.BROWSER_GROUPS)
        record("browser actual PASS remains PASS", protocol(actual_pass)["browser"]["status"] == "PASS")
        fail_claim = deepcopy(actual_pass); fail_claim["browser"]["status"] = "NOT RUN"; fail_claim["browser"]["reason"] = "invented"
        expect_fail("browser actual PASS cannot be relabeled NOT RUN", lambda: promote.compare_execution_claims(fail_claim, actual_pass), "disagrees")

        # Exercise the real detector and Python launcher with injected dependencies,
        # not a fake BTR_CHROME_PATH in the environment used for executed release tests.
        node_probe = r"""
const vm=require('node:vm'), fs=require('node:fs'), assert=require('node:assert/strict');
const detector=fs.readFileSync('dev/test-environment.js','utf8');
const rows=[];
for (const [platform, chrome, playwright, expected] of [
 ['win32',true,false,'Playwright unavailable'], ['linux',false,true,'Chromium unavailable'],
 ['darwin',true,true,''], ['win32',false,false,'Chromium unavailable']]) {
 const ctx={module:{exports:{}},require:Object.assign(name=>name==='node:fs'?{existsSync:()=>chrome}: {spawnSync:()=>({status:playwright?0:1})},{main:null}),
 process:{platform,env:{},execPath:'node'},console};
 vm.runInNewContext(detector,ctx); const actual=ctx.module.exports.detectEnvironment();
 assert.equal(actual.browser.reason,expected); rows.push([platform,actual.browser]);
}
let launcher=fs.readFileSync('scripts/python-launcher.mjs','utf8').replace(/^import .*;$/gm,'').replace('export function','function');
for (const platform of ['win32','linux']) {
 const calls=[], proc={platform,env:{},exitCode:null};
 const ctx={process:proc,fileURLToPath:x=>x,spawnSync:(cmd,args,opts)=>{
 calls.push({cmd,args,opts});
 if(args.includes('-c') && calls.length===1)return {error:{code:'ETIMEDOUT'},status:null};
 if(args.includes('-c'))return {status:0,stdout:'BTR_PYTHON3'};
 return {status:0};
 }};
 vm.runInNewContext(launcher+';runPython("test.py",["--probe"]);',ctx);
 assert.equal(proc.exitCode,0); assert.equal(calls[0].opts.timeout,5000);
 assert.equal(calls[0].cmd,platform==='win32'?'py':'python3');
 assert.equal(calls[2].cmd,'python');
 assert.equal(calls[2].args.at(-1),'--probe');
 rows.push([platform,'launcher timeout/fallback/arguments verified']);
}
console.log(JSON.stringify(rows));
"""
        probe = subprocess.run(["node", "-e", node_probe], cwd=ROOT, text=True, capture_output=True, timeout=10)
        record("detector portability: Chrome present and Playwright missing keeps real reason", probe.returncode == 0, probe.stderr)
        record("launcher portability: Windows py and Unix python3 timeout then fallback", probe.returncode == 0, probe.stderr)
        record("default build version is the 0.7.6 candidate", 'FORK_VERSION = "2026.10.7.6-fork"' in (ROOT / "scripts/build.mjs").read_text())
        deprecated = subprocess.run([sys.executable, str(ROOT / "scripts/package-release.py")], capture_output=True, text=True, timeout=10)
        record("legacy release entrypoint explicitly deprecated and cannot package", deprecated.returncode == 2 and "DEPRECATED" in deprecated.stderr)

    print(f"RELEASE GATE MATRIX: passed={PASSED} failed={FAILED}")
    if "--json-output" in sys.argv:
        index = sys.argv.index("--json-output")
        if index + 1 >= len(sys.argv):
            raise ValueError("--json-output requires a path")
        Path(sys.argv[index + 1]).write_text(json.dumps({"schemaVersion": 1,
            "candidateVersion": BASE_VERSION, "passed": PASSED, "failed": FAILED,
            "skipped": 0, "cases": TEST_RESULTS}, indent=2) + "\n", encoding="utf-8")
    return 1 if FAILED else 0


def set_info(info, field, value):
    setattr(info, field, value)
    return info


def rename(info, name):
    info.filename = name
    info.orig_filename = name
    return info


def mutate_and_verify(workspace, relative, suffix, verify):
    path = workspace / relative
    original = path.read_bytes()
    try:
        path.write_bytes(original + suffix)
        verify()
    finally:
        path.write_bytes(original)


if __name__ == "__main__":
    raise SystemExit(main())
