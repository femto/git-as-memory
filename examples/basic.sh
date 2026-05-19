#!/usr/bin/env bash
set -euo pipefail

repo="${1:-$(pwd)}"

npm run build >/dev/null

node dist/cli.js init --repo "$repo"
node dist/cli.js write "User prefers concise technical answers." \
  --repo "$repo" \
  --type entity \
  --id user-preference-concise \
  --tag preference \
  --source "Learned from a conversation where the user corrected over-explanation."

node dist/cli.js list --repo "$repo"
node dist/cli.js show user-preference-concise --repo "$repo"
node dist/cli.js history user-preference-concise --repo "$repo"
