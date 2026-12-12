/**
 * Buen Info on t3lluz.com.
 *
 * One Deno process, two listeners:
 *
 *   PORT (8080)        t3lluz.com/CinemaInfo, both through the Cloudflare
 *                      tunnel (the public) and through Caddy on the
 *                      tailnet (Fredde's devices):
 *                        /CinemaInfo/            Buen Kino, behind the gate
 *                        /CinemaInfo/kulturhus/  Buen Kulturhus, same gate
 *                        /CinemaInfo/login       sign in, make an account,
 *                                                wait to be let in
 *                        /CinemaInfo/admin/      requests, people, invites,
 *                                                notifications, feedback
 *                                                (tailnet only, else 404)
 *                        /CinemaInfo/api/access  the sign-in page's API
 *                        /CinemaInfo/api/live    everything live, prefetched
 *                        /CinemaInfo/api/dx      the DX bridge, cached
 *                        /CinemaInfo/api/omdb    film lookups
 *                        /CinemaInfo/api/feedback  notes from staff
 *
 *   ADMIN_PORT (8081)  feedback.t3lluz.com, the old feedback hub. It now
 *                      sends the browser on to /CinemaInfo/admin/.
 *
 * The gate: the tailnet goes straight through. Anyone else needs an
 * account Fredde has let in (server/access.ts). Without one, opening a
 * page shows the sign-in page in its place (a 200, so an installed app's
 * old service worker shows it instead of its cached copy of the app) and
 * every other request gets a 401 marked X-Cinema-Gate. sw.js, the
 * manifest and the icons stay open, so installed apps keep updating.
 *
 * Pages: an account is let into Kino, Kulturhus or both (server/pages.ts).
 * A file, a DX event or a live figure of a page it lacks gets a 403 marked
 * X-Cinema-Page (no reload, unlike the gate's 401); opening that page shows
 * the sign-in page, which offers to ask for it. Kulturhus-only accounts
 * opening the Kino address are sent to /CinemaInfo/kulturhus/.
 *
 * TAILNET_LOGIN=1 makes the tailnet sign in like everyone else, to try the
 * gate from a preview. The admin page stays tailnet-only either way.
 *
 * The dev server (scripts/dev-server.mjs) calls the same /api routes
 * across origins; it works from the tailnet, where the gate is open.
 */
import { handler as omdbHandler } from "../supabase/functions/omdb-lookup/index.ts";
import {
  cachedScanned,
  cachedSeats,
  liveHealth,
  liveSnapshot,
  passThrough,
  startLive,
} from "./live.ts";
import {
  addFeedback,
  deleteFeedback,
  feedbackCounts,
  feedbackVersion,
  listFeedback,
  startFeedback,
  updateFeedback,
} from "./feedback.ts";
import {
  accessVersion,
  addPush,
  adminState,
  changePassword,
  decide,
  deviceOf,
  dropInvite,
  dropPush,
  findInvite,
  findReset,
  login,
  logout,
  makeInvite,
  normUsername,
  notify,
  publicUser,
  register,
  sessionCookie,
  setSettings,
  startAccess,
  testNotify,
  useReset,
  pagesOf,
  publicInvite,
  requestPagesFor,
  waitingCount,
  whoIs,
  type Where,
} from "./access.ts";
import {
  decideStatic,
  limitDxBody,
  limitLive,
  type Page,
  pagePath,
  PAGES,
  refreshEvents,
  startPages,
} from "./pages.ts";
import { cultureRoute } from "./kulturhus.ts";
import { startPush, vapidPublicKey } from "./webpush.ts";

