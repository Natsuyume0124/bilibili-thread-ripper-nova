"""Create a deterministic candidate archive from one source tree and one built Userscript."""
import argparse
import os
from pathlib import Path
import re
import stat
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ZIP_TIME = (1980, 1, 1, 0, 0, 0)
EXCLUDED = {".git", "node_modules", "dist", "release_inputs", "upload", "uploads", "__pycache__", ".pytest_cache"}
INCLUDED_DIRS = {"src", "scripts", "dev", "region-companion", "docs", "icons", "pics"}
INCLUDED_ROOT_FILES = {"README.md", "CHANGELOG.md", "LICENSE", "package.json", "IMPLEMENTATION_REPORT.md", "TEST_REPORT.md", "RELEASE_TOOLING_REPORT.md"}
ASCII_PATH = re.compile(r"^[A-Za-z0-9._/-]+$")


def portable_name(name):
    return bool(ASCII_PATH.fullmatch(name)) and not name.startswith("/") and "\\" not in name and all(part not in ("", ".", "..") for part in name.split("/"))


def candidate_files(root, userscript):
    root = root.resolve()
    userscript = userscript.resolve()
    if not userscript.is_file() or userscript.stat().st_size == 0 or userscript.suffix != ".js" or not userscript.name.endswith(".user.js"):
        raise ValueError("Primary Userscript must be an existing non-empty .user.js file")
    pairs = []
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if any(part in EXCLUDED for part in relative.parts):
            continue
        if relative.parts[0] not in INCLUDED_DIRS and not (relative.parts[0] == "user_scripts" and relative.parts[1:2] == ("adapter",)):
            if len(relative.parts) != 1 or relative.name not in INCLUDED_ROOT_FILES:
                continue
        if path.is_symlink() or not path.is_file():
            continue
        if path.name.endswith(".user.js"):
            continue
        name = relative.as_posix()
        if not portable_name(name):
            raise ValueError(f"Non-portable or non-ASCII source path: {name!r}")
        pairs.append((name, path))
    pairs.append((userscript.name, userscript))
    if len([name for name, _ in pairs if name.endswith(".user.js")]) != 1:
        raise ValueError("Candidate must contain exactly one Userscript")
    names = [name for name, _ in pairs]
    if len(names) != len(set(names)):
        raise ValueError("Duplicate candidate archive member")
    required = {"src/native-mse-player.js", "src/page-hook.js", "scripts/build.mjs", "dev/run-tests.js", "package.json"}
    missing = required - set(names)
    if missing:
        raise ValueError(f"Candidate source files missing: {sorted(missing)}")
    return sorted(pairs, key=lambda pair: pair[0])


def write_candidate(root, userscript, destination):
    pairs = candidate_files(root, userscript)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, path in pairs:
            info = ZipInfo(name, ZIP_TIME)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    return len(pairs)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument("--userscript", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    count = write_candidate(args.root, args.userscript, args.output)
    print(f"PASS deterministic candidate archive: {args.output} members={count}")


if __name__ == "__main__":
    main()
