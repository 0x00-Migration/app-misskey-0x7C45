#!/bin/sh
# Download, verify and build Valkey (the Redis-compatible server Misskey's queues and caches use) into
# vendor/valkey/bin/valkey-server. Run by the root package.json "postinstall", before build-upstream.sh.
#
# Source: the pinned release tarball below (GitHub archive of tag $version), checked against its sha256. Built with the
# system C compiler (gcc/make; present on the ubuntu-24.04 runner): no TLS, no systemd, so the binary needs only libc
# and libm. Its glibc requirement is the build host's.
#
# vendor/valkey/.stamp holds the hash of the inputs (version, sha256, this script); when it matches and the binary is
# there, nothing is done.
# VALKEY_SRC_TARBALL=<file>   use this local tarball instead of downloading (still checked against the sha256)
# MISSKEY_SKIP_VALKEY_BUILD=1 skips everything.
set -eu

version=9.0.8
sha=bd14f6fb0ee8d5c0e7e78073ef9cb24168bddebbe1b0fbf057e1b8d4f342b585
url="https://codeload.github.com/valkey-io/valkey/tar.gz/refs/tags/$version"
alt_url="https://github.com/valkey-io/valkey/archive/refs/tags/$version.tar.gz"

if [ "${MISSKEY_SKIP_VALKEY_BUILD:-0}" = 1 ]; then
  echo "valkey: skipped (MISSKEY_SKIP_VALKEY_BUILD=1)"
  exit 0
fi

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
out="$root/vendor/valkey"
bin="$out/bin/valkey-server"
stamp="$out/.stamp"

log() { echo "valkey: $*"; }
die() { echo "valkey: ERROR: $*" >&2; exit 1; }
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

want=$( (echo "$version $sha"; cat "$root/scripts/valkey.sh") | if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] && [ -x "$bin" ]; then
  log "up to date ($("$bin" --version | cut -d' ' -f1-3))"
  exit 0
fi

for tool in make cc; do command -v $tool >/dev/null 2>&1 || die "$tool not found: building Valkey needs a C toolchain (gcc, make)"; done

start=$(date +%s)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tarball="$work/valkey-$version.tar.gz"

download() { # download <url> <file>: curl if present, else Bun's fetch
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 30 --max-time 600 -o "$2" "$1"
  else
    bun -e 'const r = await fetch(process.argv[1]); if (!r.ok) throw new Error(`HTTP ${r.status}`); await Bun.write(process.argv[2], r);' "$1" "$2"
  fi
}

if [ -n "${VALKEY_SRC_TARBALL:-}" ]; then
  cp "$VALKEY_SRC_TARBALL" "$tarball"
else
  n=1
  while :; do
    if [ $((n % 2)) = 1 ]; then u=$url; else u=$alt_url; fi # the same archive, two GitHub hosts
    if download "$u" "$tarball" && [ "$(sha256 "$tarball")" = "$sha" ]; then break; fi
    [ $n -ge 6 ] && die "could not download a tarball with sha256 $sha"
    log "download attempt $n ($u) failed; retrying in $((n * 5)) s"
    sleep $((n * 5))
    n=$((n + 1))
  done
fi
got=$(sha256 "$tarball")
[ "$got" = "$sha" ] || die "sha256 mismatch for valkey $version: got $got, expected $sha"

log "building valkey $version"
tar -xzf "$tarball" -C "$work"
src="$work/valkey-$version"
[ -f "$src/Makefile" ] || die "unexpected tarball layout (no valkey-$version/Makefile)"
jobs=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
make -C "$src" -j"$jobs" BUILD_TLS=no USE_SYSTEMD=no > "$work/make.log" 2>&1 || {
  tail -n 40 "$work/make.log" >&2
  die "make failed"
}

rm -rf "$out"
mkdir -p "$out/bin"
cp "$src/src/valkey-server" "$bin"
if command -v strip >/dev/null 2>&1; then strip "$bin"; fi
cp "$src/COPYING" "$out/COPYING" 2>/dev/null || true
"$bin" --version >/dev/null || die "the built valkey-server does not run"
echo "$want" > "$stamp"
log "built $("$bin" --version | cut -d' ' -f1-3) in $(($(date +%s) - start)) s ($(du -h "$bin" | cut -f1))"
