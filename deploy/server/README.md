# Buen Info on t3lluz.com

The production app runs at **https://t3lluz.com/CinemaInfo/**.
The server behind it lives on t3lluserver next to the rest of t3lluz.com.
The old GitHub Pages address only forwards here (`deploy/pages-redirect/`).

```
                 Cloudflare tunnel                 tailnet (Caddy)
 public ──────── t3lluz.com/CinemaInfo* ─┐   ┌── t3lluz.com/CinemaInfo*  ── Fredde's devices
   (sign in first; /admin is a 404)      ▼   ▼   feedback.t3lluz.com → /CinemaInfo/admin/
 dev server ──── /CinemaInfo/api/* ──► cinema-info (Deno, server/main.ts)
                                         :8080  app, sign-in gate, admin, API
                                         :8081  old hub address, forwards to /admin/
                                          │ data/outbox/*.json
                                          ▼
                          cinema-info-mail.path → send-mail.sh → Gmail via Hermes
```

## Page access and private previews

Kino stays at the root and Kulturhus lives under `kulturhus/`. Existing
accounts and invites keep Kino. The admin page handles requests for both
venues. The server remembers which snapshot listed each DX event in
`DATA_DIR/event-pages.json`. Unknown event IDs grant no access.

The Kulturhus calendar reads non-film DX entries on demand, including drafts
and room bookings. The server shares each result for 90 seconds. The client
requests maps only for the selected performance. The calendar and attachment
responses use private, no-store caching.

For a private preview, run a separate Deno process with `TAILNET_PREVIEW_IP`
set to the host's Tailscale IPv4 address and `PUBLIC_ORIGIN` set to the
matching HTTPS origin including the port. Use a separate stamped `SITE_DIR`
and a private `DATA_DIR` with `tail.crt` and `tail.key`. Only that interface
listens. The preview skips the old feedback listener and checks the peer
and origin. Signing in there applies the test account's grants. Signed-out
tailnet visitors see both pages. Set `TAILNET_LOGIN=1` to require accounts
on the tailnet too. Admin remains tailnet-only.

## What the server does

- **Serves the app** under `/CinemaInfo/`, built from `main` by `update.sh`
  (stamped build token, mirrored posters).
- **Prefetches everything live** (`server/live.ts`). It reads DX on
  everyone's behalf, on the same windows the app uses:

  | | How often |
  | --- | --- |
  | Seat charts and check-ins, doors open | every 6 s |
  | Seat charts, today | every minute |
  | Seat charts, next two days / next two weeks | 3 min / 10 min |
  | Sold counts, within 4 h of the doors | every 6 s |
  | Sold counts, rest of the programme | every 2 min |
  | Check-in history for past showings | once, in the background |

  The app collects all of it for today and the day on screen in one GET,
  `/CinemaInfo/api/live`, answered from memory (with an ETag, so an
  unchanged answer is a 304). Whatever it covers is stamped as just read,
  so the app's own per-showing reads only go out for what it left out. If
  the server does not answer, the app waits 30 s and reads DX itself.
- **Runs the DX bridge** (`supabase/functions/dx-web-login`) in-process at
  `/CinemaInfo/api/dx`. `seats` and `scanned` answer from the prefetch
  cache when it is fresh enough. The shared DX session is never handed to
  browsers any more.
- **Runs film lookups** (`supabase/functions/omdb-lookup`) at
  `/CinemaInfo/api/omdb`.
- **Takes feedback** at `/CinemaInfo/api/feedback` (20 notes per address
  per 10 minutes; the box office shares one) and stores it in `data/feedback.json`.
- **Keeps the gate** (`server/access.ts`). See below.
- **Serves the admin page** at `/CinemaInfo/admin/` to the tailnet only:
  requests, people, invites, alerts and feedback. `feedback.t3lluz.com`
  (the admin port) forwards there.

## The gate

