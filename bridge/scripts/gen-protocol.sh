#!/bin/sh
# Regenerates the Codex app-server protocol types in bridge/src/protocol.
# codex writes .ts files with extensionless relative imports, which the bridge's
# nodenext build rejects, and tsc would emit an empty .js file for each of them.
# So each file becomes a .d.ts (types only, never emitted) and each relative
# import gets the .js suffix that nodenext resolves to the .d.ts beside it.
set -eu
out="$(cd "$(dirname "$0")/.." && pwd)/src/protocol"
rm -rf "$out"
codex app-server generate-ts --out "$out"
find "$out" -name '*.ts' | while read -r file; do
  sed -E -e 's#(from "\.[^"]*)"#\1.js"#' -e 's#/v2\.js"#/v2/index.js"#' "$file" >"${file%.ts}.d.ts"
  rm "$file"
done
codex --version >"$out/codex-version.txt"
