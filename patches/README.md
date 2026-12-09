# patches/

Changes to the original project in `upstream/`. The submodule stays pinned to the release commit; these patches are
applied to its working tree at build time (`scripts/patches.sh apply`). The original source is never edited in place.

Rules:

- One patch, one change. Every patch is listed in the README's 「改了什么」 section with what it changes and why.
- File names are `NNNN-short-topic.patch` (`0002-re2-shim.patch`): the number is the order they are
  applied in.
- Patches are made with `git format-patch -N`, so each carries its own message explaining the change and a
  "Regression check:" paragraph saying how to see that it still works.
- Patches build on each other: 0001 adds `bun.lock` (the Bun migration of `pnpm-lock.yaml`), and a later patch that
  changes dependencies also updates `bun.lock` (`bun install --lockfile-only` in `upstream/`, in the same commit). So
  `scripts/patches.sh check` tries each patch on top of the ones before it, not alone against the pinned commit.

Making or updating a patch:

```sh
scripts/patches.sh reset                  # clean tree at the pinned commit
cd upstream
base=$(git rev-parse HEAD)
git switch -c dopame
git am ../patches/*.patch                 # the current patches, one commit each (skip if there are none yet)
# edit, then commit just this change (or git rebase -i "$base" to amend an older one)
git commit -am "Short topic: what and why"
rm -f ../patches/*.patch
git format-patch -N "$base" -o ../patches # regenerates 0001-…, 0002-…, in order; -N: every header [PATCH]
# rename the new files to NNNN-short-topic.patch (format-patch names them after the subject)
git switch --detach "$base" && git branch -D dopame
cd .. && scripts/patches.sh check
```
