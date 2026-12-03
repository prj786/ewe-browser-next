#!/usr/bin/env bash
# Bundle the page-side scripts (ewe/page/*) for the actors: TypeScript ported
# from ewe-browser, unchanged, with `electron` and `@ewe/shared` pointed at
# small local stand-ins. Output: ewe/chrome/page/*.js (generated, git-ignored).
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
out=$repo/ewe/chrome/page
mkdir -p "$out"
npx -y esbuild@0.28.2 "$repo/ewe/page/entry-safe.ts" --bundle --format=iife \
  --target=firefox140 --platform=browser --log-level=warning \
  --alias:electron="$repo/ewe/page/shim/electron.ts" \
  --alias:@ewe/shared="$repo/ewe/page/shared/index.ts" \
  --outfile="$out/safe-page.js"
echo "page scripts → $out"
