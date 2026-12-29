#!/usr/bin/env bash
# One-way release pipeline: Spore canonical `main` -> GitHub public mirror (`public-clean` gated).
# Dry-run by default. Pass `--apply` to push the verified tree to GitHub.
set -euo pipefail

APPLY=0
SPORE_URL="${SPORE_URL:-https://spore.customer0.dev/acoyfellow/my-ax.git}"
GITHUB_URL="${GITHUB_URL:-https://github.com/acoyfellow/my-ax.git}"

for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    -h|--help)
      echo "Usage: $0 [--apply]"
      echo "  Default: safe dry-run (fetches Spore main, runs verify-public-clean, prints delta)."
      echo "  --apply: pushes verified Spore main to GitHub ($GITHUB_URL) after passing all gates."
      exit 0
      ;;
    *) echo "Unknown arg: $arg" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR/.." rev-parse --show-toplevel)"
cd "$REPO_ROOT"

echo "==> 1. Fetching Spore canonical main & GitHub mirror main..."
git fetch --quiet "$SPORE_URL" refs/heads/main:refs/remotes/spore/main
git fetch --quiet "$GITHUB_URL" refs/heads/main:refs/remotes/github-mirror/main

SPORE_SHA="$(git rev-parse refs/remotes/spore/main)"
GH_SHA="$(git rev-parse refs/remotes/github-mirror/main)"
echo "    Spore  main: $SPORE_SHA"
echo "    GitHub main: $GH_SHA"

TMP_WT="$(mktemp -d "${TMPDIR:-/tmp}/my-ax-release.XXXXXX")"
cleanup() {
  git worktree remove --force "$TMP_WT" >/dev/null 2>&1 || rm -rf "$TMP_WT"
}
trap cleanup EXIT

echo "==> 2. Checking out clean temp worktree at Spore main..."
git worktree add --detach --quiet "$TMP_WT" "$SPORE_SHA"

echo "==> 3. Running verify-public-clean.mjs gate..."
node "$TMP_WT/scripts/verify-public-clean.mjs" "$TMP_WT"

echo "==> 4. Commit delta (github-mirror/main..spore/main):"
DELTA_COUNT="$(git rev-list --count "$GH_SHA..$SPORE_SHA")"
echo "    Commits to publish: $DELTA_COUNT"
if [ "$DELTA_COUNT" -gt 0 ]; then
  git log --oneline -n 15 "$GH_SHA..$SPORE_SHA"
fi

if [ "$APPLY" -eq 0 ]; then
  echo ""
  echo "DRY-RUN PASS: Spore main ($SPORE_SHA) passed verify-public-clean."
  echo "Re-run with --apply to push to $GITHUB_URL."
  exit 0
fi

if [ "$DELTA_COUNT" -eq 0 ]; then
  echo "GitHub mirror is already up to date with Spore main ($SPORE_SHA)."
  exit 0
fi

echo "==> 5. Pushing verified Spore main -> GitHub ($GITHUB_URL)..."
git push "$GITHUB_URL" "$SPORE_SHA:refs/heads/main"
echo "RELEASE COMPLETE: GitHub main is now at $SPORE_SHA."