const PORT = Number(Deno.env.get("PORT")) || 8080;
const ADMIN_PORT = Number(Deno.env.get("ADMIN_PORT")) || 8081;
const SITE_DIR = Deno.env.get("SITE_DIR") || "/build/current";
const DATA_DIR = Deno.env.get("DATA_DIR") || "/data";
const BASE = "/CinemaInfo";
const PUBLIC_ORIGIN = Deno.env.get("PUBLIC_ORIGIN") || "https://t3lluz.com";
const PREVIEW_IP = Deno.env.get("TAILNET_PREVIEW_IP");
const ADMIN_ALLOW = (Deno.env.get("ADMIN_ALLOW") || "172.30.0.,127.0.0.1")
  .split(",").map((s) => s.trim()).filter(Boolean);
/** Caddy's container: the one neighbour whose X-Forwarded-For is believed. */
const TAILNET_PROXY = Deno.env.get("TAILNET_PROXY") || "ts-proxy";
/** Preview switch: the tailnet signs in too. The admin page stays tailnet-only. */
function tailnetLogin() {
  return /^(1|true|yes|on)$/i.test(Deno.env.get("TAILNET_LOGIN") || "");
}
const GATE_HTML = new URL("./gate.html", import.meta.url);
const ADMIN_HTML = new URL("./admin.html", import.meta.url);
const ADMIN_SW = new URL("./admin-sw.js", import.meta.url);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, if-none-match",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "ETag",
  "Access-Control-Max-Age": "86400",
  // A tailnet device resolves t3lluz.com to a 100.x address, which Chrome
  // treats as a local network when another origin calls it.
  "Access-Control-Allow-Private-Network": "true",
};

const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

/** Pages of our own: no framing, no caching, nothing cross-site. */
const PAGE_HEADERS = {
  ...SECURITY,
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
};

function json(data: unknown, status = 200, extra: HeadersInit = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS,
      ...SECURITY,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extra,
    },
  });
}

/** JSON for our own pages only: no CORS, so other sites can't read it. */
function ownJson(data: unknown, status = 200, extra: HeadersInit = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...PAGE_HEADERS, "Content-Type": "application/json", ...extra },
  });
}

const notFound = () =>
  new Response("Not found", { status: 404, headers: { ...SECURITY, "Content-Type": "text/plain" } });

/* —— Who is asking ————————————————————————————————————————————————— */

/**
 * The tunnel sets CF-Connecting-IP (Cloudflare overwrites any a client
 * sends); Caddy sets X-Forwarded-For. Either way the socket itself is the
 * proxy, so the header is the only useful answer.
 */
function clientIp(req: Request, info: Deno.ServeHandlerInfo) {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const addr = info.remoteAddr as Deno.NetAddr;
  return addr?.hostname || "unknown";
}

const CLOUDFLARE = ["cf-ray", "cf-connecting-ip", "cf-ipcountry", "cf-visitor", "cdn-loop"];
let proxy = { at: 0, ips: new Set<string>() };

async function proxyIps() {
  if (Date.now() - proxy.at < 60_000) return proxy.ips;
  try {
    proxy = { at: Date.now(), ips: new Set(await Deno.resolveDns(TAILNET_PROXY, "A")) };
  } catch {
    // Docker's DNS hiccuped: keep what we had and ask again in a minute.
    proxy = { at: Date.now(), ips: proxy.ips };
  }
  return proxy.ips;
}

function tailnetAddr(addr: string) {
  const a = addr.trim().toLowerCase().replace(/^::ffff:/, "");
  const v4 = a.match(/^100\.(\d+)\.\d+\.\d+$/);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127;
  return a.startsWith("fd7a:115c:a1e0:");
}

/**
 * True for Fredde's devices: through Caddy (ts-proxy) from a tailnet
 * address, with nothing from Cloudflare on it. Also true inside the
 * container itself (the health check).
 */
async function isTailnet(req: Request, info: Deno.ServeHandlerInfo) {
  if (CLOUDFLARE.some((h) => req.headers.has(h))) return false;
  const peer = ((info.remoteAddr as Deno.NetAddr)?.hostname || "").replace(/^::ffff:/, "");
  const xff = req.headers.get("x-forwarded-for");
  if (PREVIEW_IP) return !xff && tailnetAddr(peer);
  if (peer === "127.0.0.1" || peer === "::1") return !xff;
  if (!xff || !(await proxyIps()).has(peer)) return false;
  return tailnetAddr(xff.split(",").pop() || "");
}

