#!/bin/sh
# End-to-end test of the build pipeline, the way CI runs it: clone the committed HEAD WITHOUT submodules, run
# `bun install --frozen-lockfile` twice (the root postinstall builds Valkey, then fetches, patches, builds and prunes
# upstream/), check the result, then `acdev build`.
#
#   scripts/test-build.sh
#
# TEST_BUILD_TMP   work directory (default: a new mktemp -d). The clone (x/, ~2 GB during the build) is deleted at
#                  the end; the logs (install-1.log, install-2.log, acdev-build.log) are kept there.
# TEST_BUILD_KEEP  set to 1 to keep the clone (for debugging).
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
work=${TEST_BUILD_TMP:-$(mktemp -d)}
mkdir -p "$work"
x="$work/x"

fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

cleanup() {
  if [ "${TEST_BUILD_KEEP:-0}" != 1 ]; then rm -rf "$x"; fi
}
trap cleanup EXIT

git config --global --list > "$work/gitconfig-before" 2>/dev/null || true

rm -rf "$x"
git clone -q --no-recurse-submodules "$root" "$x"
echo "clone of $(git -C "$x" rev-parse --short HEAD) in $x; logs in $work"

# Run 1 (cold: upstream/ and vendor/ are empty in the clone).
t0=$(date +%s)
if (cd "$x" && bun install --frozen-lockfile) > "$work/install-1.log" 2>&1; then
  pass "run 1: bun install --frozen-lockfile succeeded ($(($(date +%s) - t0)) s)"
else
  fail "run 1: bun install --frozen-lockfile failed ($(($(date +%s) - t0)) s); tail of $work/install-1.log:"
  tail -n 30 "$work/install-1.log"
fi

# Run 2 (warm: nothing changed, so the postinstall must skip everything).
t0=$(date +%s)
if (cd "$x" && bun install --frozen-lockfile) > "$work/install-2.log" 2>&1; then
  secs=$(($(date +%s) - t0))
  pass "run 2: bun install --frozen-lockfile succeeded ($secs s)"
else
  secs=$(($(date +%s) - t0))
  fail "run 2: bun install --frozen-lockfile failed; tail of $work/install-2.log:"
  tail -n 30 "$work/install-2.log"
fi

u="$x/upstream"
be="$u/packages/backend"
store="$u/node_modules/.bun"

# (a) the outputs exist
for f in .dopame-build-stamp built/meta.json built/_sw_dist_/sw.js packages/backend/built/entry.js \
  packages/backend/built/postgres.js packages/backend/built/config.js; do
  if [ -s "$u/$f" ]; then pass "(a) upstream/$f exists"; else fail "(a) upstream/$f missing or empty"; fi
done
for d in built/_frontend_vite_/manifest.json built/_frontend_embed_vite_ built/_frontend_dist_/locales \
  packages/backend/migration packages/backend/node_modules/@misskey-dev/emoji-assets/built/twemoji; do
  if [ -e "$u/$d" ]; then pass "(a) upstream/$d exists"; else fail "(a) upstream/$d missing"; fi
done

# (b) three languages only (patch 0003)
langs=$(cd "$u/built/_frontend_vite_" 2>/dev/null && for d in *; do case $d in [a-z][a-z]-[A-Z][A-Z]) echo "$d" ;; esac; done | tr '\n' ' ')
if [ "$langs" = "en-US ja-JP zh-CN " ]; then pass "(b) frontend built for: $langs"; else fail "(b) frontend languages: '$langs' (expected en-US ja-JP zh-CN)"; fi
n_json=$(ls "$u/built/_frontend_dist_/locales" 2>/dev/null | wc -l)
if [ "$n_json" -eq 3 ]; then pass "(b) 3 locale JSON files"; else fail "(b) $n_json locale JSON files (expected 3)"; fi

# (c) re2 replaced (patch 0002): not installed, not imported
if ls "$store" 2>/dev/null | grep -q '^re2@'; then fail "(c) re2 is installed"; else pass "(c) re2 not installed"; fi
if grep -rlE "from ?[\"'\`]re2[\"'\`]|\([\"'\`]re2[\"'\`]\)" "$be/built" "$be/migration" >/dev/null 2>&1; then
  fail "(c) the built backend or a migration still imports re2"
else pass "(c) nothing imports re2"; fi

