#!/usr/bin/env bash
# Send the mails the Cinema Info server queued in data/outbox: someone
# asked to get in, someone used an invite, a test from the admin page.
#
# The server can't send mail itself. It writes one JSON file per mail
# ({"subject": ..., "text": ...}) and cinema-info-mail.path starts this
# the moment one lands. Each goes out from Fredde's Gmail through the
# Hermes container's Google Workspace login, to NOTIFY_EMAIL in
# ~/docker/cinema-info/.env. Sent mails are deleted. One that fails three
# times moves to data/outbox-failed/ so the path unit doesn't spin on it.
set -euo pipefail

main() {
  local home="${CINEMA_HOME:-$HOME/docker/cinema-info}"
  local outbox="$home/data/outbox" failed="$home/data/outbox-failed"
  local api=/opt/hermes/skills/productivity/google-workspace/scripts/google_api.py
  local to=""
  if [[ -f "$home/.env" ]]; then
    to=$(sed -n 's/^NOTIFY_EMAIL=//p' "$home/.env" | tail -1 | tr -d '"'"'"'')
  fi
  mkdir -p "$failed"

  shopt -s nullglob
  local file subject text try sent
  for file in "$outbox"/*.json; do
    if [[ -z "$to" ]]; then
      echo "no NOTIFY_EMAIL in $home/.env; keeping $(basename "$file") in outbox-failed"
      mv "$file" "$failed/"
      continue
    fi
    subject=$(jq -r '.subject // "Cinema Info"' "$file" 2>/dev/null) || subject=""
    text=$(jq -r '.text // ""' "$file" 2>/dev/null) || text=""
    if [[ -z "$subject" ]]; then
      echo "unreadable: $(basename "$file")"
      mv "$file" "$failed/"
      continue
    fi
    sent=""
    for try in 1 2 3; do
      if docker exec hermes python3 "$api" gmail send \
        --to "$to" --from "\"Cinema Info\" <$to>" \
        --subject "$subject" --body "$text" >/dev/null 2>"$home/.mail-error"; then
        sent=1
        break
      fi
      sleep $((try * 5))
    done
    if [[ -n "$sent" ]]; then
      rm -f "$file"
      echo "sent: $subject"
    else
      echo "failed: $subject ($(tail -c 300 "$home/.mail-error" | tr '\n' ' '))"
      mv "$file" "$failed/"
    fi
  done
  rm -f "$home/.mail-error"
}

main "$@"