function where(req: Request): Where {
  return {
    country: (req.headers.get("cf-ipcountry") || "").slice(0, 2).toUpperCase().replace("XX", ""),
    device: deviceOf(req.headers.get("user-agent")),
  };
}

function secure(req: Request) {
  return req.url.startsWith("https://") || req.headers.get("x-forwarded-proto") === "https" ||
    (req.headers.get("cf-visitor") || "").includes("https");
}

type Who = Awaited<ReturnType<typeof whoIs>>;

/**
 * Who this is and what they may open. The tailnet sees every page without
 * an account, unless TAILNET_LOGIN is set.
 */
async function accessOf(req: Request, tailnet: boolean) {
  const who: Who = await whoIs(req.headers.get("cookie"));
  // On a private preview, signing in opts into that test account's grants.
  const bypass = tailnet && !tailnetLogin() && !(PREVIEW_IP && who);
  const pages: Page[] = bypass ? [...PAGES] : pagesOf(who?.user);
  return { tailnet, bypass, who, pages };
}

/**
 * Writes from our own pages carry a header a cross-site form can't add
 * without a preflight we never answer, and, where the browser says,
 * come from the same origin.
 */
function sameSite(req: Request, header: string) {
  if (req.headers.get(header) !== "1") return false;
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

/**
 * Fixed windows per key. Generous on purpose: every phone at the box
 * office shares one public address, and so do their feedback notes.
 */
const buckets = new Map<string, { until: number; n: number }>();
function limited(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now > b.until) {
    buckets.set(key, { until: now + windowMs, n: 1 });
    return false;
  }
  b.n++;
  return b.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.until) buckets.delete(k);
}, 60_000);

/* —— Static files —————————————————————————————————————————————————— */

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
};

/**
 * Same rules as the dashboard's Caddyfile: the shell, the service worker
 * and the programme always revalidate; stamped scripts and styles never
 * change under the same URL; icons and posters keep for a day. Anything
 * behind the gate is private to the browser that fetched it.
 */
function cacheControl(rel: string, url: URL, open: boolean) {
  const scope = open ? "public" : "private";
  const v = url.searchParams.get("v");
  if (/\.(js|css)$/.test(rel) && v && v !== "dev" && rel !== "sw.js") {
    return `${scope}, max-age=31536000, immutable`;
  }
  if (rel.startsWith("assets/") || rel.startsWith("posters/")) {
    return `${scope}, max-age=86400`;
  }
  // Everything else under a page (schedules, attachments) asks again every
  // time, so an account that loses the page stops getting it at once.
  return open ? "no-cache" : "private, no-cache";
}

/** Open to everyone: what an installed app needs to update itself and show its icon. */
function openFile(rel: string) {
  return rel === "sw.js" || rel === "manifest.webmanifest" || rel.startsWith("assets/");
}

async function serveStatic(req: Request, url: URL, rel: string) {
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  // Normalised by URL already; refuse anything that still climbs out.
  if (rel.split("/").some((part) => part === ".." || part.startsWith("."))) {
    return notFound();
  }
  const path = `${SITE_DIR}/${rel}`;
  let stat: Deno.FileInfo;
  try {
    stat = await Deno.stat(path);
    if (stat.isDirectory) {
      return Response.redirect(`${url.origin}${url.pathname}/`, 301);
    }
  } catch {
    return notFound();
  }

  const etag = `W/"${stat.size.toString(36)}-${
    (stat.mtime?.getTime() || 0).toString(36)
  }"`;
  const headers: Record<string, string> = {
    ...SECURITY,
    "Content-Type": TYPES[rel.split(".").pop() || ""] ||
      "application/octet-stream",
    "Cache-Control": cacheControl(rel, url, openFile(rel)),
    ETag: etag,
    Vary: "Cookie",
  };
  if (req.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  if (req.method === "HEAD") {
    headers["Content-Length"] = String(stat.size);
    return new Response(null, { headers });
  }
  const file = await Deno.open(path, { read: true });
  headers["Content-Length"] = String(stat.size);
  return new Response(file.readable, { headers });
}

/* —— The gate ———————————————————————————————————————————————————————— */

async function gatePage(req: Request) {
  const html = await Deno.readTextFile(GATE_HTML);
  return new Response(req.method === "HEAD" ? null : html, {
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      // The app's service worker never stores this as the app.
      "X-Cinema-Gate": "page",
    },
  });
}

