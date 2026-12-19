# Shared by update.sh and refresh-program.sh. Sourced, not run.

# Park what the deploy checkout holds that origin/main does not, so the
# reset that follows never drops it silently. Uncommitted changes go to a
# stash, local commits to backup/deploy-<time>. Both are recoverable with
# git; nothing is deleted.
keep_local_work() {
  local repo=$1 target=$2 tag
  tag=$(date -u +%Y%m%dT%H%M%SZ)
  if [[ -n "$(git -C "$repo" status --porcelain)" ]]; then
    git -C "$repo" stash push --include-untracked --quiet -m "deploy-$tag"
    echo "kept uncommitted changes in stash deploy-$tag"
  fi
  if [[ -n "$(git -C "$repo" rev-list "$target..HEAD")" ]]; then
    git -C "$repo" branch --force "backup/deploy-$tag" HEAD
    echo "kept local commits on backup/deploy-$tag"
  fi
}
