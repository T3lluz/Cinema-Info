# Cinema Info

Mobile-friendly PWA showing the Buen kino schedule. See `README.md` for the
full product description and data model.

## Cursor Cloud specific instructions

### What this is

- A **static, dependency-free** vanilla-JS PWA under `public/`: `index.html`,
  ES modules in `js/` (`app.js` entry, `core`, `data`, `ui`, `day`, `movies`,
  `stats`, `settings`, `sheet`, `seats`, `i18n`), `css/styles.css`, `sw.js`,
  plus `data/program.json` (a committed
  snapshot the app reads at runtime via `./data/program.json`). There is **no
  `package.json`, no build step, and no npm install** for the app itself.
- Node scripts in `scripts/` use only Node built-ins (`node:fs`, global
  `fetch`), except `build-icons.mjs` which needs `sharp` (only for regenerating
  the committed PWA icons — not needed to run the app).
- `supabase/functions/dx-web-login/index.ts` and `omdb-lookup/index.ts` are
  Deno request handlers (`export handler`) for seat maps / check-ins and film
  lookups. Credentials never ship in the static site.
- `server/` is the Deno server on t3lluz.com (`server/main.ts`): it serves
  the app at `/CinemaInfo/`, mounts both handlers under `/CinemaInfo/api`,
  prefetches live DX figures (`server/live.ts`, read by `public/js/live.js`
  through `/api/live`), keeps the sign-in gate (`server/access.ts`,
  `server/gate.html`: accounts Fredde lets in, the tailnet goes straight
  through) and serves the tailnet-only admin page at `/CinemaInfo/admin/`
  (`server/admin.html`: requests, people, invites, push and mail alerts,
  staff feedback). Typecheck with `deno check server/main.ts`.
  Deployment: `deploy/server/README.md`.

### Running the app (primary dev workflow)

- Serve `public/` as static files, exactly as `README.md` documents:
  `node scripts/dev-server.mjs`, then open `http://127.0.0.1:8080/`.
  That process stays up and reloads the tab when files under `public/`
  change. `python3 -m http.server 8080 --directory public` is the
  no-reload fallback.
- The app works fully offline of any backend because `public/data/program.json`
  is committed; sold counts try to live-update from the DX/eBillett API but the
  schedule renders from the snapshot regardless.
- No lint/test/build tooling is configured in this repo — there is nothing to
  lint or unit-test. "Building" the app is just serving `public/`.
- Do not open localhost or drive the browser to verify UI. The maintainer
  tests on the local server and replies with feedback.

### Refreshing / debugging data (optional, network-dependent)

- `node scripts/fetch-data.mjs` rewrites `public/data/program.json` from Buen's
  API + DX/eBillett. It needs outbound network to `buenkino.no` and `api.dx.no`
  (both reachable from the cloud VM). Restore the committed snapshot afterward
  (`git checkout -- public/data/program.json`) if you only ran it to test.
- `DX_EMAIL=… DX_PASSWORD=… node scripts/dx-session.mjs <path>` is for
  shell debugging against `app.dx.no`. The PWA itself needs no per-user
  DX login — see `.cursor/skills/dx-account/SKILL.md`.

### Publishing (t3lluz.com)

- Production URL: `https://t3lluz.com/CinemaInfo/`, and nowhere else. A
  one-minute poller on the server (`deploy/server/update.sh`) publishes
  `main`: it stages `public/`, stamps it and swaps it in.
- The old GitHub Pages address only forwards to t3lluz.com. It serves
  `deploy/pages-redirect/` through `.github/workflows/deploy-pages.yml`,
  which runs only when that folder changes. Do not publish the app there.
- Every deploy stamps a cache-bust token into `index.html`, `sw.js` and
  every `js/*.js` import (`?v=dev` placeholders) via
  `scripts/stamp-version.mjs`. The token is the last commit that changed
  `public/` outside `public/data/` (or the stamp script or `update.sh`,
  which shape what is served), so snapshot refreshes keep it and no
  phone reloads for them. Do not hand-edit `?v=` or `cinema-info-v…`.
  Local `public/` placeholders are enough for the local server.
- Phones apply a new build on their own (see "Updates" in README.md); there
  is no update prompt. Do not add one back.
- The version people see (Settings → Version, e.g. `2.4.0 (a1b2c3d)`) is
  `APP_RELEASE` in `public/js/core.js` plus that build token. Bump
  `APP_RELEASE` with every change that ships: patch for fixes, minor for
  features. Snapshot-only deploys keep both.