/** What a request that is not let in gets instead of what it asked for. */
function shut(state: string, cors = false) {
  const body = { error: "Sign in to Buen Info first", gate: state };
  return cors
    ? json(body, 401, { "X-Cinema-Gate": state })
    : ownJson(body, 401, { "X-Cinema-Gate": state });
}

/**
 * Signed in, but not into this page. A 403 without X-Cinema-Gate, so the
 * app does not reload into the sign-in page for one figure it may not see.
 */
function notYours(page: Page | "", cors = false) {
  const body = { error: "Your account does not have this page", code: "page", page };
  const extra = { "X-Cinema-Page": page || "denied" };
  return cors ? json(body, 403, extra) : ownJson(body, 403, extra);
}

function isNavigation(req: Request, rel: string) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const mode = req.headers.get("sec-fetch-mode");
  if (mode) return mode === "navigate";
  return rel === "" || rel.endsWith("/") || rel.endsWith(".html") ||
    (req.headers.get("accept") || "").includes("text/html");
}

/* —— The sign-in page's API ————————————————————————————————————————— */

async function readJson(req: Request, max = 64 * 1024) {
  const text = await req.text();
  if (text.length > max) throw new Error("too large");
  const body = JSON.parse(text || "{}");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("object expected");
  }
  return body as Record<string, unknown>;
}

