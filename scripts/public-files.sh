#!/bin/sh
# vendor/public/: the app's own files (acde.config.jsonc "public"), served at the app root by the runtime.
#
# Misskey's boot loader imports the frontend as ES modules from /vite/… (and the embed pages from /embed_vite/…). The
# page runtime loads ES modules only from the app's own files, never from the backend ("module … is not a local
# file"), so the built frontend must be app files at those paths: upstream/built/_frontend_vite_ → vite/,
# upstream/built/_frontend_embed_vite_ → embed_vite/. Hard links (cp -l): no second copy on disk; acdev build copies
# them into the package as plain files. Paths that are no file here go to the backend.
#
# Run by the root package.json "postinstall" after scripts/build-upstream.sh; takes well under a second, so it runs
# every time (the upstream build may have replaced the files).
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
built="$root/upstream/built"
out="$root/vendor/public"

for d in _frontend_vite_ _frontend_embed_vite_; do
  if [ ! -f "$built/$d/manifest.json" ]; then
    echo "public-files: $built/$d/manifest.json is missing: run scripts/build-upstream.sh first" >&2
    exit 1
  fi
done

rm -rf "$out.tmp"
mkdir -p "$out.tmp"
cp -Rl "$built/_frontend_vite_" "$out.tmp/vite"
cp -Rl "$built/_frontend_embed_vite_" "$out.tmp/embed_vite"
rm -rf "$out"
mv "$out.tmp" "$out"
echo "public-files: vendor/public ($(du -sh "$out" | cut -f1))"
