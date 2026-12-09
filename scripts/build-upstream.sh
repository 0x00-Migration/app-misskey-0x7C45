#!/bin/sh
# Fetch, patch and build Misskey in upstream/. Run by the root package.json "postinstall", so a plain `bun install`
# (CI: `bun install --frozen-lockfile` on a clone without submodules) produces everything the app ships:
#
#   upstream/built/                          frontend (_frontend_vite_, 3 languages), embed (_frontend_embed_vite_),
#                                            locale JSON (_frontend_dist_), service worker (_sw_dist_), meta.json
#   upstream/packages/backend/built/         backend, bundled by upstream's rolldown config (entry.js, ...)
#   upstream/node_modules/.bun/ +            production packages the built backend loads at run time, nothing else
#     upstream/packages/backend/node_modules (scripts/prune-upstream.ts)
#   upstream/.dopame-build-stamp             hash of the inputs below; when it matches, the build is skipped
#
# Stamp inputs: patches/*.patch, scripts/patches.sh, scripts/upstream-commit, this script, scripts/prune-upstream.ts,
# the Bun version.
# Bun only (no Node, no pnpm): every build tool runs under `bun --bun`.
# MISSKEY_SKIP_UPSTREAM_BUILD=1 skips everything.
set -eu

if [ "${MISSKEY_SKIP_UPSTREAM_BUILD:-0}" = 1 ]; then
  echo "build-upstream: skipped (MISSKEY_SKIP_UPSTREAM_BUILD=1)"
  exit 0
fi

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
up="$root/upstream"
be="$up/packages/backend"
stamp="$up/.dopame-build-stamp"
commit=$(tr -d ' \n' < "$root/scripts/upstream-commit")
url=https://github.com/misskey-dev/misskey.git

# Native addons allowed in the shipped node_modules: shell patterns matched against the package name. Each .node file
# must also be N-API (exports napi_register_module_v1 or calls napi_module_register), which Bun loads; addons built
# against Node's V8 ABI are not.
#   @img/sharp-*                     sharp's prebuilt libvips binding (image thumbnails, webp)
#   bufferutil, utf-8-validate       optional fast paths of ws (node-gyp-build prebuilds)
#   @msgpackr-extract/*              optional fast path of msgpackr (bullmq)
#   slacc-*                          Aho-Corasick matcher for word mutes (napi-rs, one package per platform)
NAPI_ALLOWLIST='@img/sharp-* bufferutil utf-8-validate @msgpackr-extract/msgpackr-extract-* slacc-*'

log() { echo "build-upstream: $*"; }
die() { echo "build-upstream: ERROR: $*" >&2; exit 1; }

retry() { # retry <command...>: up to 4 attempts (network to GitHub/npm is sometimes flaky)
  n=1
  until "$@"; do
    [ $n -ge 4 ] && return 1
    log "attempt $n failed: $*; retrying in $((n * 5)) s"
    sleep $((n * 5))
    n=$((n + 1))
  done
}

sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }

