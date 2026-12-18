/** Venue routing and access. The server guards each entry URL, schedule
 * and staff endpoint. Grants only live in this foreground session. */
export const PAGES = ["kino", "kulturhus"];
export const PAGE_NAMES = { kino: "Buen Kino", kulturhus: "Buen Kulturhus" };

const ALL = { pages: [...PAGES], requestedPages: [] };
function accessUrl() {
  const bridge = globalThis.CINEMA_INFO_BRIDGE?.access;
  if (bridge) return bridge;
  return location.hostname === "t3lluz.com" ? `${location.origin}/CinemaInfo/api/access` : "";
}

const WORDS = {
  nb: {
    title: "Tilgang",
    unavailable: "Fikk ikke sjekket tilgangen. Prøv igjen.",
    kinoHint: "Kinoprogram, salg og innslipp",
    kulturhusHint: "Arrangementer i kulturhuset",
    here: "Du er her",
    open: "Åpne",
    ask: "Be om tilgang",
    asked: "Venter på Fredde",
    askedHint: "Du får tilgang når Fredde sier ja.",
    asking: "Sender…",
    askedToast: "Forespørselen er sendt til Fredde.",
    error: "Det gikk ikke. Prøv igjen.",
    close: "Lukk",
    off: "Brukeren din er slått av.",
  },
  en: {
    title: "Venue access",
    unavailable: "Couldn't check your access. Try again.",
    kinoHint: "Cinema schedule, sales and admissions",
    kulturhusHint: "Events at the culture house",
    here: "You're here",
    open: "Open",
    ask: "Ask for access",
    asked: "Waiting for Fredde",
    askedHint: "You get it once Fredde says yes.",
    asking: "Sending…",
    askedToast: "Request sent to Fredde.",
    error: "That didn't work. Try again.",
    close: "Close",
    off: "Your account is turned off.",
  },
};

function lang() {
  if (document.documentElement.lang === "en") return "en";
  try {
    return JSON.parse(localStorage.getItem("cinemaInfoPrefs") || "{}").lang === "en" ? "en" : "nb";
  } catch {
    return "nb";
  }
}