async function accessApi(req: Request, route: string, ip: string, tailnet: boolean) {
  const url = new URL(req.url);
  const { who, bypass, pages } = await accessOf(req, tailnet);

  if (req.method === "GET" && route === "me") {
    const user = who ? publicUser(who.user) : null;
    return ownJson({
      status: who?.user.status || "none",
      user,
      tailnet,
      // The tailnet opens every page without an account (unless TAILNET_LOGIN).
      open: bypass,
      pages,
      requestedPages: bypass ? [] : user?.requestedPages || [],
    });
  }
  if (req.method === "GET" && route === "invite") {
    const inv = findInvite(url.searchParams.get("code") || "");
    return ownJson(inv ? { ok: true, ...publicInvite(inv) } : { ok: false });
  }
  if (req.method === "GET" && route === "reset") {
    if (limited(`reset-look:${ip}`, 30, 10 * 60_000)) return ownJson({ ok: false }, 429);
    const found = findReset(url.searchParams.get("code") || "");
    return ownJson(
      found ? { ok: true, name: found.user.name, username: found.user.username } : { ok: false },
    );
  }

  if (req.method !== "POST") return ownJson({ error: "Method not allowed" }, 405);
  if (!sameSite(req, "x-cinema")) return ownJson({ error: "Forbidden" }, 403);
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 8 * 1024);
  } catch {
    return ownJson({ error: "Invalid JSON" }, 400);
  }
  const slow = () =>
    ownJson({ error: "Too many tries. Wait a few minutes.", code: "rate" }, 429);
  const answer = (out: { error: string; code: string; status?: number }) =>
    ownJson({ error: out.error, code: out.code }, out.status || 400);
  const signedIn = (user: Parameters<typeof publicUser>[0], token: string, status = 200) =>
    ownJson({ status: user.status, user: publicUser(user) }, status, {
      "Set-Cookie": sessionCookie(token, secure(req)),
    });

  if (route === "register") {
    if (limited(`reg:${ip}`, 6, 3600_000) || limited("reg:all", 80, 3600_000)) return slow();
    // A hidden field people never fill in; form-filling bots do.
    if (body.website) return ownJson({ status: "waiting", user: null });
    const out = await register(body, where(req));
    if ("error" in out) return answer(out);
    console.log(`access: @${out.user.username} ${out.user.status === "approved" ? "joined with an invite" : "asked to get in"}`);
    return signedIn(out.user, out.token, 201);
  }
  if (route === "login") {
    const name = normUsername(body.username).slice(0, 40);
    if (
      limited(`login:${ip}`, 20, 10 * 60_000) || limited(`login-user:${name}`, 10, 15 * 60_000) ||
      limited("login:all", 300, 60_000)
    ) return slow();
    const out = await login(body, where(req));
    if ("error" in out) return answer(out);
    return signedIn(out.user, out.token);
  }
  if (route === "reset") {
    if (limited(`reset:${ip}`, 10, 10 * 60_000)) return slow();
    const out = await useReset(body, where(req));
    if ("error" in out) return answer(out);
    console.log(`access: @${out.user.username} set a new password with a reset link`);
    return signedIn(out.user, out.token);
  }
  if (route === "logout") {
    if (who) await logout(who.session.id, body.everywhere === true);
    return ownJson({ ok: true }, 200, { "Set-Cookie": sessionCookie("", secure(req)) });
  }
  if (route === "request") {
    if (!who) return shut("signed-out");
    if (limited(`ask:${ip}`, 20, 3600_000) || limited(`ask-user:${who.user.id}`, 8, 3600_000)) {
      return slow();
    }
    const out = await requestPagesFor(who.user, body);
    if ("error" in out) return answer(out);
    console.log(`access: @${who.user.username} asked for pages`);
    const user = publicUser(out.user);
    return ownJson({ status: user.status, user, pages: user.pages, requestedPages: user.requestedPages });
  }
  if (route === "password") {
    if (!who) return shut("signed-out");
    if (limited(`pw:${ip}`, 10, 10 * 60_000)) return slow();
    const out = await changePassword(who.user, who.session.id, body);
    if ("error" in out) return answer(out);
    return ownJson({ ok: true });
  }
  return ownJson({ error: "Not found" }, 404);
}

/* —— The app's API ———————————————————————————————————————————————— */

async function etagOf(text: string) {
  const digest = await crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(text),
  );
  return `"${
    [...new Uint8Array(digest).slice(0, 10)].map((b) =>
      b.toString(16).padStart(2, "0")
    ).join("")
  }"`;
}

