#!/bin/bash

INPUT=$(cat)
FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')

[[ "$FILE_PATH" =~ \.(ts|tsx)$ ]] || exit 0
[ -f "$CLAUDE_PROJECT_DIR/package.json" ] || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 0

ISSUES=""

find_bin() {
  local dir="$1"
  while [ "$dir" != "/" ]; do
    [ -x "$dir/node_modules/.bin/$2" ] && echo "$dir/node_modules/.bin/$2" && return 0
    dir=$(dirname "$dir")
  done
  return 1
}

BIOME_DIR=$(dirname "$FILE_PATH")
while [ "$BIOME_DIR" != "/" ] && [ ! -f "$BIOME_DIR/biome.json" ] && [ ! -f "$BIOME_DIR/biome.jsonc" ]; do
  BIOME_DIR=$(dirname "$BIOME_DIR")
done
BIOME=$(find_bin "$(dirname "$FILE_PATH")" biome)
if [ "$BIOME_DIR" != "/" ] && [ -n "$BIOME" ]; then
  LINT_OUT=$(cd "$BIOME_DIR" && "$BIOME" check "$FILE_PATH" 2>&1)
  if [ $? -ne 0 ]; then
    ISSUES="=== Lint (biome check) ===
$(echo "$LINT_OUT" | head -40)
"
  fi
fi

DIR=$(dirname "$FILE_PATH")
while [ "$DIR" != "/" ] && [ ! -f "$DIR/tsconfig.json" ]; do
  DIR=$(dirname "$DIR")
done

TSC=$(find_bin "$DIR" tsc)
if [ -f "$DIR/tsconfig.json" ] && [ -n "$TSC" ]; then
  TSCONFIG=tsconfig.json
  [ -f "$DIR/tsconfig.test.json" ] && TSCONFIG=tsconfig.test.json
  TSC_OUT=$(cd "$DIR" && "$TSC" --noEmit --skipLibCheck --pretty false -p "$TSCONFIG" 2>&1)
  if [ $? -ne 0 ]; then
    ISSUES="$ISSUES=== Type errors ($DIR) ===
$(echo "$TSC_OUT" | head -40)
"
  fi
fi

[ -z "$ISSUES" ] && exit 0

jq -n --arg ctx "$ISSUES" \
  '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $ctx}}'
exit 0