export function pageAccessText(key, vars) {
  const words = WORDS[lang()];
  return String(words[key] ?? WORDS.nb[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars?.[k] ?? "");
}

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** The site root: two levels up from this file (…/js/page-access.js). */
function siteRoot() {
  const here = new URL(import.meta.url);
  here.search = "";
  return new URL("../", here);
}

export function pageHref(page) {
  return new URL(page === "kulturhus" ? "kulturhus/" : "./", siteRoot()).href;
}

/** The page this document is: the Kulturhus page lives under kulturhus/. */
export function currentPage() {
  const rel = location.href.slice(siteRoot().href.length);
  return /^kulturhus(\/|$|\?|#)/i.test(rel) ? "kulturhus" : "kino";
}

/* —— Asking the server ————————————————————————————————————————————— */

let latest = null;
let pending = null;
const GRANT_MS = 60_000;

function fromMe(me) {
  const pages = PAGES.filter((p) => (me.pages || []).includes(p));
  return {
    pages,
    requestedPages: PAGES.filter((p) => (me.requestedPages || []).includes(p) && !pages.includes(p)),
    status: me.status || "none",
    user: me.user || null,
    open: Boolean(me.open),
    tailnet: Boolean(me.tailnet),
    known: true,
  };
}

/** No saved grant from an earlier session can unlock a venue. */
export function getPageAccess() {
  const url = accessUrl();
  if (!url) return Promise.resolve({ ...ALL, status: "local", user: null, open: true, tailnet: false, known: true, local: true });
  if (pending) return pending;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  const request = fetch(`${url}/me`, { cache: "no-store", credentials: "same-origin", signal: controller.signal })
    .then(async res => {
      if (res.status === 401 || res.status === 403) return fromMe({});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const me = await res.json();
      if (!Array.isArray(me.pages)) throw new Error("Invalid access response");
      return fromMe(me);
    })
    .catch(() => ({ pages: [], requestedPages: [], known: false }))
    .finally(() => {
      clearTimeout(timer);
      if (pending === request) pending = null;
    });
  pending = request;
  return request;
}

/** Ask for pages this account lacks. Resolves to { ok, access } or { ok: false, code }. */
export async function requestPages(pages) {
  const url = accessUrl();
  if (!url) return { ok: false, code: "local" };
  try {
    const res = await fetch(`${url}/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cinema": "1" },
      credentials: "same-origin",
      body: JSON.stringify({ pages }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, code: data.code || (res.status === 429 ? "rate" : "other") };
    const access = fromMe({ ...data, open: latest?.open, tailnet: latest?.tailnet });
    return { ok: true, access };
  } catch {
    return { ok: false, code: "network" };
  }
}

/** One page's place for this account: "here", "open", "asked" or "ask". */
export function pageState(access, page, current = currentPage()) {
  if (access.pages.includes(page)) return page === current ? "here" : "open";
  if (access.requestedPages.includes(page)) return "asked";
  return "ask";
}

let askBusy = false;
export const pageAskBusy = () => askBusy;

export async function askForPage(page, then) {
  if (askBusy) return null;
  askBusy = true;
  then?.();
  const out = await requestPages([page]);
  askBusy = false;
  then?.();
  return out;
}

const ICON = {
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>',
  wait: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 1.5"/></svg>',
};

let dialog;
function showRequest(page, access) {
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.className = "venue-request";
    dialog.setAttribute("aria-labelledby", "requestTitle");
    document.body.append(dialog);
    dialog.addEventListener("click", e => {
      if (e.target === dialog || e.target.closest("[data-close]")) dialog.close();
    });
  }
  dialog.dataset.page = page;
  const waiting = access.requestedPages.includes(page);
  dialog.innerHTML = `<div>
    <h2 id="requestTitle">${PAGE_NAMES[page]}</h2>
    <p>${esc(pageAccessText(page + "Hint"))}</p>
    <p role="status">${waiting ? esc(pageAccessText("askedHint")) : ""}</p>
    <footer><button type="button" class="btn" data-close>${esc(pageAccessText("close"))}</button>
      ${waiting ? "" : `<button type="button" class="btn btn-primary" data-request>${esc(pageAccessText("ask"))}</button>`}
    </footer></div>`;
  const request = dialog.querySelector("[data-request]");
  request?.addEventListener("click", async () => {
    const out = await askForPage(page, () => {
      request.disabled = askBusy;
      request.textContent = pageAccessText(askBusy ? "asking" : "ask");
    });
    if (!out) return;
    if (out.ok) document.dispatchEvent(new CustomEvent("page-access-changed", { detail: out.access }));
    if (!request.isConnected) return;
    dialog.querySelector('[role="status"]').textContent = pageAccessText(out.ok ? "askedToast" : out.code === "off" ? "off" : "error");
    if (out.ok) {
      request.remove();
      dialog.querySelector("[data-close]").focus();
    }
  });
  dialog.showModal();
}

export function initPageSwitch({ active, switchTo, warm, loaded, denied, unavailable }) {
  const nav = document.getElementById("pages");
  const links = [...nav.querySelectorAll(".vs-btn")];
  let access;
  let validUntil = 0;
  let session = 0;
  let intent = 0;
  let contact;
  let leaving = false;

  function paint() {
    for (const link of links) {
      const page = link.dataset.page;
      const here = page === active();
      const state = here ? "here" : access?.known ? pageState(access, page, active()) : "unknown";
      link.dataset.state = state;
      link.href = pageHref(page);
      if (here) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
      link.querySelector(".vs-badge")?.remove();
      const badge = state === "asked" ? "wait" : state === "ask" ? "lock" : "";
      if (badge) {
        link.insertAdjacentHTML("beforeend", `<span class="vs-badge">${ICON[badge]}</span>`);
        link.setAttribute("aria-haspopup", "dialog");
      } else link.removeAttribute("aria-haspopup");
      const hint = badge ? ", " + pageAccessText(state === "asked" ? "asked" : "ask") : "";
      link.setAttribute("aria-label", PAGE_NAMES[page] + hint);
    }
  }

  function accept(next) {
    if (!next.known || leaving) return;
    // Drop all in-memory views if this device changed accounts or lost a
    // grant, even if the revoked programme was hidden behind the other one.
    if (!next.pages.includes(active()) || (access && (
      access.user?.username !== next.user?.username ||
      access.pages.some(page => !next.pages.includes(page))
    ))) {
      leaving = true;
      denied();
      return;
    }
    latest = access = next;
    if (dialog?.open && next.pages.includes(dialog.dataset.page)) dialog.close();
    paint();
    const other = next.pages.find(page => page !== active());
    if (other) warm(other);
  }

  async function check() {
    const started = session;
    const next = await getPageAccess();
    if (started !== session) return { known: false, interrupted: true };
    validUntil = next.known && !document.hidden ? Date.now() + GRANT_MS : 0;
    if (next.known && !leaving && JSON.stringify(access) !== JSON.stringify(next)) {
      document.dispatchEvent(new CustomEvent("page-access-changed", { detail: next }));
    }
    return next;
  }

  function invalidate() {
    session++;
    pending = contact = null;
    validUntil = 0;
  }

  async function go(page, back = false) {
    if (leaving) return;
    const id = ++intent;
    delete nav.dataset.pending;
    nav.removeAttribute("aria-busy");
    const main = document.getElementById("programme");
    main.inert = false;
    if (page === active()) {
      contact = null;
      if (!back && currentPage() !== page) history.replaceState(null, "", pageHref(page));
      if (!back) window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      return;
    }
    // A recently approved, already loaded venue is ready this frame.
    // Revalidate in parallel. Cold, stale and locked tabs wait for /me.
    const preflight = contact;
    contact = null;
    const verification = !back && preflight?.page === page && performance.now() - preflight.at < 700
      ? preflight.result : check();
    if (Date.now() >= validUntil || !access?.pages.includes(page) || !loaded(page)) {
      nav.dataset.pending = page;
      nav.setAttribute("aria-busy", "true");
      // Back already changed the URL. Prevent opening a sheet on the wrong path.
      main.inert = back;
      let next = await verification;
      if (next.interrupted && id === intent && !leaving && !document.hidden && navigator.onLine !== false) {
        next = await check();
      }
      if (id !== intent || leaving) return;
      main.inert = false;
      delete nav.dataset.pending;
      nav.removeAttribute("aria-busy");
      if (!next.known || !access?.pages.includes(page)) {
        if (back) history.replaceState(null, "", pageHref(active()));
        if (!next.known) unavailable();
        else showRequest(page, access);
        return;
      }
    }
    if (!back) history.pushState(null, "", pageHref(page));
    switchTo(page);
    paint();
    links.find(link => link.dataset.page === page).focus({ preventScroll: true });
  }

  const target = e => e.target.closest?.(".vs-btn, [data-open-venue]");
  document.addEventListener("pointerdown", e => {
    const link = target(e);
    if (link && link.dataset.page !== active() && e.button === 0) {
      contact = { page: link.dataset.page, at: performance.now(), result: check() };
    }
  });
  document.addEventListener("pointercancel", () => { contact = null; });
  document.addEventListener("click", e => {
    const link = target(e);
    if (!link || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    go(link.dataset.page);
  });
  nav.addEventListener("keydown", e => {
    if (e.key === " ") {
      e.preventDefault();
      target(e)?.click();
    }
  });
  window.addEventListener("popstate", () => {
    if (dialog?.open) dialog.close();
    go(currentPage(), true);
  });
  document.addEventListener("page-access-changed", e => accept(e.detail));
  document.addEventListener("visibilitychange", () => { if (document.hidden) invalidate(); else check(); });
  window.addEventListener("pageshow", e => { if (e.persisted) { invalidate(); check(); } });
  window.addEventListener("offline", invalidate);
  window.addEventListener("online", check);
  // Allow time for the reply before the foreground grant expires.
  if (accessUrl()) setInterval(() => { if (!document.hidden && !askBusy) check(); }, GRANT_MS - 6000);
  paint();
  check();
  return paint;
}