async function api(req: Request, route: string, ip: string, account: string, pages: Page[]) {
  if (route === "kulturhus" || route.startsWith("kulturhus/")) {
    if (!pages.includes("kulturhus")) return notYours("kulturhus");
    if (req.method !== "GET") return ownJson({ error: "Method not allowed" }, 405);
    if (limited(`culture:${ip}`, 180, 60_000)) return ownJson({ error: "slow down" }, 429);
    return await cultureRoute(route);
  }
  // Which programme an event is in; re-read at most every 20 s.
  await refreshEvents();
  if (route === "live" && (req.method === "GET" || req.method === "HEAD")) {
    if (limited(`live:${ip}`, 900, 60_000)) return json({ error: "slow down" }, 429);
    const url = new URL(req.url);
    const days = (url.searchParams.get("days") || "").split(",")
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 3);
    const have = new Set(
      (url.searchParams.get("have") || "").split(",").filter(Boolean),
    );
    const text = JSON.stringify(limitLive(liveSnapshot(days, have), pages));
    const etag = await etagOf(text);
    if (req.headers.get("if-none-match") === etag) {
      return new Response(null, {
        status: 304,
        headers: { ...CORS, ETag: etag, "Cache-Control": "private, no-cache" },
      });
    }
    return new Response(text, {
      headers: {
        ...CORS,
        ...SECURITY,
        "Content-Type": "application/json",
        "Cache-Control": "private, no-cache",
        ETag: etag,
      },
    });
  }

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  if (route === "dx" || route === "dx-web-login") {
    if (limited(`dx:${ip}`, 1200, 60_000)) return json({ error: "slow down" }, 429);
    let raw: Record<string, unknown>;
    try {
      raw = await readJson(req);
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    // Only the events of the pages this account has.
    const body = limitDxBody(raw, pages);
    if (!body) {
      // A check-in batch with nothing this account may read has no counts.
      // Answering 403 would read as an expired DX session to the app.
      if (raw.action === "scanned" && String(raw.partnerId ?? "202") === "202" && pages.length) {
        return json({ counts: {} }, 200);
      }
      return notYours(PAGES.find((p) => !pages.includes(p)) || "", true);
    }
    const out = body.debug
      ? await passThrough(body)
      : body.action === "seats"
      ? await cachedSeats(body)
      : body.action === "scanned"
      ? await cachedScanned(body)
      : await passThrough(body);
    return json(out.data, out.status);
  }

  if (route === "omdb" || route === "omdb-lookup") {
    if (limited(`omdb:${ip}`, 300, 60_000)) return json({ error: "slow down" }, 429);
    const res = await omdbHandler(req);
    return res;
  }

  if (route === "feedback") {
    if (limited(`fb:${ip}`, 20, 10 * 60_000) || limited("fb:all", 300, 86_400_000)) {
      return json({ error: "Too many messages, try again later", code: "rate" }, 429);
    }
    let body: Record<string, unknown>;
    try {
      body = await readJson(req, 16 * 1024);
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    // A hidden field people never fill in; form-filling bots do.
    if (body.website) return json({ ok: true });
    const result = await addFeedback(body, ip, account);
    if ("error" in result) return json({ error: result.error }, 400);
    console.log(`feedback: new ${result.note.kind} (${result.note.message.length} chars)`);
    const n = result.note;
    const from = n.name || (account && account !== "tailnet" ? `@${account}` : "someone");
    notify({
      title: `${{ bug: "Bug report", idea: "Idea", other: "Feedback" }[n.kind]} from ${from}`,
      body: n.message.length > 160 ? `${n.message.slice(0, 157)}…` : n.message,
      tag: `fb-${n.id.slice(0, 8)}`,
      url: "/CinemaInfo/admin/#feedback",
    });
    return json({ ok: true, id: result.note.id }, 201);
  }

  return json({ error: "Not found" }, 404);
}

/* —— The admin page (tailnet only) ———————————————————————————————— */

async function adminRoute(req: Request, route: string) {
  const method = req.method;
  if (route === "" && (method === "GET" || method === "HEAD")) {
    const html = await Deno.readTextFile(ADMIN_HTML);
    return new Response(method === "HEAD" ? null : html, {
      headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
    });
  }
  if (route === "sw.js" && method === "GET") {
    return new Response(await Deno.readTextFile(ADMIN_SW), {
      headers: { ...SECURITY, "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" },
    });
  }
  if (route === "api/state" && method === "GET") {
    const url = new URL(req.url);
    const since = url.searchParams.get("since");
    const v = `${accessVersion()}-${feedbackVersion()}`;
    if (since === v) return ownJson({ same: true, v });
    return ownJson({
      v,
      access: adminState(),
      feedback: { items: listFeedback(), ...feedbackCounts() },
      health: liveHealth(),
      vapidKey: vapidPublicKey(),
    });
  }
  if (route === "api/health" && method === "GET") {
    return ownJson({ ...liveHealth(), feedback: feedbackCounts(), waiting: waitingCount() });
  }

  if (method !== "POST" && method !== "PATCH" && method !== "DELETE") {
    return ownJson({ error: "Not found" }, 404);
  }
  if (!sameSite(req, "x-cinema-admin")) return ownJson({ error: "Forbidden" }, 403);
  let body: Record<string, unknown> = {};
  if (method !== "DELETE") {
    try {
      body = await readJson(req, 8 * 1024);
    } catch {
      return ownJson({ error: "Invalid JSON" }, 400);
    }
  }
  const out = (r: unknown) =>
    r && typeof r === "object" && "error" in r
      ? ownJson(r, (r as { status?: number }).status || 400)
      : r
      ? ownJson(r)
      : ownJson({ error: "Not found" }, 404);

  let m = route.match(/^api\/users\/([0-9a-f-]{36})$/);
  if (m && method === "POST") {
    const r = await decide(m[1], body);
    if (!r || "error" in r) return out(r);
    console.log(`access: ${String(body.action)} ${m[1].slice(0, 8)}`);
    const code = (r as { code?: string }).code;
    return ownJson(code ? { ...r, link: `${PUBLIC_ORIGIN}${BASE}/login?reset=${code}` } : r);
  }
  if (route === "api/invites" && method === "POST") {
    const inv = await makeInvite(body);
    if ("error" in inv) return out(inv);
    return ownJson({ ...inv, link: `${PUBLIC_ORIGIN}${BASE}/login?invite=${inv.code}` });
  }
  m = route.match(/^api\/invites\/([A-Za-z0-9_-]{8,64})$/);
  if (m && method === "DELETE") return out((await dropInvite(m[1])) ? { ok: true } : null);
  if (route === "api/push" && method === "POST") {
    return out(await addPush(body, deviceOf(req.headers.get("user-agent"))));
  }
  if (route === "api/push/remove" && method === "POST") return out(await dropPush(body));
  if (route === "api/push/test" && method === "POST") return ownJson(await testNotify());
  if (route === "api/settings" && method === "POST") return ownJson(await setSettings(body));
  m = route.match(/^api\/feedback\/([0-9a-f-]{36})$/);
  if (m && method === "PATCH") return out(await updateFeedback(m[1], body));
  if (m && method === "DELETE") return out((await deleteFeedback(m[1])) ? { ok: true } : null);
  return ownJson({ error: "Not found" }, 404);
}

/* —— Public listener ——————————————————————————————————————————————— */

export async function publicHandler(req: Request, info: Deno.ServeHandlerInfo) {
  const url = new URL(req.url);
  const path = url.pathname;
  const lower = path.toLowerCase();
  const base = BASE.toLowerCase();

  if (lower === base) {
    return Response.redirect(`${url.origin}${BASE}/${url.search}`, 301);
  }
  if (!lower.startsWith(`${base}/`)) return notFound();

  const rest = path.slice(BASE.length + 1);
  const restLower = rest.toLowerCase();
  const tailnet = await isTailnet(req, info);
  const ip = clientIp(req, info);

  // The admin page answers the tailnet only. To anyone else it is not there.
  if (restLower === "admin" || restLower.startsWith("admin/")) {
    if (!tailnet) return notFound();
    if (restLower === "admin" || !path.startsWith(`${BASE}/admin/`)) {
      return Response.redirect(`${url.origin}${BASE}/admin/${url.search}`, 301);
    }
    try {
      return await adminRoute(req, rest.slice("admin/".length).replace(/\/+$/, ""));
    } catch (err) {
      console.error("admin error", err);
      return ownJson({ error: "Server error" }, 500);
    }
  }

  if (restLower.startsWith("api/")) {
    const route = rest.slice(4).replace(/\/+$/, "");
    try {
      if (route.startsWith("access/")) {
        return await accessApi(req, route.slice("access/".length), ip, tailnet);
      }
      if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS });
      }
      if (route === "health" && req.method === "GET") {
        // The public (and go-public.sh) only learn that it is up.
        return json(tailnet ? { ok: true, ...liveHealth() } : { ok: true });
      }
      const { who, bypass, pages } = await accessOf(req, tailnet);
      if (!pages.length) return shut(who?.user.status || "signed-out", true);
      const account = who?.user.username || (bypass ? "tailnet" : "");
      return await api(req, route, ip, account, pages);
    } catch (err) {
      console.error("api error", err);
      return json({ error: "Server error" }, 500);
    }
  }

  // One spelling, so the service worker, its caches and the session
  // cookie (Path=/CinemaInfo) all see one app.
  if (!path.startsWith(`${BASE}/`) && req.method === "GET") {
    return Response.redirect(`${url.origin}${BASE}/${rest}${url.search}`, 301);
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }
  let rel: string;
  try {
    rel = decodeURIComponent(rest);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  // The sign-in page by name, for everyone (invite and reset links land here).
  if (/^login\/?$/i.test(rel)) return gatePage(req);
  if (openFile(rel)) return serveStatic(req, url, rel);

  const { who, bypass, pages } = await accessOf(req, tailnet);
  if (bypass) return serveStatic(req, url, rel);
  const verdict = decideStatic(rel, pages, isNavigation(req, rel));
  switch (verdict.do) {
    case "serve":
      return serveStatic(req, url, rel);
    case "gate":
      return gatePage(req);
    case "redirect":
      return new Response(null, {
        status: 302,
        headers: { ...PAGE_HEADERS, Location: `${BASE}/${pagePath(verdict.to)}${url.search}` },
      });
    case "forbidden":
      return notYours(verdict.page);
    default:
      return shut(who?.user.status || "signed-out");
  }
}

