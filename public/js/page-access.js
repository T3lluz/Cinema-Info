/**
 * Which Buen Info pages this account opens: Buen Kino (the root) and Buen
 * Kulturhus (./kulturhus/). Both pages load this module, so it imports
 * nothing from either app and carries its own words in both languages.
 *
 *   getPageAccess()      → { pages, requestedPages, status, user, open, tailnet, known }
 *   requestPages(pages)  → asks Fredde for more pages
 *   pageHref(page)       → the address of a page, from wherever this runs
 *   pageAccessText(key)  → the words below, in the page's language
 *   openPageAccess()     → the picker under #pages: open the other page, or ask for it
 *   closePageAccess()    → folds it away
 *
 * The server decides (server/pages.ts); this only tells the page what it
 * will be let into. Served without the t3lluz.com gate (the dev server, a
 * plain static copy) and on the tailnet, every page is open.
 */

import { slideTo } from "./ui.js?v=dev";

export const PAGES = ["kino", "kulturhus"];
export const PAGE_NAMES = { kino: "Buen Kino", kulturhus: "Buen Kulturhus" };

const ALL = { pages: [...PAGES], requestedPages: [] };
const STORE_KEY = "buenInfoPageAccess";
const VENUE_NAV_KEY = "buenVenueNav";
const KULTURHUS_VISITED_KEY = "buenKulturhusVisited";
const VENUE_NAV_TTL_MS = 3500;

function accessUrl() {
  const bridge = globalThis.CINEMA_INFO_BRIDGE?.access;
  if (bridge) return bridge;
  return location.hostname === "t3lluz.com" ? `${location.origin}/CinemaInfo/api/access` : "";
}

const WORDS = {
  nb: {
    title: "Sider",
    sub: "Hvilke deler av Buen Info brukeren din åpner.",
    kinoHint: "Kinoprogram, salg og innslipp",
    kulturhusHint: "Arrangementer i kulturhuset",
    here: "Du er her",
    open: "Åpne",
    ask: "Be om tilgang",
    asked: "Venter på Fredde",
    askedHint: "Du får tilgang når Fredde sier ja.",
    noAccess: "Ikke tilgang ennå",
    asking: "Sender…",
    askedToast: "Spurt. Fredde har fått beskjed.",
    error: "Det gikk ikke. Prøv igjen.",
    signedAs: "Logget inn som @{username}",
    tailnet: "Tailnet: alle sider er åpne uten bruker.",
    local: "Lokal kopi: alle sider er åpne.",
    signOut: "Logg ut",
    signOutAsk: "Logge ut på denne enheten?",
    close: "Lukk",
    off: "Brukeren din er slått av.",
  },
  en: {
    title: "Pages",
    sub: "Which parts of Buen Info your account opens.",
    kinoHint: "Cinema schedule, sales and admissions",
    kulturhusHint: "Events at the culture house",
    here: "You're here",
    open: "Open",
    ask: "Ask for access",
    asked: "Waiting for Fredde",
    askedHint: "You get it once Fredde says yes.",
    noAccess: "No access yet",
    asking: "Sending…",
    askedToast: "Asked. Fredde has been told.",
    error: "That didn't work. Try again.",
    signedAs: "Signed in as @{username}",
    tailnet: "Tailnet: every page is open without an account.",
    local: "Local copy: every page is open.",
    signOut: "Sign out",
    signOutAsk: "Sign out on this device?",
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

function remember(access) {
  latest = access;
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(access));
  } catch {
    // Private mode: asked again next time.
  }
  return access;
}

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

/**
 * What this account opens. Without a gate (local, the dev server) every
 * page. Offline: the last answer this tab had, else every page; the server
 * still refuses what it must.
 */