Who counts as the tailnet: a request that comes from Caddy's container
(`ts-proxy`, looked up through Docker's DNS every minute) with a tailnet
address (100.64.0.0/10, fd7a:115c:a1e0::/48) as the last
`X-Forwarded-For` hop, and no Cloudflare header on it. Everything from
the tunnel is the public. The tailnet goes straight through, the dev
server's API calls included.

Everyone else needs an account Fredde has approved:

| Request without one | Gets |
| --- | --- |
| a page (`Sec-Fetch-Mode: navigate`) | `server/gate.html`, as a 200 with `X-Cinema-Gate: page`, so an installed app's old service worker shows it instead of its cached app |
| anything else | 401 JSON with `X-Cinema-Gate: signed-out` / `waiting` / `denied` / `revoked`; the app reloads on it (`checkGate` in `core.js`) |
| `sw.js`, `manifest.webmanifest`, `assets/*`, `/login`, `/api/access/*`, `/api/health` | always served (health says only `{ok:true}` to the public) |
| `/admin*` | 404 |

`data/access.json` (mode 600) holds the accounts (PBKDF2-SHA256, 600 000
rounds), sessions (only the SHA-256 of each cookie), invites, reset links,
push subscriptions and the mail switch. The cookie is `ci_session`,
`Path=/CinemaInfo`, HttpOnly, Secure, SameSite=Lax. Writes from the
sign-in page need `X-Cinema: 1` and from the admin page
`X-Cinema-Admin: 1`, and both refuse `Sec-Fetch-Site: cross-site`, so
another site can't post to them through a tailnet browser. Logins are
limited to 20 tries per address per 10 minutes and 10 per username per 15
minutes; new accounts to 6 per address per hour, and at most 40 waiting.

## Telling Fredde

A new request (or an invite being used) goes out two ways at once:

- **Web Push** to every device that pressed *Turn on* under Alerts on the
  admin page, encrypted on the server (`server/webpush.ts`, RFC 8291 and
  8292, WebCrypto only). The VAPID key is `data/vapid.json`; deleting it
  means turning push on again on each device. Dead subscriptions are
  dropped when the push service says so. New feedback pushes too.
- **Mail**: the server writes `data/outbox/<id>.json`. The systemd path
  unit `cinema-info-mail.path` starts `send-mail.sh` the moment a file
  lands, which sends it from Fredde's Gmail through the Hermes container
  (`google_api.py gmail send`) to `NOTIFY_EMAIL` in `.env`. Three failed
  tries move the file to `data/outbox-failed/`.

Install the mail units once (they follow the repo checkout after that):

```bash
cp ~/docker/cinema-info/repo/deploy/server/systemd/cinema-info-mail.{path,service} ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now cinema-info-mail.path
journalctl --user -u cinema-info-mail -n 20 --no-pager   # what was sent
```

## Layout on the server

| | |
| --- | --- |
| `~/docker/cinema-info/repo` | deploy checkout of `main` (do not work in it) |
| `~/docker/cinema-info/build/current` | the live site, a symlink to `site-<sha>` |
| `~/docker/cinema-info/data` | `access.json` (accounts), `vapid.json`, `outbox/`, `feedback.json`, `live-cache.json` (hall layouts, final check-ins) |
| `~/docker/cinema-info/.env` | `DX_EMAIL`, `DX_PASSWORD`, `OMDB_API_KEY`, `TUNNEL_TOKEN`, `NOTIFY_EMAIL` (mode 600) |
| `~/docker/caddy` | Caddy routes `/CinemaInfo` and `feedback.`, plus the `split-dns` responder |
| `~/.config/systemd/user/cinema-info-deploy.{service,timer}` | the deploy poller |
| `~/.config/systemd/user/cinema-info-mail.{path,service}` | mails Fredde what the server queues |

## Deploying

Merge to `main`. Within a minute `cinema-info-deploy.timer` notices, and
`update.sh` resets the checkout, builds the site into a new directory,
and swaps the `current` symlink. Server code changes (`server/`,
`supabase/functions/`) restart the container. The bot's snapshot commits
deploy the same way, but keep the build token, so open apps pick up the
new programme on their own two-minute re-read instead of reloading.

```bash
journalctl --user -u cinema-info-deploy -n 20 --no-pager   # what deployed
~/docker/cinema-info/repo/deploy/server/update.sh --force  # rebuild now
docker logs -f cinema-info                                 # the server
curl -s https://t3lluz.com/CinemaInfo/api/health           # prefetch state
```

## The public URL

Public DNS for `t3lluz.com` used to point at the proxy's tailnet address,
so nothing on it was reachable from outside. Making `/CinemaInfo` public
without exposing the dashboard takes two halves:

1. **Tailnet devices answer t3lluz.com themselves.** The `split-dns`
   container in `~/docker/caddy` answers every `t3lluz.com` name with
   `100.70.193.66`, and a Tailscale split-DNS entry sends tailnet
   devices to it. For them nothing changes, whatever public DNS says.
2. **Public DNS for the apex points at a Cloudflare tunnel**, whose only
   route is `t3lluz.com/CinemaInfo*` to `cinema-info:8080` (with
   `/CinemaInfo/admin*` answered 404 by Cloudflare). Every other
   path on the apex gets a 404 from Cloudflare and never reaches this
   box. `*.t3lluz.com` keeps its tailnet-only record.

`go-public.sh` does the second half, and refuses to start until the first
is in place. It needs a Cloudflare token that can edit tunnels; the DNS
token Caddy uses gains that with one extra permission (Account,
Cloudflare Tunnel, Edit). `go-public.sh --rollback` undoes the DNS change.

## Retired: the Funnel bridge

`deploy/deno/README.md` describes the previous setup, two `systemd --user`
Deno services behind Tailscale Funnel. Funnel is off for that node, so
the bridge only answered on the tailnet and staff off it got no seat
maps. The server
above replaces it. Once this release is live nothing calls the
old services any more, and they can go:
`systemctl --user disable --now cinema-dx cinema-omdb`.
