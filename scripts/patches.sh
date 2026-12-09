#!/bin/sh
# Apply the patches in patches/ to the upstream/ submodule, or undo them.
#
#   scripts/patches.sh apply    apply every patches/*.patch in file-name order (skips the ones already applied)
#   scripts/patches.sh check    say for each patch whether it is applied, applies cleanly (on top of the patches
#                               before it), or conflicts
#   scripts/patches.sh reset    put upstream/ back to the pinned commit (tracked files only; ignored files such as
#                               node_modules/ are kept)
#
# The submodule commit never changes: patches are applied to the working tree at build time, not committed into
# upstream/.
#
# Patches build on each other (0002 changes the bun.lock that 0001 creates), so a patch cannot be checked on its own
# against the pinned commit. Both commands work on throw-away git indexes instead: a snapshot of the working tree
# tells how many patches (a prefix of the series) are applied, and the rest are tried one after another on top of it.
# The working tree is only touched by apply and reset.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
up="$root/upstream"
cmd=${1:-apply}

if [ ! -e "$up/.git" ]; then
  echo "upstream/ is empty: run git submodule update --init" >&2
  exit 1
fi

# The series, in file-name order, as patch_1 .. patch_N (N = $n). The glob expands to one word per file, whatever
# characters the path holds (no command substitution, no word splitting).
n=0
for p in "$root"/patches/*.patch; do
  [ -e "$p" ] || continue
  n=$((n + 1))
  eval "patch_$n=\$p"
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# $tmp/tree: index holding the working tree (tracked + untracked, ignored files excluded).
snapshot() {
  GIT_INDEX_FILE="$tmp/tree" git -C "$up" read-tree HEAD
  GIT_INDEX_FILE="$tmp/tree" git -C "$up" add -A
}

# applied_count: the largest k such that patches 1..k are applied in the working tree (taking them back off the
# snapshot, last first, succeeds). Other local edits are tolerated, as long as they leave the patched lines alone.
applied_count() {
  k=$n
  while [ "$k" -gt 0 ]; do
    cp "$tmp/tree" "$tmp/try"
    i=$k ok=1
    while [ "$i" -gt 0 ]; do
      eval "p=\$patch_$i"
      GIT_INDEX_FILE="$tmp/try" git -C "$up" apply --cached --reverse "$p" 2>/dev/null || { ok=0; break; }
      i=$((i - 1))
    done
    if [ $ok = 1 ]; then
      echo "$k"
      return
    fi
    k=$((k - 1))
  done
  echo 0
}

case "$cmd" in
  apply)
    snapshot
    done_n=$(applied_count)
    i=0
    while [ $i -lt $n ]; do
      i=$((i + 1))
      eval "p=\$patch_$i"
      name=$(basename "$p")
      if [ $i -le "$done_n" ]; then
        echo "already applied  $name"
      else
        git -C "$up" apply --whitespace=nowarn "$p"
        echo "applied          $name"
      fi
    done
    ;;
  check)
    snapshot
    done_n=$(applied_count)
    status=0
    i=0
    while [ $i -lt $n ]; do
      i=$((i + 1))
      eval "p=\$patch_$i"
      name=$(basename "$p")
      if [ $i -le "$done_n" ]; then
        echo "applied          $name"
      elif GIT_INDEX_FILE="$tmp/tree" git -C "$up" apply --cached "$p" 2>/dev/null; then
        echo "applies cleanly  $name"
      else
        echo "CONFLICT         $name"
        status=1
      fi
    done
    exit $status
    ;;
  reset)
    git -C "$up" checkout -- .
    git -C "$up" clean -fdq
    echo "upstream/ is back at $(git -C "$up" rev-parse --short HEAD)"
    ;;
  *)
    echo "usage: $0 apply|check|reset" >&2
    exit 2
    ;;
esac