export function getPageAccess({ fresh = false } = {}) {
  const url = accessUrl();
  if (!url) return Promise.resolve({ ...ALL, status: "local", user: null, open: true, tailnet: false, known: true, local: true });
  if (latest && !fresh) return Promise.resolve(latest);
  if (pending) return pending;
  pending = (async () => {
    try {
      const res = await fetch(`${url}/me`, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return remember(fromMe(await res.json()));
    } catch {
      try {
        const kept = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null");
        if (kept?.pages) return { ...kept, known: false };
      } catch {
        // Nothing kept.
      }
      return { ...ALL, status: "unknown", user: null, open: false, tailnet: false, known: false };
    } finally {
      pending = null;
    }
  })();
  return pending;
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
    const access = remember(fromMe({ ...data, open: latest?.open, tailnet: latest?.tailnet }));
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

/* —— The page picker ————————————————————————————————————————————— */

const ICON = {
  kino: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7.5 5v14M16.5 5v14M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21"/></svg>',
  kulturhus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h18M4.5 4.5v15M19.5 4.5v15M4.5 13.5c3-1 5-4 5.5-9M19.5 13.5c-3-1-5-4-5.5-9M3 19.5h18M12 11.5v4M10 13.5h4"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  go: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>',
  wait: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 1.5"/></svg>',
};

const MENU_ID = "pageMenu";
let askBusy = false;
let menu = null;
let menuAccess = null;
let menuMsg = "";
let lastTrigger = null;
let reposition = 0;
let closeTimer = 0;

const trigger = () => document.getElementById("pages");
const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** One menu item: the page you're on, a page you open, or one you ask for. */
function menuItem(access, page) {
  const state = pageState(access, page);
  const busy = pageAskBusy();
  const sub =
    state === "asked"
      ? pageAccessText("asked")
      : state === "ask"
        ? pageAccessText(busy ? "asking" : "noAccess")
        : "";
  const end =
    state === "here"
      ? `<span class="pm-end pm-here" title="${esc(pageAccessText("here"))}">${ICON.check}</span>`
      : state === "open"
        ? `<span class="pm-end pm-go">${ICON.go}</span>`
        : state === "asked"
          ? `<span class="pm-end pm-pill">${ICON.wait}</span>`
          : `<span class="pm-end pm-pill pm-ask">${ICON.lock}<span>${esc(pageAccessText("ask"))}</span></span>`;
  const body = `<span class="pm-mark">${ICON[page]}</span>
    <span class="pm-text">
      <span class="pm-title">${esc(PAGE_NAMES[page])}</span>
      ${sub ? `<span class="pm-sub">${esc(sub)}</span>` : ""}
    </span>
    ${end}`;
  const attrs = `role="menuitem" class="pm-item" data-page="${page}" data-state="${state}"`;
  if (state === "open") return `<a ${attrs} href="${esc(pageHref(page))}">${body}</a>`;
  if (state === "here") return `<button type="button" ${attrs} aria-current="page">${body}</button>`;
  const off = state === "asked" || busy;
  return `<button type="button" ${attrs}${off ? ' aria-disabled="true"' : ""}>${body}</button>`;
}

function drawMenu() {
  if (!menu || !menuAccess) return;
  const focused = document.activeElement?.closest?.(".pm-item")?.dataset.page;
  menu.querySelector(".pm-list").innerHTML = PAGES.map((p) => menuItem(menuAccess, p)).join("");
  const msg = menu.querySelector(".pm-msg");
  msg.textContent = menuMsg;
  msg.hidden = !menuMsg;
  if (focused) menu.querySelector(`.pm-item[data-page="${focused}"]`)?.focus({ preventScroll: true });
}

/** Sits under #pages, lined up with its left edge, kept inside the screen. */
function place() {
  const btn = trigger();
  if (!menu || !btn) return;
  const r = btn.getBoundingClientRect();
  const vw = document.documentElement.clientWidth || innerWidth;
  const width = Math.min(320, vw - 16);
  const left = Math.max(8, Math.min(r.left - 6, vw - width - 8));
  menu.style.width = `${width}px`;
  menu.style.left = `${left}px`;
  menu.style.top = `${Math.round(r.bottom + 6)}px`;
  menu.style.setProperty("--pm-origin", `${Math.max(16, r.left - left + 24)}px`);
}

function onReflow() {
  cancelAnimationFrame(reposition);
  reposition = requestAnimationFrame(place);
}

function items() {
  return [...(menu?.querySelectorAll(".pm-item") || [])];
}

function focusItem(i) {
  const list = items();
  if (!list.length) return;
  list[(i + list.length) % list.length].focus({ preventScroll: true });
}

function onOutside(e) {
  if (!menu || menu.contains(e.target) || trigger()?.contains(e.target)) return;
  closePageAccess();
}

function onKey(e) {
  const list = items();
  const at = list.indexOf(document.activeElement);
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closePageAccess({ restoreFocus: true });
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    focusItem(at + 1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    focusItem(at < 0 ? -1 : at - 1);
  } else if (e.key === "Home") {
    e.preventDefault();
    focusItem(0);
  } else if (e.key === "End") {
    e.preventDefault();
    focusItem(-1);
  } else if (e.key === "Tab") {
    closePageAccess();
  }
}

async function onPick(e) {
  const item = e.target.closest(".pm-item");
  if (!item) return;
  const state = item.dataset.state;
  if (state === "open") return closePageAccess({ instant: true }); // the link navigates
  e.preventDefault();
  if (state === "here") return closePageAccess({ restoreFocus: true });
  if (state !== "ask" || pageAskBusy()) return;
  menuMsg = "";
  const out = await askForPage(item.dataset.page, () => {
    if (latest) menuAccess = latest;
    drawMenu();
  });
  if (!out) return;
  if (out.ok) document.dispatchEvent(new CustomEvent("page-access-changed", {detail:out.access}));
  menuMsg = out.ok ? pageAccessText("askedToast") : pageAccessText(out.code === "off" ? "off" : "error");
  drawMenu();
}

function buildMenu() {
  menu = document.createElement("div");
  menu.className = "page-menu";
  menu.id = MENU_ID;
  menu.hidden = true;
  menu.innerHTML = `<div class="pm-list" role="menu" aria-label="${esc(pageAccessText("title"))}"></div>
    <p class="pm-msg" role="status" aria-live="polite" hidden></p>`;
  menu.addEventListener("click", onPick);
  menu.addEventListener("keydown", onKey);
  document.body.append(menu);
}

export function pageAccessIsOpen() {
  return Boolean(menu && !menu.hidden && !menu.classList.contains("is-leaving"));
}

/** Fold the picker away. Escape and picking the current page hand focus back to #pages. */
export function closePageAccess({ restoreFocus = false, instant = false } = {}) {
  if (!pageAccessIsOpen()) return;
  const btn = trigger();
  btn?.setAttribute("aria-expanded", "false");
  document.removeEventListener("pointerdown", onOutside, true);
  removeEventListener("resize", onReflow);
  removeEventListener("scroll", onReflow, true);
  if (restoreFocus) (btn || lastTrigger)?.focus({ preventScroll: true });
  const done = () => {
    menu.classList.remove("is-open", "is-leaving");
    menu.hidden = true;
  };
  if (instant || reducedMotion()) return done();
  menu.classList.add("is-leaving");
  menu.classList.remove("is-open");
  closeTimer = setTimeout(done, 140);
}

/**
 * The picker every page opens from #pages (and from its settings): Buen Kino
 * and Buen Kulturhus, open the other one, or ask Fredde for it. Called again
 * while it is open, it folds away. The event is optional.
 */
export async function openPageAccess(event) {
  if (pageAccessIsOpen()) return closePageAccess({ restoreFocus: event?.detail === 0 });
  const btn = trigger();
  lastTrigger = btn;
  if (!menu) buildMenu();
  // Draw at once from what this tab knows, then from what the server says.
  const shown = latest || (await getPageAccess());
  clearTimeout(closeTimer);
  menuAccess = shown;
  menuMsg = "";
  menu.querySelector(".pm-list").setAttribute("aria-label", pageAccessText("title"));
  menu.classList.remove("is-leaving", "is-open");
  menu.hidden = false;
  drawMenu();
  place();
  btn?.setAttribute("aria-haspopup", "menu");
  btn?.setAttribute("aria-controls", MENU_ID);
  btn?.setAttribute("aria-expanded", "true");
  // Next frame, so the opening click does not count as one outside.
  requestAnimationFrame(() => {
    if (!pageAccessIsOpen()) return;
    menu.classList.add("is-open");
    document.addEventListener("pointerdown", onOutside, true);
  });
  addEventListener("resize", onReflow);
  addEventListener("scroll", onReflow, { capture: true, passive: true });
  const first = menu.querySelector('.pm-item[aria-current="page"]') || items()[0];
  first?.focus({ preventScroll: true });

  const fresh = await getPageAccess({ fresh: true });
  if (!pageAccessIsOpen() || pageAskBusy()) return;
  if (JSON.stringify(fresh) !== JSON.stringify(menuAccess)) {
    menuAccess = fresh;
    drawMenu();
  }
}

/**
 * Ask for one page and redraw `then`. Shared by the picker and Kino's
 * Settings, so both say the same.
 */
export async function askForPage(page, then) {
  if (askBusy) return null;
  askBusy = true;
  then?.();
  const out = await requestPages([page]);
  askBusy = false;
  then?.();
  return out;
}

export function pageAskBusy() {
  return askBusy;
}

let venueArrivedFrom = "";

/** True when this page load just arrived via the liquid venue switcher. */
export function arrivedFromVenueSwitch() {
  return Boolean(venueArrivedFrom);
}

/** Place the liquid pill indicator under the active venue button. */
function placeVenueIndicator({ instant = false, targetBtn = null } = {}) {
  const nav = trigger();
  const ind = nav?.querySelector(":scope > .vs-ind");
  const btn = targetBtn || nav?.querySelector('.vs-btn[aria-current="page"]');
  if (!ind || !btn || !btn.offsetWidth) return;
  slideTo(ind, { x: btn.offsetLeft, y: btn.offsetTop, w: btn.offsetWidth, h: btn.offsetHeight }, { axis: "x", instant });
  ind.classList.add("is-placed");
}

function showKulturhusNewDot(nav, access) {
  const btn = nav?.querySelector('.vs-btn[data-page="kulturhus"]');
  if (!btn) return;
  btn.querySelector(".vs-new")?.remove();
  if (currentPage() === "kulturhus") {
    try { localStorage.setItem(KULTURHUS_VISITED_KEY, "1"); } catch { /* ignore */ }
    return;
  }
  const state = pageState(access, "kulturhus");
  if (state !== "open") return;
  let visited = false;
  try { visited = localStorage.getItem(KULTURHUS_VISITED_KEY) === "1"; } catch { /* ignore */ }
  if (visited) return;
  const tag = document.createElement("span");
  tag.className = "vs-new";
  tag.textContent = lang() === "en" ? "NEW" : "NY";
  tag.setAttribute("aria-hidden", "true");
  btn.append(tag);
}

/**
 * Hydrate the 1-click venue switcher in #pages. Pages this account opens
 * stay direct links with a liquid slide transition; a locked page shows a
 * lock/clock badge and opens the access popover so the user can ask Fredde.
 */
function paintSwitch(access) {
  const nav = trigger();
  if (!nav) return;
  for (const btn of nav.querySelectorAll(".vs-btn[data-page]")) {
    const page = btn.dataset.page;
    const state = pageState(access, page);
    btn.dataset.state = state;
    if (state === "here") btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
    btn.href = pageHref(page);
    btn.querySelector(".vs-badge")?.remove();
    if (state === "ask" || state === "asked") {
      const badge = document.createElement("span");
      badge.className = `vs-badge vs-badge-${state}`;
      badge.innerHTML = state === "asked" ? ICON.wait : ICON.lock;
      badge.title = pageAccessText(state === "asked" ? "asked" : "noAccess");
      btn.append(badge);
      btn.setAttribute("aria-haspopup", "menu");
    } else {
      btn.removeAttribute("aria-haspopup");
    }
  }
  showKulturhusNewDot(nav, access);
  placeVenueIndicator();
  warmOpenPages(nav);
}

/**
 * Fetch the other venue's page ahead (Chrome's speculation rules), so a
 * tap only waits for its own data. Prefetch, not prerender: a prerendered
 * page would boot before the tap and miss the switch it arrives from.
 */
function warmOpenPages(nav) {
  if (!window.HTMLScriptElement?.supports?.("speculationrules") || navigator.connection?.saveData) return;
  const urls = [...nav.querySelectorAll('.vs-btn[data-state="open"]')].map((b) => b.href);
  const key = urls.join(" ");
  let rules = document.getElementById("venueRules");
  if (rules?.dataset.urls === key) return;
  rules?.remove();
  if (!urls.length) return;
  rules = document.createElement("script");
  rules.id = "venueRules";
  rules.type = "speculationrules";
  rules.dataset.urls = key;
  rules.textContent = JSON.stringify({ prefetch: [{ source: "list", urls, eagerness: "immediate" }] });
  document.head.append(rules);
}

function consumeArrival(nav) {
  const cur = currentPage();
  if (cur === "kulturhus") {
    try { localStorage.setItem(KULTURHUS_VISITED_KEY, "1"); } catch { /* ignore */ }
  }
  let navState = null;
  try {
    navState = JSON.parse(sessionStorage.getItem(VENUE_NAV_KEY) || "null");
    sessionStorage.removeItem(VENUE_NAV_KEY);
  } catch { /* ignore */ }
  const fresh = navState && navState.to === cur && PAGES.includes(navState.from) && navState.from !== cur && Date.now() - navState.at < VENUE_NAV_TTL_MS;
  const fromBtn = fresh ? nav.querySelector(`.vs-btn[data-page="${navState.from}"]`) : null;
  const toBtn = nav.querySelector(`.vs-btn[data-page="${cur}"]`);

  if (fresh) venueArrivedFrom = navState.from;
  if (fresh && fromBtn && toBtn && !reducedMotion()) {
    const dir = PAGES.indexOf(cur) > PAGES.indexOf(navState.from) ? "forward" : "back";
    document.documentElement.dataset.venueEnter = dir;
    // The pill started sliding on the tap. When the page came back fast,
    // finish that slide here. After a slow load it has already landed.
    const midSlide = Date.now() - navState.at < 320;
    placeVenueIndicator({ instant: true, targetBtn: midSlide ? fromBtn : toBtn });
    requestAnimationFrame(() => {
      if (midSlide) placeVenueIndicator({ instant: false, targetBtn: toBtn });
      toBtn.classList.add("is-pop");
      setTimeout(() => toBtn.classList.remove("is-pop"), 560);
    });
    setTimeout(() => {
      delete document.documentElement.dataset.venueEnter;
    }, 460);
  } else {
    delete document.documentElement.dataset.venueEnter;
    placeVenueIndicator({ instant: true });
  }
}

// Leave navigation to the anchor, with no delay. The outgoing programme
// stays readable while the next page loads; only the pill moves, so the
// tap answers at once.
function rememberSwitch(nav, btn) {
  try {
    sessionStorage.setItem(VENUE_NAV_KEY, JSON.stringify({ from: currentPage(), to: btn.dataset.page, at: Date.now() }));
  } catch { /* Storage can be disabled. The link still works. */ }
  for (const b of nav.querySelectorAll(".vs-btn[data-page]")) {
    if (b === btn) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  placeVenueIndicator({ targetBtn: btn });
}

export function initPageSwitch() {
  const nav = trigger();
  if (!nav || nav.dataset.switchReady) return;
  nav.dataset.switchReady = "1";

  if (!nav.querySelector(":scope > .vs-ind")) {
    const ind = document.createElement("span");
    ind.className = "vs-ind";
    ind.setAttribute("data-js-style", "");
    ind.setAttribute("aria-hidden", "true");
    nav.prepend(ind);
  }

  consumeArrival(nav);

  nav.addEventListener("click", (e) => {
    const btn = e.target.closest(".vs-btn[data-page]");
    if (!btn || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const state = btn.dataset.state;
    if (state === "here") {
      e.preventDefault();
      if (scrollY > 12) scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
      return;
    }
    if (state === "ask" || state === "asked") {
      e.preventDefault();
      openPageAccess(e);
      return;
    }
    rememberSwitch(nav, btn);
  });

  // Restore clean state if the user comes back via bfcache.
  addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    getPageAccess({ fresh: true }).then(paintSwitch);
    placeVenueIndicator({ instant: true });
  });
  addEventListener("resize", () => placeVenueIndicator({ instant: true }));
  document.fonts?.ready?.then(() => placeVenueIndicator());
  document.addEventListener("page-access-changed", (e) => {
    if (e.detail) paintSwitch(e.detail);
  });
  getPageAccess().then(paintSwitch);
}