# (d) node_modules pruned to the run-time packages: no build tools left, every built chunk and migration loads
n_store=$(ls "$store" 2>/dev/null | grep -vc '^node_modules$' || true)
if [ "$n_store" -gt 0 ] && [ "$n_store" -lt 150 ]; then pass "(d) $n_store packages in the pruned store"; else fail "(d) $n_store packages in the store (expected 1..149)"; fi
dev=$(ls "$store" 2>/dev/null | grep -E '^(vite|rolldown|typescript|eslint|vitest|esbuild|@sentry\+node|@sentry\+profiling-node)@' || true)
if [ -z "$dev" ]; then pass "(d) no build tools or Sentry in the store"; else fail "(d) left in the store: $(echo "$dev" | tr '\n' ' ')"; fi
dangling=$(find "$u/node_modules" "$be/node_modules" -xtype l 2>/dev/null | head -n 5)
if [ -z "$dangling" ]; then pass "(d) no dangling symlinks"; else fail "(d) dangling symlinks: $dangling"; fi
cat > "$work/misskey.yml" <<'EOF'
url: http://acde.local/
port: 3000
db: { host: /nonexistent, port: 5432, db: misskey, user: postgres, pass: x }
dbReplications: false
redis: { path: /nonexistent/redis.sock }
fulltextSearch: { provider: sqlLike }
id: aidx
EOF
cat > "$work/load-all.ts" <<'EOF'
// Import every module the backend loads lazily (built chunks, except the entry points that start a server) and every
// migration: a package pruned by mistake fails here.
import fs from 'node:fs';
import path from 'node:path';
let ok = 0;
const bad: string[] = [];
for (const dir of process.argv.slice(2)) {
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'entry.js' && f !== 'cli.js').sort()) {
    try { await import(path.join(dir, f)); ok++; } catch (e) { bad.push(`${f}: ${String(e).split('\n')[0]}`); }
  }
}
console.log(`loaded ${ok}, failed ${bad.length}`);
for (const b of bad) console.log(`  ${b}`);
process.exit(bad.length ? 1 : 0);
EOF
if out=$(cd "$be" && MISSKEY_CONFIG_YML="$work/misskey.yml" bun "$work/load-all.ts" "$be/built" "$be/migration" 2>&1); then
  pass "(d) backend chunks and migrations load: $(echo "$out" | tail -n 1)"
else fail "(d) backend chunks or migrations do not load:"; echo "$out" | tail -n 10; fi

# (e) native addons: only packages matching the allowlist patterns the build printed, and every one N-API
allow=$(sed -n 's/^build-upstream: native addon allowlist: //p' "$work/install-1.log" | tail -n 1)
echo "      allowlist printed by the build: ${allow:-<none>}"
bad=0
for f in $(cd "$u" && find node_modules -name '*.node' -type f | sort); do
  rel=${f##*/node_modules/}
  case $rel in @*) pkg=$(echo "$rel" | cut -d/ -f1-2) ;; *) pkg=$(echo "$rel" | cut -d/ -f1) ;; esac
  ok=0
  set -f # allowlist entries are shell patterns (e.g. @scope/name-*), not file names
  for a in $allow; do
    # shellcheck disable=SC2254
    case $pkg in $a) ok=1 ;; esac
  done
  set +f
  if [ $ok = 0 ]; then echo "      not allowlisted: $f"; bad=1; continue; fi
  if ! { nm -D "$u/$f" 2>/dev/null || nm -g "$u/$f" 2>/dev/null; } |
    grep -Eq '( [TU] _?napi_register_module_v1| U _?napi_module_register)$'; then
    echo "      not N-API: $f"; bad=1
  fi
done
if [ -n "$allow" ] && [ $bad = 0 ]; then pass "(e) native addons all allowlisted and N-API"; else fail "(e) native addon check"; fi

# (f) bundled services: Valkey built from source, PostgreSQL from @embedded-postgres with its library symlinks
vk="$x/vendor/valkey/bin/valkey-server"
if v=$("$vk" --version 2>&1); then pass "(f) valkey-server runs: $(echo "$v" | cut -d' ' -f1-3)"; else fail "(f) valkey-server does not run: $v"; fi
if command -v ldd >/dev/null 2>&1; then
  libs=$(ldd "$vk" 2>/dev/null | awk '{print $1}' | grep -vE '^(linux-vdso|/lib64/ld-linux|libc\.so|libm\.so)' || true)
  if [ -z "$libs" ]; then pass "(f) valkey-server links only libc and libm"; else fail "(f) valkey-server needs: $libs"; fi
fi
pg="$x/node_modules/@embedded-postgres/linux-x64/native/bin"
for b in postgres initdb; do
  if v=$("$pg/$b" --version 2>&1); then pass "(f) $b runs: $v"; else fail "(f) $b does not run: $v"; fi