inputs_hash() {
  (
    cd "$root"
    for f in patches/*.patch scripts/patches.sh scripts/upstream-commit scripts/build-upstream.sh scripts/prune-upstream.ts; do
      [ -e "$f" ] || continue
      echo "== $f"
      cat "$f"
    done
    echo "== bun $(bun --version)"
  ) | sha256
}

outputs_present() {
  [ -s "$up/built/meta.json" ] &&
    [ -d "$up/built/_frontend_vite_" ] &&
    [ -d "$up/built/_frontend_embed_vite_" ] &&
    [ -d "$up/built/_frontend_dist_/locales" ] &&
    [ -s "$be/built/entry.js" ] &&
    [ -s "$be/built/postgres.js" ] &&
    [ -d "$be/node_modules/sharp" ] &&
    [ -d "$be/node_modules/@misskey-dev/emoji-assets/built" ]
}

# git:// and ssh:// GitHub URLs -> https, for this process tree only (never the global git config).
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=git://github.com/
export GIT_CONFIG_KEY_1=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_1=ssh://git@github.com/

# 1. Fetch upstream at the pinned commit (only if it is not checked out yet; never --recursive). Three cases: a clone
# with the submodule registered (git submodule update), a checkout without .git (a zip download: plain fetch), and
# upstream/ already present.
if [ ! -f "$up/package.json" ]; then
  if git -C "$root" rev-parse --git-dir >/dev/null 2>&1 && git -C "$root" ls-files --stage upstream | grep -q '^160000'; then
    gitlink=$(git -C "$root" ls-files --stage upstream | cut -d' ' -f2)
    [ "$gitlink" = "$commit" ] || die "submodule upstream points at $gitlink but scripts/upstream-commit says $commit"
    log "fetching upstream (git submodule update --init --depth 1)"
    retry git -C "$root" -c http.version=HTTP/1.1 submodule update --init --depth 1 upstream ||
      die "could not fetch the upstream submodule"
  else
    log "fetching upstream $commit from $url"
    rm -rf "$up"
    git init -q "$up"
    git -C "$up" remote add origin "$url"
    retry git -C "$up" -c http.version=HTTP/1.1 fetch -q --depth 1 origin "$commit" || die "could not fetch $commit"
    git -C "$up" checkout -q --detach FETCH_HEAD
  fi
fi
head=$(git -C "$up" rev-parse HEAD)
[ "$head" = "$commit" ] || die "upstream/ is at $head, expected $commit (scripts/upstream-commit)"

# 2. Up to date?
want=$(inputs_hash)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] && outputs_present; then
  log "up to date"
  exit 0
fi

start=$(date +%s)
rm -f "$stamp"

# 3. Patches on a clean tree. reset also removes untracked files (ignored build outputs are kept and rebuilt below).
"$root/scripts/patches.sh" reset
"$root/scripts/patches.sh" apply

# 4. All dependencies (build tools included). --frozen-lockfile installs exactly what the patched bun.lock pins
# (patch 0001) and fails if it does not match the package.json files. node_modules is recreated: the previous build
# pruned it. Lifecycle scripts run for Bun's default trusted packages (sharp, esbuild, msgpackr-extract, ...) and
# v-code-diff (upstream package.json trustedDependencies, patch 0001).
log "installing upstream dependencies"
rm -rf "$up/node_modules"
for d in "$up"/packages/* "$up"/packages-private/* "$up/packages/misskey-js/generator"; do rm -rf "$d/node_modules"; done
(cd "$up" && retry bun install --frozen-lockfile) || die "bun install in upstream/ failed"

# 5. Build, in upstream's order (package.json "build": build-pre, then every workspace's build script). The private
# workspaces (packages-private/*: changelog checker, diagnostics) and the storybook are not part of the app.
# build-assets only makes a source tarball when the config asks for one: not needed.
export NODE_ENV=production
rm -rf "$up/built" "$be/built"
(cd "$up" && bun --bun scripts/build-pre.mjs) || die "build-pre failed"
for p in misskey-js i18n misskey-reversi misskey-bubble-game icons-subsetter sw backend frontend frontend-embed; do
  log "building packages/$p"
  t=$(date +%s)
  (cd "$up/packages/$p" && bun --bun run build) || die "build of packages/$p failed"
  log "packages/$p built in $(($(date +%s) - t)) s"
done
for f in built/meta.json built/_sw_dist_/sw.js packages/backend/built/entry.js packages/backend/built/postgres.js; do
  [ -s "$up/$f" ] || die "$f missing after the build"
done
n_lang=$(find "$up/built/_frontend_vite_" -mindepth 1 -maxdepth 1 -type d | wc -l)
log "built/_frontend_vite_: $n_lang directories ($(ls "$up/built/_frontend_vite_" | tr '\n' ' '))"

# 6. Keep only the packages the built backend loads at run time.
log "pruning node_modules"
bun "$root/scripts/prune-upstream.ts" "$up" || die "pruning node_modules failed"

# 7. Native addons: every *.node must belong to an allowlisted package and be N-API. Prebuilds for other platforms
# (bufferutil and utf-8-validate ship darwin and win32 ones) are deleted first.
find "$up/node_modules/.bun" -type d -path '*/prebuilds/*' ! -path '*/prebuilds/*/*' ! -name 'linux-x64' -prune \
  -exec rm -rf {} +
allowed() { # allowed <package>: does it match a pattern in NAPI_ALLOWLIST?
  set -f # the patterns must not be expanded as file names
  for pat in $NAPI_ALLOWLIST; do
    # shellcheck disable=SC2254
    case $1 in $pat) set +f; return 0 ;; esac
  done
  set +f
  return 1
}
is_napi() { # is_napi <file>: exports napi_register_module_v1, or registers itself by calling napi_module_register
  # (older N-API addons such as bufferutil and utf-8-validate). ELF: nm -D; Mach-O: nm -g, with a leading _.
  if command -v nm >/dev/null 2>&1; then
    { nm -D "$1" 2>/dev/null || nm -g "$1" 2>/dev/null; } |
      grep -Eq '( [TU] _?napi_register_module_v1| U _?napi_module_register)$'
  else
    grep -Eq 'napi_register_module_v1|napi_module_register' "$1"
  fi
}
bad=""
for f in $(cd "$up" && find node_modules -name '*.node' -type f | sort); do
  rel=${f##*/node_modules/} # the package's path inside the store entry: .bun/<entry>/node_modules/<package>/...
  case $rel in
    @*) pkg=$(echo "$rel" | cut -d/ -f1-2) ;;
    *) pkg=$(echo "$rel" | cut -d/ -f1) ;;
  esac
  if ! allowed "$pkg"; then
    bad="$bad
  $f (package $pkg is not on the allowlist)"
    continue
  fi
  is_napi "$up/$f" && continue
  bad="$bad
  $f (not N-API: no napi_register_module_v1)"
done
[ -z "$bad" ] || die "native addons that Bun cannot load:$bad"
log "native addon allowlist: $NAPI_ALLOWLIST"
log "sizes: built $(du -sh "$up/built" | cut -f1), backend/built $(du -sh "$be/built" | cut -f1), node_modules $(du -shL "$be/node_modules" 2>/dev/null | cut -f1) (store $(du -sh "$up/node_modules" | cut -f1))"

# 8. Done.
echo "$want" > "$stamp"
log "built in $(($(date +%s) - start)) s"