/* —— Old feedback hub address ———————————————————————————————————— */

function adminAllowed(info: Deno.ServeHandlerInfo) {
  const host = (info.remoteAddr as Deno.NetAddr)?.hostname || "";
  return ADMIN_ALLOW.some((prefix) => host === prefix || host.startsWith(prefix));
}

/**
 * feedback.t3lluz.com used to be the feedback hub. It now forwards to
 * /CinemaInfo/admin/, which has the feedback and who may use the app.
 * The dashboard still probes it with HEAD and reads /api/health.
 */
function oldHubHandler(req: Request, info: Deno.ServeHandlerInfo) {
  if (!adminAllowed(info)) return new Response("Forbidden", { status: 403 });
  const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
  if (req.method === "HEAD") {
    return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
  }
  if (path === "/api/health" && req.method === "GET") {
    return new Response(
      JSON.stringify({ ...liveHealth(), feedback: feedbackCounts(), waiting: waitingCount() }),
      { headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } },
    );
  }
  return Response.redirect(`${PUBLIC_ORIGIN}${BASE}/admin/#feedback`, 302);
}

/* —— Start ————————————————————————————————————————————————————————— */

// Imported by the tests (server/main_test.ts), nothing starts: they call
// publicHandler themselves.
if (import.meta.main) {
  await startFeedback(DATA_DIR);
  await startPush(DATA_DIR);
  await startAccess(DATA_DIR);
  await startPages({ siteDir: SITE_DIR, dataDir: DATA_DIR });
  await startLive({ siteDir: SITE_DIR, dataDir: DATA_DIR });
  if (tailnetLogin()) console.log("TAILNET_LOGIN is on: the tailnet signs in like everyone else");

  if (PREVIEW_IP) {
    if (!tailnetAddr(PREVIEW_IP)) throw new Error("Preview needs a Tailscale address");
    Deno.serve({
      port: PORT, hostname: PREVIEW_IP,
      cert: await Deno.readTextFile(`${DATA_DIR}/tail.crt`),
      key: await Deno.readTextFile(`${DATA_DIR}/tail.key`),
    }, async (req, info) => {
      if (new URL(req.url).origin !== PUBLIC_ORIGIN || !await isTailnet(req, info)) return notFound();
      return publicHandler(req, info);
    });
  } else {
    Deno.serve({ port: PORT, hostname: "0.0.0.0" }, publicHandler);
    Deno.serve({ port: ADMIN_PORT, hostname: "0.0.0.0" }, oldHubHandler);
  }
}