done
if command -v ldd >/dev/null 2>&1; then
  nf=$(ldd "$pg/postgres" 2>&1 | grep -c 'not found' || true)
  if [ "$nf" = 0 ]; then pass "(f) postgres: every library found (postinstall symlinks)"; else fail "(f) postgres: $nf libraries not found"; fi
fi

# (k1, k2) vendor/public (scripts/public-files.sh): the built frontend as the app's own files, every file of
# upstream/built/_frontend_vite_ and _frontend_embed_vite_ at vite/ and embed_vite/, and the boot loader's entry there
pub="$x/vendor/public"
for pair in vite:_frontend_vite_ embed_vite:_frontend_embed_vite_; do
  d=${pair%%:*} src=${pair#*:}
  n_src=$(find "$u/built/$src" -type f 2>/dev/null | wc -l)
  n_pub=$(find "$pub/$d" -type f 2>/dev/null | wc -l)
  if [ "$n_src" -gt 0 ] && [ "$n_src" = "$n_pub" ] && [ -s "$pub/$d/manifest.json" ]; then
    pass "(k1) vendor/public/$d: $n_pub files, as upstream/built/$src"
  else fail "(k1) vendor/public/$d: $n_pub files, upstream/built/$src: $n_src (manifest.json: $([ -s "$pub/$d/manifest.json" ] && echo yes || echo no))"; fi
done
boot=$(grep -A1 '"src/_boot_.ts": {' "$pub/vite/manifest.json" 2>/dev/null | sed -n 's/.*"file": *"\([^"]*\)".*/\1/p')
if [ -n "$boot" ] && [ -s "$pub/vite/$boot" ]; then pass "(k2) the boot loader's entry vendor/public/vite/$boot exists"
else fail "(k2) the boot loader's entry ('$boot', src/_boot_.ts in the manifest) is missing in vendor/public/vite"; fi

# (g) second run is a no-op
for m in 'build-upstream: up to date' 'valkey: up to date'; do
  if grep -q "^$m" "$work/install-2.log"; then pass "(g) run 2 printed '$m'"; else fail "(g) run 2 did not print '$m'"; fi
done
if [ "$secs" -lt 30 ]; then pass "(g) run 2 took $secs s (< 30 s)"; else fail "(g) run 2 took $secs s (>= 30 s)"; fi

# (h) global git config untouched
git config --global --list > "$work/gitconfig-after" 2>/dev/null || true
if cmp -s "$work/gitconfig-before" "$work/gitconfig-after"; then pass "(h) global git config unchanged ($(wc -l < "$work/gitconfig-after") lines)"
else fail "(h) global git config changed:"; diff "$work/gitconfig-before" "$work/gitconfig-after" || true; fi

# (i) the install left the clone's tracked files alone
st=$(git -C "$x" status --porcelain --ignore-submodules=dirty)
if [ -z "$st" ]; then pass "(i) clone has no changes outside upstream/"; else fail "(i) clone changed:"; echo "$st"; fi

# (j) acdev build
if (cd "$x" && acdev build) > "$work/acdev-build.log" 2>&1; then pass "(j) acdev build: $(tail -n 1 "$work/acdev-build.log")"
else fail "(j) acdev build failed:"; tail -n 20 "$work/acdev-build.log"; fi
# (k3) the package carries vendor/public as its web files
n_web=$(find "$x/.acde/web" -type f 2>/dev/null | wc -l)
n_pubs=$(find "$pub" -type f 2>/dev/null | wc -l)
if [ "$n_pubs" -gt 0 ] && [ "$n_web" -ge "$n_pubs" ] && [ -s "$x/.acde/web/vite/manifest.json" ]; then
  pass "(k3) package web/: $n_web files (vendor/public: $n_pubs)"
else fail "(k3) package web/: $n_web files, vendor/public: $n_pubs"; fi

echo "shipped sizes: upstream/built $(du -sh "$u/built" 2>/dev/null | cut -f1), backend/built $(du -sh "$be/built" 2>/dev/null | cut -f1), upstream node_modules $(du -sh "$u/node_modules" 2>/dev/null | cut -f1), postgres native $(du -sh "$pg/.." 2>/dev/null | cut -f1), valkey-server $(du -sh "$vk" 2>/dev/null | cut -f1)"

if [ $fails = 0 ]; then echo "test-build: PASS"; else echo "test-build: FAIL ($fails)"; exit 1; fi
