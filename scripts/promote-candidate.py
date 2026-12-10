"""Fail-closed, version-only promotion proof for a sealed BTR Candidate."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tempfile
import shutil
import secrets
import struct
import zlib
import platform
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HEX = re.compile(r"^[0-9a-f]{64}$")
VERSION = re.compile(r"^\d+\.\d+\.\d+\.\d+(?:-fork)?$")
ASCII_PATH = re.compile(r"^[A-Za-z0-9._/-]+$")
FROZEN = (
    "src/cdn-resolver.js", "src/fallback-policy.js", "src/idm-downloader.js",
    "src/live-core.js", "src/live-hook.js", "src/native-range-transport.js",
    "src/range-core.js", "src/region-resolver.js", "src/sidx.js", "src/takeover-breaker.js",
)
ZIP_TIME = (1980, 1, 1, 0, 0, 0)
# Trusted release policy belongs to the gate installation, never to a candidate claim.
REQUIRED_GROUPS = (
    "shared-core-test", "vod-selection-test", "auto-concurrency-test", "live-core-test",
    "optimization-test", "stability-test", "compat-parity-test", "fallback-policy-test",
    "takeover-breaker-test", "region-bridge-test", "region-session-test", "region-companion-test",
    "region-bootstrap-test", "visible-handoff-repair-test", "native-handoff-test",
)
BROWSER_GROUPS = ("notification-smoke-test", "notification-error-test", "userscript-test", "regression-smoke-test")
REAL_VIDEO_GROUPS = ("native-mse-end-test",)
# Candidate dry-runs explicitly permit reasoned NOT RUN. Official authorization is
# external: this installation has no authenticated approval provider and fails closed.
TRUSTED_ROOT = Path(__file__).resolve().parent.parent



class GateError(RuntimeError):
    pass


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    return sha256_bytes(Path(path).read_bytes())


def validate_member_names(infos):
    names = [item.filename for item in infos]
    if len(names) != len(set(names)):
        raise GateError("ZIP has duplicate member names")
    if len(names) != len({name.casefold() for name in names}):
        raise GateError("ZIP has case-insensitive duplicate member names")
    for info in infos:
        name = info.filename
        normalized = name[:-1] if info.is_dir() and name.endswith("/") else name
        path = PurePosixPath(normalized)
        mode = info.external_attr >> 16
        if not ASCII_PATH.fullmatch(name) or not name or name.startswith("/") or "\\" in name:
            raise GateError(f"ZIP has a non-portable or non-ASCII path: {name!r}")
        components = normalized.split("/")
        if ":" in name or re.match(r"^[A-Za-z]:", name) or any(part in ("", "..", ".") for part in components):
            raise GateError(f"ZIP has an absolute or traversal path: {name!r}")
        file_type = stat.S_IFMT(mode)
        if path.is_absolute() or stat.S_ISLNK(mode) or file_type not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise GateError(f"ZIP has an absolute path or symlink: {name!r}")
    files = {item.filename.rstrip("/") for item in infos if not item.is_dir()}
    for name in names:
        normalized = name.rstrip("/")
        parts = normalized.split("/")
        for index in range(1, len(parts)):
            if "/".join(parts[:index]) in files:
                raise GateError(f"ZIP has a file/directory path collision: {name!r}")
        if not next((item.is_dir() for item in infos if item.filename == name), False):
            if any(other.startswith(normalized + "/") for other in names):
                raise GateError(f"ZIP has a file/directory path collision: {name!r}")
    userscripts = [name for name in names if name.endswith(".user.js")]
    if len(userscripts) != 1:
        raise GateError(f"ZIP must contain exactly one Userscript; found {len(userscripts)}")
    return userscripts[0]


def read_archive(path, expected_hash):
    path = Path(path)
    if not path.is_file() or path.stat().st_size == 0:
        raise GateError("Candidate ZIP is missing or empty")
    actual = sha256_file(path)
    if actual != expected_hash:
        raise GateError(f"Candidate ZIP SHA-256 mismatch: {actual}")
    try:
        with ZipFile(path) as archive:
            infos = archive.infolist()
            # ZipInfo preserves the raw central-directory spelling in orig_filename,
            # while Windows normalizes filename. Reject before that normalization can
            # hide a backslash/null-byte from the unchanged portable-path validator.
            for info in infos:
                raw_name = info.orig_filename
                if "\\" in raw_name or raw_name != info.filename:
                    raise GateError(f"ZIP raw filename is non-portable or normalized: {raw_name!r}")
            user_name = validate_member_names(infos)
            bad = archive.testzip()
            if bad:
                raise GateError(f"Candidate ZIP CRC failure: {bad}")
            members = {item.filename: archive.read(item) for item in infos if not item.is_dir()}
    except GateError:
        raise
    except Exception as error:
        raise GateError(f"Candidate ZIP is invalid: {error}") from error
    if user_name not in members:
        raise GateError("Candidate Userscript member is missing")
    return members, user_name


def file_hashes(members, prefix):
    return {name: sha256_bytes(data) for name, data in sorted(members.items()) if name.startswith(prefix) and not name.endswith("/")}


def check_manifest_shape(manifest):
    required = {
        "schemaVersion", "candidateVersion", "candidateZipName", "candidateZipSha256",
        "candidateUserscriptName", "candidateUserscriptSha256", "releaseVersion",
        "approvedRuntimeChanges", "productionSourceHashes", "frozenMediaPlaneHashes",
        "regionCompanion", "testGateResults", "liveUserGateStatus", "releaseAuthorityState",
        "sourceDiffSha256", "toolingDiffSha256",
    }
    missing = required - set(manifest)
    if missing:
        raise GateError(f"Release manifest missing fields: {sorted(missing)}")
    if manifest.get("schemaVersion") != 1:
        raise GateError("Unsupported release manifest schemaVersion")
    for field in ("candidateZipName", "candidateUserscriptName"):
        value = manifest.get(field)
        if not isinstance(value, str) or not ASCII_PATH.fullmatch(value) or "/" in value or "\\" in value:
            raise GateError(f"Manifest {field} must be an ASCII basename")
    for field in ("candidateVersion", "releaseVersion"):
        if not VERSION.fullmatch(str(manifest[field])):
            raise GateError(f"Manifest {field} is not a valid version")
    for field in ("candidateZipSha256", "candidateUserscriptSha256", "sourceDiffSha256", "toolingDiffSha256"):
        if not HEX.fullmatch(str(manifest[field])):
            raise GateError(f"Manifest {field} is not a SHA-256")
    production = manifest["productionSourceHashes"]
    if not isinstance(production, dict) or not production or any(
        not isinstance(name, str) or not ASCII_PATH.fullmatch(name) or not name.startswith("src/")
        or any(part in ("", ".", "..") for part in name.split("/"))
        or not HEX.fullmatch(str(value)) for name, value in production.items()
    ):
        raise GateError("Manifest productionSourceHashes is empty or malformed")
    frozen = manifest["frozenMediaPlaneHashes"]
    if not isinstance(frozen, dict) or set(FROZEN) - set(frozen):
        raise GateError("Manifest frozen Media Plane hash seal is incomplete")
    for name in FROZEN:
        if production.get(name) != frozen.get(name):
            raise GateError(f"Frozen hash is inconsistent with production seal: {name}")
    if manifest["approvedRuntimeChanges"] != ["src/native-mse-player.js", "src/page-hook.js"]:
        raise GateError("Manifest approvedRuntimeChanges does not match the reviewed runtime scope")
    companion = manifest["regionCompanion"]
    if not isinstance(companion, dict) or not isinstance(companion.get("version"), str) \
        or not isinstance(companion.get("versionName"), str) \
        or not HEX.fullmatch(str(companion.get("manifestSha256", ""))):
        raise GateError("Manifest Region Companion manifest hash is missing or malformed")
    return True


def validate_test_gate(manifest):
    gate = manifest.get("testGateResults")
    if not isinstance(gate, dict):
        raise GateError("Manifest testGateResults is malformed")
    required, executed = gate.get("requiredGroups"), gate.get("executedGroups")
    if not isinstance(required, list) or not isinstance(executed, list) or any(not isinstance(x, str) for x in required + executed):
        raise GateError("Required deterministic test groups did not all pass")
    if len(set(required)) != len(required) or len(set(executed)) != len(executed):
        raise GateError("Duplicate test group identities")
    if set(required) != set(REQUIRED_GROUPS):
        raise GateError("Required deterministic test groups did not all pass: missing or invented group")
    allowed = set(REQUIRED_GROUPS + BROWSER_GROUPS + REAL_VIDEO_GROUPS)
    if set(required) - set(executed) or set(executed) - allowed or gate.get("failed") != 0 or gate.get("passed") != len(executed) or gate.get("status") != "PASS":
        raise GateError("Required deterministic test groups did not all pass")
    for name, registry in (("browser", BROWSER_GROUPS), ("realVideo", REAL_VIDEO_GROUPS)):
        result = gate.get(name)
        if not isinstance(result, dict) or result.get("status") not in ("PASS", "FAIL", "NOT RUN", "SKIPPED"):
            raise GateError(f"Manifest {name} test status is missing or invalid")
        if result.get("status") in ("NOT RUN", "SKIPPED") and not result.get("reason"):
            raise GateError(f"Manifest {name} NOT RUN/SKIPPED status requires an exact reason")
        if result.get("status") in ("FAIL", "SKIPPED"):
            raise GateError(f"{name} {result['status']} cannot authorize promotion")
        if result["status"] == "PASS" and not set(registry).issubset(executed):
            raise GateError(f"{name} PASS lacks executed groups")
    return True


def validate_executed_results(result, returncode, execution_id, version):
    if returncode != 0:
        raise GateError("Actual test process exited nonzero")
    if not isinstance(result, dict) or result.get("schemaVersion") != 2 or result.get("executionId") != execution_id or result.get("candidateVersion") != version:
        raise GateError("Missing, stale or invalid actual test execution evidence")
    # Apply registry/count/status policy to process-produced data, not just manifest claims.
    gate = dict(result, status="PASS")
    validate_test_gate({"testGateResults": gate})
    rows = result.get("groupResults")
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise GateError("Actual deterministic process group records missing")
    names = [row.get("group") for row in rows]
    if len(names) != len(set(names)) or set(names) != set(REQUIRED_GROUPS):
        raise GateError("Actual deterministic group records duplicated or missing")
    for row in rows:
        if row.get("status") != "PASS" or row.get("exitCode") != 0 or row.get("counts", {}).get("skipped", 0) or row.get("counts", {}).get("fail", 0) or row.get("counts", {}).get("cancelled", 0):
            raise GateError("Actual deterministic group failed or skipped")
    return result


def parse_executed_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception as error:
        raise GateError("Missing or truncated actual test result JSON") from error


def compare_execution_claims(claims, data):
    for field in ("requiredGroups", "executedGroups", "passed", "failed"):
        if claims.get(field) != data.get(field):
            raise GateError(f"Manifest claims disagree with actual execution: {field}")
    for field in ("browser", "realVideo"):
        for key in ("status", "reason"):
            if claims[field].get(key, "") != data[field].get(key, ""):
                raise GateError(f"Manifest {field} claim disagrees with actual execution")


def verify_after_execution(candidate_zip, expected_zip_hash, workspace, manifest):
    if sha256_file(candidate_zip) != expected_zip_hash or source_hashes(workspace) != manifest["productionSourceHashes"]:
        raise GateError("Candidate or workspace changed after test execution")


def execute_verified_tests(members, manifest):
    # Tests/tooling in the candidate must agree with this independently selected gate
    # workspace. Rehashed candidate claims cannot silently substitute a fake runner.
    for prefix in ("dev/", "scripts/", "user_scripts/adapter/"):
        trusted = filesystem_members(TRUSTED_ROOT, prefix.rstrip("/"))
        trusted = {k: v for k, v in trusted.items() if "__pycache__" not in k.split("/")}
        candidate = {k: v for k, v in members.items() if k.startswith(prefix)}
        if candidate != trusted:
            raise GateError(f"Candidate test/tooling differs from trusted release workspace: {prefix}")
    execution_id = secrets.token_hex(24)
    with tempfile.TemporaryDirectory(prefix="btr-verified-test-execution-") as temp:
        root = Path(temp)
        for name, data in members.items():
            path = root / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(data)
        output = root / "executed-results.json"
        env = dict(os.environ, BTR_NATIVE_HANDOFF_STRESS="1")
        result = subprocess.run(["node", "dev/run-tests.js", "--json-output", str(output), "--execution-id", execution_id,
            "--candidate-version", manifest["candidateVersion"]], cwd=root, env=env, capture_output=True, timeout=600, check=False)
        data = parse_executed_json(output)
        validate_executed_results(data, result.returncode, execution_id, manifest["candidateVersion"])
        compare_execution_claims(manifest["testGateResults"], data)
        data["stdoutSha256"] = sha256_bytes(result.stdout)
        data["stderrSha256"] = sha256_bytes(result.stderr)
        return data


def source_hashes(root):
    root = Path(root)
    return {path.relative_to(root).as_posix(): sha256_file(path) for path in sorted((root / "src").rglob("*")) if path.is_file()}


def build_userscript(root, version):
    code = "import { buildUserscript } from './scripts/build.mjs'; process.stdout.write(buildUserscript(process.argv[1]));"
    result = subprocess.run(["node", "--input-type=module", "-e", code, version], cwd=root, capture_output=True, check=False)
    if result.returncode:
        raise GateError("Candidate source rebuild failed: " + result.stderr.decode("utf-8", "replace")[-1000:])
    return result.stdout


def normalized_version_build(candidate, release, candidate_version, release_version, expected_count):
    old = candidate_version.encode("ascii")
    new = release_version.encode("ascii")
    if candidate.count(old) != expected_count or release.count(new) != expected_count:
        raise GateError("Version-only equivalence found unexpected version-bearing field count")
    return candidate.replace(old, b"__BTR_VERSION_ONLY_FIELD__") == release.replace(new, b"__BTR_VERSION_ONLY_FIELD__")


def documented_version_count(root):
    meta = json.loads((Path(root) / "user_scripts/adapter/meta.json").read_text(encoding="utf-8"))
    placeholders = 0
    for name in meta["pageFiles"]:
        placeholders += (Path(root) / name).read_text(encoding="utf-8-sig").count("__BTR_VERSION__")
    return placeholders + sum("{version}" in value for _, value in meta["header"])


def verify_source_seal(members, manifest, label):
    actual = file_hashes(members, "src/")
    if actual != manifest["productionSourceHashes"]:
        missing = sorted(set(manifest["productionSourceHashes"]) - set(actual))
        extra = sorted(set(actual) - set(manifest["productionSourceHashes"]))
        changed = sorted(name for name in set(actual) & set(manifest["productionSourceHashes"]) if actual[name] != manifest["productionSourceHashes"][name])
        raise GateError(f"{label} production source seal mismatch; missing={missing} extra={extra} changed={changed}")
    for name, expected in manifest["frozenMediaPlaneHashes"].items():
        if actual.get(name) != expected:
            raise GateError(f"{label} frozen Media Plane mismatch: {name}")
    return actual


def verify_companion_seal(members, manifest, label):
    expected = manifest["regionCompanion"].get("sourceHashes", {})
    actual = file_hashes(members, "region-companion/src/")
    actual = {name.removeprefix("region-companion/"): value for name, value in actual.items()}
    if not expected or actual != expected:
        raise GateError(f"{label} Region Companion source hash mismatch")
    version_file = members.get("region-companion/manifest.json")
    if not version_file:
        raise GateError(f"{label} Region Companion manifest missing")
    if sha256_bytes(version_file) != manifest["regionCompanion"].get("manifestSha256"):
        raise GateError(f"{label} Region Companion manifest hash mismatch")
    try:
        companion = json.loads(version_file)
    except Exception as error:
        raise GateError(f"{label} Region Companion manifest invalid: {error}") from error
    if companion.get("version") != manifest["regionCompanion"].get("version"):
        raise GateError(f"{label} Region Companion version changed")


def filesystem_members(root, prefix):
    root = Path(root)
    output = {}
    base = root / prefix
    if base.is_dir():
        for path in sorted(base.rglob("*")):
            if path.is_file() and not path.is_symlink():
                output[path.relative_to(root).as_posix()] = path.read_bytes()
    return output


def write_deterministic_zip(path, members):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(members.items()):
            info = ZipInfo(name, ZIP_TIME)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)


def compression_environment():
    return {"python": platform.python_version(), "implementation": platform.python_implementation(),
            "zlibCompile": zlib.ZLIB_VERSION, "zlibRuntime": zlib.ZLIB_RUNTIME_VERSION}


def archive_payload_signature(data):
    """Exact standard ZIP structure, normalizing ONLY DEFLATE sizes/offsets/streams.

    Candidate packaging uses no data descriptors/ZIP64. Reject those unsupported layouts,
    gaps, preambles, trailing bytes and unused compressed data instead of ignoring them.
    Local and central names/extra fields, comments and all other header bytes are sealed.
    """
    try:
        with ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            for info in infos:
                if info.orig_filename != info.filename or "\\" in info.orig_filename:
                    raise GateError("ZIP raw filename is non-portable or normalized")
            validate_member_names(infos)
            if archive.testzip(): raise GateError("ZIP CRC failure")
            signature = []
            cursor = 0
            for info in infos:
                if info.header_offset != cursor: raise GateError("ZIP layout has gaps or reordered local members")
                local = data[cursor:cursor + 30]
                if len(local) != 30 or local[:4] != b"PK\x03\x04": raise GateError("Invalid ZIP local header")
                flags, method = struct.unpack_from("<HH", local, 6)
                if flags & 8 or method != ZIP_DEFLATED: raise GateError("Unsupported candidate compression layout")
                name_size, extra_size = struct.unpack_from("<HH", local, 26)
                header_end = cursor + 30 + name_size + extra_size
                header = data[cursor:header_end]
                if struct.unpack_from("<III", local, 14) != (info.CRC, info.compress_size, info.file_size):
                    raise GateError("ZIP local and central sizes/CRC disagree")
                compressed = data[header_end:header_end + info.compress_size]
                decoder = zlib.decompressobj(-15)
                decoded = decoder.decompress(compressed) + decoder.flush()
                if not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
                    raise GateError("ZIP compressed stream has unused or truncated data")
                if decoded != archive.read(info): raise GateError("ZIP decompression disagreement")
                signature.append((header[:18] + b"\0" * 4 + header[22:], decoded))
                cursor = header_end + info.compress_size
            if cursor != archive.start_dir: raise GateError("ZIP central directory layout mismatch")
            for info in infos:
                central = data[cursor:cursor + 46]
                if len(central) != 46 or central[:4] != b"PK\x01\x02": raise GateError("Invalid ZIP central header")
                lengths = struct.unpack_from("<HHH", central, 28)
                end = cursor + 46 + sum(lengths)
                central = data[cursor:end]
                signature.append(central[:20] + b"\0" * 4 + central[24:42] + b"\0" * 4 + central[46:])
                cursor = end
            end_record = data[cursor:]
            if len(end_record) < 22 or end_record[:4] != b"PK\x05\x06": raise GateError("ZIP end record mismatch")
            disk, central_disk, count_disk, count, size, offset, comment_len = struct.unpack_from("<4H2IH", end_record, 4)
            if disk or central_disk or count_disk != len(infos) or count != len(infos) or offset != archive.start_dir or size != cursor - offset or len(end_record) != 22 + comment_len:
                raise GateError("ZIP end record metadata or trailing bytes mismatch")
            signature.append(end_record[:16] + b"\0" * 4 + end_record[20:])
            return signature
    except GateError:
        raise
    except Exception as error:
        raise GateError(f"Invalid ZIP payload comparison: {error}") from error


def compare_candidate_archives(original, rebuilt, producer=None):
    original_signature = archive_payload_signature(original)
    rebuilt_signature = archive_payload_signature(rebuilt)
    if original_signature != rebuilt_signature:
        raise GateError("Candidate ZIP payload or metadata differs from clean reconstruction")
    if original == rebuilt:
        return {"mode": "RAW_BYTE_IDENTITY", "originalRawByteIdentical": True,
                "payloadAndMetadataIdentical": True, "verificationCompressor": compression_environment()}
    local = compression_environment()
    if not isinstance(producer, dict) or set(producer) != set(local) or any(not isinstance(v, str) or not v for v in producer.values()) or producer == local:
        raise GateError("Different DEFLATE streams require explicit different compressor provenance")
    return {"mode": "CROSS_PLATFORM_DEFLATE_ONLY", "originalRawByteIdentical": False,
            "payloadAndMetadataIdentical": True, "producerCompressorClaim": producer,
            "verificationCompressor": local, "provenanceTrust": "Artifact-bound producer claim; not human authorization"}


def clean_rebuilds(members, version, user_name, candidate_zip, producer=None):
    with tempfile.TemporaryDirectory(prefix="btr-candidate-clean-build-") as temp:
        roots = [Path(temp) / "build-1", Path(temp) / "build-2"]
        userscripts = []
        archives = []
        for index, root in enumerate(roots, start=1):
            root.mkdir()
            for name, data in members.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            built = build_userscript(root, version)
            user_path = Path(temp) / f"userscript-{index}" / user_name
            user_path.parent.mkdir(parents=True, exist_ok=True)
            user_path.write_bytes(built)
            userscripts.append(built)
            archive_path = Path(temp) / f"candidate-rebuild-{index}.zip"
            packaged = subprocess.run([
                sys.executable, str(root / "scripts/package-candidate.py"), "--root", str(root),
                "--userscript", str(user_path), "--output", str(archive_path),
            ], cwd=root, capture_output=True, check=False)
            if packaged.returncode:
                raise GateError("Clean candidate package rebuild failed: " + packaged.stderr.decode("utf-8", "replace")[-1000:])
            archives.append(archive_path.read_bytes())
        if userscripts[0] != userscripts[1]:
            raise GateError("Two isolated candidate builds are not byte-identical")
        if archives[0] != archives[1]:
            with ZipFile(io.BytesIO(archives[0])) as first_zip, ZipFile(io.BytesIO(archives[1])) as second_zip:
                first_names, second_names = first_zip.namelist(), second_zip.namelist()
                changed = [name for name in set(first_names) & set(second_names) if first_zip.read(name) != second_zip.read(name)]
            raise GateError(f"Two isolated candidate ZIP builds are not byte-identical; only-first={sorted(set(first_names) - set(second_names))}; only-second={sorted(set(second_names) - set(first_names))}; changed={sorted(changed)}")
        comparison = compare_candidate_archives(Path(candidate_zip).read_bytes(), archives[0], producer)
        return {"userscript": userscripts[0], "archive": archives[0], "comparison": comparison}


def verify_candidate(candidate_zip, expected_zip_hash, expected_user_hash, manifest_path, workspace, output_dir, official=False, cli_approved=False, pm_approval_id="", skip_tests=False, skip_clean_builds=False):
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    check_manifest_shape(manifest)
    if manifest["candidateZipSha256"] != expected_zip_hash or manifest["candidateUserscriptSha256"] != expected_user_hash:
        raise GateError("CLI and manifest candidate hashes disagree")
    if Path(candidate_zip).name != manifest["candidateZipName"]:
        raise GateError("Candidate ZIP filename does not match the reviewed manifest")
    members, user_name = read_archive(candidate_zip, expected_zip_hash)
    if user_name != manifest["candidateUserscriptName"]:
        raise GateError("Candidate Userscript filename does not match the reviewed manifest")
    if sha256_bytes(members[user_name]) != expected_user_hash:
        raise GateError("Candidate Userscript SHA-256 mismatch")
    verify_source_seal(members, manifest, "Approved candidate ZIP")
    verify_companion_seal(members, manifest, "Approved candidate ZIP")
    if not skip_tests:
        validate_test_gate(manifest)
    elif not isinstance(manifest.get("testGateResults"), dict):
        raise GateError("Manifest testGateResults is missing even though dry-run tests were skipped")
    if official:
        if skip_tests or skip_clean_builds:
            raise GateError("Official mode rejects all test and clean-build bypass flags")
        if not cli_approved or not pm_approval_id:
            raise GateError("Official mode requires explicit PM approval and approval ID")
        if manifest.get("releaseAuthorityState") != "APPROVED" or manifest.get("pmApprovalId") != pm_approval_id:
            raise GateError("CLI and manifest PM approval disagree or approval is absent")
        if manifest.get("liveUserGateStatus") != "APPROVED":
            raise GateError("Official mode requires the live-user gate to be approved")
        raise GateError("External human release authorization required: CLI flags and self-declared manifest approval are not authenticated; no trusted approval provider configured")
    elif cli_approved != (manifest.get("releaseAuthorityState") == "APPROVED"):
        raise GateError("CLI and manifest approval conflict")

    workspace = Path(workspace).resolve()
    workspace_hashes = source_hashes(workspace)
    if workspace_hashes != manifest["productionSourceHashes"]:
        raise GateError("Current workspace src/* differs from the sealed candidate")
    verify_companion_seal(filesystem_members(workspace, "region-companion"), manifest, "Workspace")
    candidate_built = build_userscript(workspace, manifest["candidateVersion"])
    if candidate_built != members[user_name] or sha256_bytes(candidate_built) != expected_user_hash:
        raise GateError("Workspace candidate-version rebuild is not byte-identical to approved Userscript")
    release_version = manifest["releaseVersion"]
    release_built = build_userscript(workspace, release_version)
    if not normalized_version_build(candidate_built, release_built, manifest["candidateVersion"], release_version, documented_version_count(workspace)):
        raise GateError("Candidate and release Userscript differ outside documented version fields")

    executed_evidence = None if skip_tests else execute_verified_tests(members, manifest)
    verify_after_execution(candidate_zip, expected_zip_hash, workspace, manifest)

    if skip_clean_builds:
        clean_builds_status = "SKIPPED"
    else:
        clean_result = clean_rebuilds(members, manifest["candidateVersion"], user_name, candidate_zip, manifest.get("compressionProvenance"))
        if clean_result["userscript"] != members[user_name]:
            raise GateError("Clean archive reconstruction differs from the approved candidate Userscript")
        clean_builds_status = "PASS"

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    release_name = f"bilibili-thread-ripper-stability-region-{release_version}.user.js"
    release_path = output_dir / release_name
    release_path.write_bytes(release_built)
    status = "OFFICIAL_APPROVED" if official else "DRY_RUN_NOT_RELEASE"
    package_members = {name: data for name, data in members.items() if name != user_name}
    package_members[release_name] = release_built
    package_name = f"BTR-{release_version}-stable.zip" if official else f"BTR-{release_version}-DRY-RUN-NOT-RELEASE.zip"
    package_path = output_dir / package_name
    write_deterministic_zip(package_path, package_members)
    sums_path = output_dir / "SHA256SUMS.txt"
    sums_path.write_text(
        f"{sha256_file(release_path)}  {release_path.name}\n{sha256_file(package_path)}  {package_path.name}\n",
        encoding="ascii",
    )
    gate_status = "SKIPPED" if skip_tests else "PASS"
    clean_build_status = clean_builds_status
    report = {
        "status": status,
        "candidateVersion": manifest["candidateVersion"],
        "releaseVersion": release_version,
        "candidateZipSha256": expected_zip_hash,
        "candidateUserscriptSha256": expected_user_hash,
        "workspaceMatchesSealedCandidate": True,
        "candidateRebuildByteIdentical": True,
        "releaseFilename": release_name,
        "normalizedRuntimeEquivalent": True,
        "releaseUserscriptSha256": sha256_bytes(release_built),
        "packageFilename": package_name,
        "packageSha256": sha256_file(package_path),
        "sha256SumsFilename": sums_path.name,
        "approval": "APPROVED" if official else "NOT APPROVED",
        "liveUserGateStatus": manifest["liveUserGateStatus"],
        "testGate": gate_status,
        "cleanBuildGate": clean_build_status,
        "candidateZipReproducible": clean_build_status == "PASS",
        "candidateArchiveComparison": None if skip_clean_builds else clean_result["comparison"],
        "sameEnvironmentCleanZipsByteIdentical": clean_build_status == "PASS",
        "testExecutionEvidence": executed_evidence,
        "authorizationProvenance": "UNAUTHENTICATED_EXTERNAL_HUMAN_GATE_REQUIRED",
        "releasePolicy": { "requiredDeterministicGroups": list(REQUIRED_GROUPS), "dryRunAllowsReasonedNotRun": True, "officialEnabled": False },
        "browser": (executed_evidence or manifest["testGateResults"])["browser"],
        "realVideo": (executed_evidence or manifest["testGateResults"])["realVideo"],
    }
    (output_dir / "promotion-report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report, release_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("dry-run", "official"), required=True)
    parser.add_argument("--candidate-zip", required=True)
    parser.add_argument("--candidate-zip-sha256", required=True)
    parser.add_argument("--candidate-userscript-sha256", required=True)
    parser.add_argument("--candidate-version", required=True)
    parser.add_argument("--release-version", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--approved", action="store_true")
    parser.add_argument("--pm-approval-id", default="")
    parser.add_argument("--skip-tests", action="store_true")
    parser.add_argument("--skip-clean-builds", action="store_true")
    args = parser.parse_args()
    for label, value in (("candidate", args.candidate_version), ("release", args.release_version)):
        if not VERSION.fullmatch(value):
            parser.error(f"invalid {label} version: {value}")
    if args.mode == "official":
        if args.skip_tests or args.skip_clean_builds:
            parser.error("official mode rejects --skip-tests and --skip-clean-builds")
        for label, value in (("candidate ZIP SHA-256", args.candidate_zip_sha256), ("Userscript SHA-256", args.candidate_userscript_sha256), ("PM approval ID", args.pm_approval_id)):
            if not value:
                parser.error(f"official mode requires {label}")
        if not args.approved:
            parser.error("official mode requires --approved")
    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    if manifest.get("candidateVersion") != args.candidate_version or manifest.get("releaseVersion") != args.release_version:
        parser.error("CLI versions disagree with the reviewed manifest")
    try:
        report, release_path = verify_candidate(
            args.candidate_zip, args.candidate_zip_sha256, args.candidate_userscript_sha256,
            args.manifest, args.workspace, args.output_dir,
            official=args.mode == "official", cli_approved=args.approved, pm_approval_id=args.pm_approval_id,
            skip_tests=args.skip_tests, skip_clean_builds=args.skip_clean_builds,
        )
    except Exception as error:
        print(f"FAIL closed: {error}", file=sys.stderr)
        return 1
    print(f"PASS {report['status']}: {release_path.name}; source reconstruction and version-only equivalence verified")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
