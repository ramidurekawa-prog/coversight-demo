#!/usr/bin/env bash
# Upgrade and rollback check: released code makes data, new code upgrades it, released code runs on the new schema.
#
#   RELEASE_DB=postgres://user:pass@127.0.0.1:5432/scratch scripts/release/upgrade-check.sh [base-ref]
#
# base-ref is what production runs (default origin/main). RELEASE_DB must be an EMPTY scratch database:
# the check creates every table there. Never point it at production or a preview branch.
# Runs on every pull request in .github/workflows/release.yml; see tests/release/upgrade.test.ts for the three steps.
set -euo pipefail

: "${RELEASE_DB:?Set RELEASE_DB to an empty scratch PostgreSQL database}"
case "$RELEASE_DB" in *neon.tech*|*vercel*) echo "RELEASE_DB looks like a hosted database. Use a scratch one." >&2; exit 2 ;; esac

BASE="${1:-origin/main}"
HERE="$(git rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
OUT="${RELEASE_OUT:-$WORK/out}"
trap 'git -C "$HERE" worktree remove --force "$WORK/base" >/dev/null 2>&1 || true' EXIT

echo "Released code: $(git -C "$HERE" rev-parse --short "$BASE") ($BASE). New code: $(git -C "$HERE" rev-parse --short HEAD) plus any changes in the working tree."
git -C "$HERE" worktree add --detach "$WORK/base" "$BASE" >/dev/null
mkdir -p "$WORK/base/tests/release"
cp "$HERE/tests/release/upgrade.test.ts" "$WORK/base/tests/release/upgrade.test.ts"
(cd "$WORK/base" && pnpm install --frozen-lockfile --prefer-offline >/dev/null)

run() { # $1 = where, $2 = step
  (cd "$1" && RELEASE_DB="$RELEASE_DB" RELEASE_STEP="$2" RELEASE_OUT="$OUT" pnpm exec vitest run tests/release/upgrade.test.ts --testTimeout=300000)
}

echo "1/3 seed: released code, released migrations"
run "$WORK/base" seed
echo "2/3 upgrade: new migrations on top, new code reads and saves"
run "$HERE" upgrade
echo "3/3 rollback: released code on the new schema"
run "$WORK/base" rollback

NEW=$(ls "$HERE/server/db/migrations"/*.sql | wc -l | tr -d ' ')
OLD=$(ls "$WORK/base/server/db/migrations"/*.sql | wc -l | tr -d ' ')
echo "Upgrade and rollback check passed: $OLD released migrations, $NEW after this change ($((NEW - OLD)) new)."
