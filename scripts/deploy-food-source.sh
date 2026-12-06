#!/usr/bin/env bash
set -euo pipefail
: "${FOOD_READ_MODE:?}" "${PREVIOUS_VERSION:?}" "${GITHUB_SHA:?}" "${RUNNER_TEMP:?}"
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ && "$PREVIOUS_VERSION" =~ ^[0-9a-f-]{36}$ ]]
proof="$RUNNER_TEMP/techdata-provider-proof"
mkdir -p "$proof"
active_version() {
  pnpm exec wrangler deployments list --name techdata --json |
    jq -er 'max_by(.created_on).versions | select(length == 1 and .[0].percentage == 100) | .[0].version_id'
}
smoke() {
  local origin="$1"
  for attempt in 1 2 3; do
    if node scripts/food-release.mjs smoke "$origin" "$FOOD_READ_MODE"; then return 0; fi
    if [[ "$attempt" != 3 ]]; then sleep 4; fi
  done
  return 1
}

node scripts/food-release.mjs config "$FOOD_READ_MODE" dist/server/wrangler.json
[[ "$(active_version)" == "$PREVIOUS_VERSION" ]]
export WRANGLER_OUTPUT_FILE_PATH="$RUNNER_TEMP/techdata-candidate-output.ndjson"
pnpm exec wrangler versions upload --name techdata --config dist/server/wrangler.json --tag "$GITHUB_SHA"
jq -es 'map(select(.type == "version-upload" and .worker_name == "techdata")) | select(length == 1) | .[0] | {version_id,preview_url}' "$WRANGLER_OUTPUT_FILE_PATH" > "$proof/candidate.json"
unset WRANGLER_OUTPUT_FILE_PATH
candidate="$(jq -er '.version_id | select(test("^[0-9a-f-]{36}$"))' "$proof/candidate.json")"
preview="$(jq -er --arg prefix "${candidate:0:8}-techdata." '.preview_url | select(type=="string" and startswith("https://"+$prefix) and endswith(".workers.dev"))' "$proof/candidate.json")"
pnpm exec wrangler versions view "$candidate" --name techdata --json |
  jq -ec '{id,tag:.annotations["workers/tag"],foodBindings:(.resources.bindings | select(type=="array") | map(select(.name=="FOOD_CATALOG_DB" or .name=="FOOD_READ_SOURCE") | {name,type,id,text}))}' > "$proof/candidate-bindings.json"
node scripts/food-release.mjs candidate "$proof/candidate-bindings.json" "$candidate" "$GITHUB_SHA" "$FOOD_READ_MODE"
smoke "$preview" > "$proof/food-preview.json"
[[ "$(active_version)" == "$PREVIOUS_VERSION" ]]
pnpm exec wrangler versions deploy "$candidate@100%" --name techdata --yes
if ! smoke "https://data.highsignal.app" > "$proof/food-public.json"; then
  if [[ "$(active_version)" == "$candidate" ]]; then
    pnpm exec wrangler rollback "$PREVIOUS_VERSION" --name techdata --yes --message "Restore the prior checked version after Food smoke failure"
    [[ "$(active_version)" == "$PREVIOUS_VERSION" ]]
  fi
  exit 1
fi
