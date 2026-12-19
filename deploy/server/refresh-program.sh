#!/usr/bin/env bash
# Refresh the programme snapshot now, commit it to main and push. The deploy
# timer publishes it within a minute.
#
# Run it by hand when a show changes and the nightly or midday refresh is too
# late. Do not run fetch-data.mjs in the deploy checkout and commit there: the
# deploy resets that checkout, and the commit is lost.
#
# It takes the same lock as update.sh, so the two never run at once. If the
# push is rejected because main moved, it starts over from origin/main and
# fetches again. The snapshot is derived data, so it is rebuilt, not merged.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

main() {
  local home="${CINEMA_HOME:-$HOME/docker/cinema-info}"
  local repo="$home/repo" branch=main
  local attempt sha

  cd "$home"
  exec 9>"$home/.deploy.lock"
  flock 9

  git -C "$repo" fetch --quiet origin "$branch"
  keep_local_work "$repo" "origin/$branch"

  for attempt in 1 2 3; do
    git -C "$repo" checkout --quiet --force -B "$branch" "origin/$branch"
    (cd "$repo" && node scripts/fetch-data.mjs)
    # As in the scheduled workflow: a kulturhus outage must not hold back
    # the cinema snapshot. The old kulturhus.json stays.
    (cd "$repo" && node scripts/fetch-kulturhus.mjs) ||
      echo "kulturhus fetch failed; keeping the old kulturhus.json"

    # --porcelain also sees kulturhus.json before it is first tracked.
    if [[ -z "$(git -C "$repo" status --porcelain -- public/data/program.json public/data/kulturhus.json)" ]]; then
      echo "no programme changes on origin/$branch"
      exit 0
    fi

    git -C "$repo" add public/data/program.json public/data/kulturhus.json
    git -C "$repo" \
      -c user.name="twolluz refresh" \
      -c user.email="refresh@twolluz.localhost" \
      commit --quiet -m "Refresh program snapshot"
    sha=$(git -C "$repo" rev-parse --short HEAD)

    if git -C "$repo" push --quiet origin "HEAD:$branch"; then
      echo "pushed $sha to $branch; cinema-info-deploy publishes it within a minute"
      exit 0
    fi
    echo "push rejected (attempt $attempt); starting over from origin/$branch"
  done
  echo "giving up after 3 rejected pushes" >&2
  exit 1
}

main "$@"
