/* Buen Info service worker.
 *
 * Stamped code and styles come straight from the installed build.
 * Pages and schedules go to the network first, so a deploy is
 * picked up on the next launch and the app still opens offline with the
 * last-seen programme. Posters: cache first, they never change for a
 * given URL. Live DX and bridge calls are never cached.
 *
 * Behind the sign-in gate on t3lluz.com: the sign-in page (marked with an
 * X-Cinema-Gate header), /login and the admin page are never stored as
 * the app, and a 401 from the gate is passed through so the page can go
 * back to the sign-in screen.
 *
 * Every `?v=dev` below (and in index.html and js/*.js) is replaced with
 * the build (the last commit that changed the app) on deploy by
 * scripts/stamp-version.mjs, so a new version always lands as a fresh
 * cache instead of a stale one.
 */
const CACHE = "cinema-info-vdev";
/** The build this worker serves: the token the page reads off its own script URL. */
const BUILD = CACHE.slice("cinema-info-v".length);
const PRECACHE = [
  "./css/styles.css?v=dev",
  "./css/kulturhus.css?v=dev",
  "./css/culture-sheet.css?v=dev",
  "./js/app.js?v=dev",
  "./js/kulturhus.js?v=dev",
  "./js/core.js?v=dev",
  "./js/i18n.js?v=dev",
  "./js/data.js?v=dev",
  "./js/ui.js?v=dev",
  "./js/seats.js?v=dev",
  "./js/day.js?v=dev",
  "./js/day-strip.js?v=dev",
  "./js/shell.js?v=dev",
  "./js/movies.js?v=dev",
  "./js/stats.js?v=dev",
  "./js/settings.js?v=dev",
  "./js/sheet.js?v=dev",
  "./js/culture-program.js?v=dev",
  "./js/culture-views.js?v=dev",
  "./js/culture-sheet.js?v=dev",
  "./js/file-preview.js?v=dev",
  "./js/file-formats.js?v=dev",
  "./js/ripple.js?v=dev",
  "./js/live.js?v=dev",
  "./js/feedback.js?v=dev",
  "./js/account.js?v=dev",
  "./js/page-access.js?v=dev",
  "./js/releases.js?v=dev",
  "./assets/favicon.svg",
  "./assets/apple-touch-icon.png",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/maskable-192.png",
  "./assets/icons/maskable-512.png",
  "./manifest.webmanifest",
];

const STATIC = new Set(PRECACHE
  .filter(path => path.startsWith("./js/") || path.startsWith("./css/"))
  .map(path => new URL(path, self.location.href).href));

/** Hosts whose answers are live and must never come from a cache. */
const LIVE_HOSTS = ["api.dx.no", "public.dx.no", "login.dx.no", "app.dx.no"];

/** Posters are immutable per URL. Capped so the cache cannot grow forever. */
const POSTER_HOSTS = ["cdn.sanity.io", "m.media-amazon.com"];
const POSTER_CACHE = "cinema-info-posters";
const POSTER_MAX = 150;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        // The installed app may belong to a Kulturhus-only account.
        // Never prefetch a gated navigation, or a different venue's data.
        await Promise.all(PRECACHE.map(async (path) => {
          const res = await fetch(path);
          if (res.ok && !res.headers.has("X-Cinema-Gate")) await cache.put(path, res);
        }));
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith("cinema-info-v") && k !== CACHE).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

// The page asks which build took it over, so it can tell a worker that
// serves what it already runs from one that means it is out of date.
self.addEventListener("message", (event) => {
  if (event.data?.type === "build") event.ports[0]?.postMessage(BUILD);
});

async function trimPosters() {
  const cache = await caches.open(POSTER_CACHE);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - POSTER_MAX; i++) await cache.delete(keys[i]);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // The server's own API (live feed, bridge, feedback, sign-in) is never
  // cached, whether it is same-origin (t3lluz.com) or not (the dev server).
  if (url.pathname.includes("/api/")) return;
  // A Kulturhus navigation must never replace the offline Kino shell.
  if (/\/kulturhus(?:\/|$)|\/data\/kulturhus\.json$/i.test(url.pathname)) return;

  // The sign-in page and the admin page (which has its own worker) are
  // never the app: straight to the network.
  if (url.origin === self.location.origin && /\/(login|admin)(\/|$)/i.test(url.pathname)) return;

  if (
    LIVE_HOSTS.includes(url.hostname) ||
    url.hostname.endsWith(".supabase.co") ||
    url.hostname.endsWith(".ts.net") ||
    url.hostname.endsWith(".deno.dev")
  ) {
    return;
  }

  // Posters: Buen's CDN, IMDb's, and the deploy's same-origin copies for
  // the ripple (posters/). Never in the app cache: with snapshot refreshes
  // keeping the build, that cache lives for weeks and would only grow.
  const sameOriginPoster = url.origin === self.location.origin && url.pathname.includes("/posters/");
  if (sameOriginPoster || POSTER_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(POSTER_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        // Opaque (no-cors) responses are fine to keep for <img>.
        if (res.ok || res.type === "opaque") {
          cache.put(req, res.clone()).then(trimPosters);
        }
        return res;
      })
    );
    return;
  }

  if (url.origin === self.location.origin) {
    // Only exact, immutable filenames from this build. A new page can
    // arrive before its worker, so a different stamp must go to the network.
    if (BUILD !== "dev" && STATIC.has(url.href)) {
      event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(req)) || fetch(req)));
      return;
    }
    const isProgram = url.pathname.endsWith("/data/program.json");
    const key = req;
    // A navigation (launching the installed app) always resolves to the
    // shell, whatever query string a shortcut put on it.
    const isNav = req.mode === "navigate";
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          // The gate answered instead of the app: show it, keep nothing.
          if (res.headers.get("X-Cinema-Gate") || res.status === 401 || res.status === 403 || res.redirected) return res;
          // Never let an error page overwrite the last good copy.
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(isNav ? "./index.html" : key, copy));
            return res;
          }
          return (await caches.match(key, { ignoreSearch: isProgram })) || res;
        })
        .catch(async () => {
          if (isNav) return (await caches.match("./index.html")) || (await caches.match("./"));
          return caches.match(key, { ignoreSearch: isProgram });
        })
    );
  }
});
