"""Deprecated legacy entrypoint. Use npm run release -- --mode dry-run ... ."""
import sys
if __name__ == "__main__":
    print("DEPRECATED: package-release.py cannot package or authorize releases. Use npm run release (scripts/release.mjs -> scripts/promote-candidate.py).", file=sys.stderr)
    raise SystemExit(2)
