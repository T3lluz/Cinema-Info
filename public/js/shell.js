/** Navigation, appearance and device behaviour shared by both venues. */
import {
  S, els, hooks, APP_VERSION, DARK_MQ, WIDE_MQ, t, formatClock, barHeight, headerHeight, reducedMotion, savePrefs,
} from "./core.js?v=dev";
import { slideTo, syncHScroll, hapticTick } from "./ui.js?v=dev";
import { playRipple } from "./ripple.js?v=dev";
import { moveDayIndicator, centerSelectedChip, updateJumpToday } from "./day-strip.js?v=dev";

export function activateTab(tab, { initial = false } = {}, jumpToday) {
  const scrollMemory = S.current.scroll;
  const order = Object.keys(els.views);
  if (!order.includes(tab)) return;
  const prev = S.activeTab;
  if (!initial && prev === tab) {
    // Tapping the tab you are on: on Days, straight back to today (one
    // tap, wherever the page is scrolled); otherwise back to the top.
    popTabIcon(tab);
    if (tab === "day" && jumpToday()) return;
    if (window.scrollY > 4) window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
    return;
  }
  if (!initial) {
    scrollMemory[prev] = window.scrollY;
    if (prev === "day") scrollMemory.dayKey = S.selectedDay;
  }
  S.activeTab = tab;
  savePrefs();
  document.body.dataset.tab = tab;

  for (const [key, view] of Object.entries(els.views)) view.hidden = key !== tab;
  for (const btn of els.tabbar.querySelectorAll(".tab:not([hidden])")) {
    const on = btn.dataset.tab === tab;
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
  }
  moveTabIndicator({ instant: initial });
  if (!initial) popTabIcon(tab);

  const view = els.views[tab];
  if (initial) view.classList.remove("is-entering");
  if (!initial && !reducedMotion()) {
    // Slide in from the side the tab sits on, the way the indicator moves.
    view.dataset.dir = order.indexOf(tab) > order.indexOf(prev) ? "next" : "prev";
    view.classList.remove("is-entering");
    void view.offsetWidth;
    view.classList.add("is-entering");
    clearTimeout(view._enter);
    view._enter = setTimeout(() => view.classList.remove("is-entering"), 700);
  }

  hooks.render();
  if (tab === "day") {
    // The strip could not be measured while hidden; seat it now.
    requestAnimationFrame(() => {
      moveDayIndicator({ instant: true });
      centerSelectedChip("auto");
      updateJumpToday();
      syncHScroll();
    });
  }
  if (!initial) {
    // Back on Days but on another day than you left (a day picked from
    // Stats, say): its top, not wherever the old day was scrolled to.
    const otherDay = tab === "day" && scrollMemory.dayKey !== S.selectedDay;
    window.scrollTo(0, otherDay ? 0 : scrollMemory[tab] || 0);
  }
  hooks.headerChanged();

  return true;
}

function moveTabIndicator({ instant = false } = {}) {
  const ind = els.tabIndicator;
  const btn = els.tabbar?.querySelector('.tab:not([hidden])[aria-selected="true"]');
  if (!ind || !btn) return;
  slideTo(
    ind,
    { x: btn.offsetLeft, y: btn.offsetTop, w: btn.offsetWidth, h: btn.offsetHeight },
    // The bar is a row on phones and a column (the rail) on desktop.
    { axis: WIDE_MQ.matches ? "y" : "x", instant }
  );
  ind.classList.add("is-placed");
}

/** The tab's icon plays its little animation (and again on a re-tap). */
function popTabIcon(tab) {
  if (reducedMotion()) return;
  const btn = els.tabbar?.querySelector(`.tab[data-tab="${tab}"]`);
  if (!btn) return;
  btn.classList.remove("is-pop");
  void btn.offsetWidth;
  btn.classList.add("is-pop");
  clearTimeout(btn._pop);
  btn._pop = setTimeout(() => btn.classList.remove("is-pop"), 900);
}

export function setupTabs(retry) {
  els.tabbar.addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (btn) hooks.setTab(btn.dataset.tab);
  });
  // Arrow keys move between tabs, as a tablist should.
  els.tabbar.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    const tabs = [...els.tabbar.querySelectorAll(".tab:not([hidden])")];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const d = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = e.key === "Home" ? tabs[0] : e.key === "End" ? tabs.at(-1) : tabs[(i + d + tabs.length) % tabs.length];
    if (next === tabs[i]) return;
    next.focus();
    hooks.setTab(next.dataset.tab);
  });
  const ro = "ResizeObserver" in window ? new ResizeObserver(() => moveTabIndicator({ instant: true })) : null;
  ro?.observe(els.tabbar);
  window.addEventListener("resize", () => moveTabIndicator({ instant: true }));
  document.fonts?.ready?.then(() => moveTabIndicator({ instant: true }));

  document.addEventListener("click", (e) => {
    if (e.target.closest('[data-action="retry"]')) retry();
  });
}

/* —— Status chip ————————————————————————————————————————————————————— */

function statusLabel(kind, time) {
  if (kind === "live") return t("statusLive", { time });
  if (kind === "snapshot" || kind === "stale") return t("statusSnapshot", { time });
  if (kind === "offline") return t("statusOffline");
  if (kind === "error") return t("statusError");
  return t("statusLoading");
}

export function renderStatus() {
  const btn = els.statusBtn;
  if (!btn) return;
  const { status, lastLiveAt, busy } = S.current;
  let kind = status.kind;
  // Live but quiet for a while (DX slow or unreachable): stop claiming it.
  if (kind === "live" && Date.now() - lastLiveAt > 3 * 60_000) kind = "stale";
  btn.dataset.kind = kind;
  btn.classList.toggle("is-busy", busy > 0);
  btn.setAttribute("aria-busy", String(busy > 0));
  const time = status.at ? formatClock(new Date(status.at)) : "";
  if (time && ["snapshot", "stale", "live"].includes(kind)) btn.dataset.time = time;
  else delete btn.dataset.time;
  const label = statusLabel(kind, time);
  btn.title = label;
  if (els.statusText.textContent !== label) els.statusText.textContent = label;
  btn.setAttribute("aria-label", t("statusAria", { status: label }));
}

export function setupStatus(refreshAll) {
  els.statusBtn?.addEventListener("click", refreshAll);
}

/* —— Theme & language ——————————————————————————————————————————————— */

const THEME_COLORS = { light: "#f4f2ef", dark: "#0c0c0e" };

export function applyTheme(next, { silent = false } = {}) {
  S.theme = next;
  const resolved = next === "system" ? (DARK_MQ.matches ? "dark" : "light") : next;
  const root = document.documentElement;
  if (!silent && !reducedMotion()) {
    root.classList.add("theme-anim");
    clearTimeout(applyTheme._t);
    applyTheme._t = setTimeout(() => root.classList.remove("theme-anim"), 420);
  }
  root.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLORS[resolved];
}

export function applyLanguage() {
  document.documentElement.lang = S.lang === "en" ? "en" : "nb";
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-aria]")) el.setAttribute("aria-label", t(el.dataset.i18nAria));
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
  }
  renderStatus();
  requestAnimationFrame(() => moveTabIndicator({ instant: true }));
}

/* —— Pull to refresh ————————————————————————————————————————————————
 * The DailyDash way: no spinner. The page under the header follows the
 * finger, a light tick every tenth of the way, a firmer click the moment
 * a release would refresh. Let go there and the page springs back, the
 * programme and every live figure are read again, and the liquid ripple
 * runs out from the header — the only sign it ran. The browser's own
 * pull-to-refresh is switched off (overscroll-behavior) so it cannot
 * reload the page.
 */
const PULL_THRESHOLD = 72;
const PULL_TICKS = 10;
const PULL_FOLLOW = 0.6;

export function setupPullToRefresh(reloadAll, isSheetOpen) {
  const root = document.documentElement;
  let startY = 0;
  let startX = 0;
  let mode = "idle"; // idle | pending | pull
  let lastTick = 0;
  let armed = false;
  let settleTimer;

  const set = (y) => {
    root.style.setProperty("--pull-y", `${(y * PULL_FOLLOW).toFixed(1)}px`);
    const fraction = y / PULL_THRESHOLD;
    const tick = Math.min(PULL_TICKS, Math.floor(fraction * PULL_TICKS));
    if (fraction >= 1) {
      if (!armed) {
        // Past the point of no return: the click, and the wave starts
        // running out from the header under the finger, as in DailyDash.
        hapticTick("medium");
        playRipple({ follow: true });
      }
      armed = true;
    } else {
      if (armed) armed = false;
      if (tick > lastTick) hapticTick("light");
    }
    lastTick = tick;
  };

  document.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return end(false);
      if (isSheetOpen() || document.querySelector("dialog[open]")) return;
      if (window.scrollY > 0 || e.target.closest?.(".tl-scroll, .ku-track, .carousel, .day-strip, .cast, .sheet, .tabbar, input, textarea, select")) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      mode = "pending";
    },
    { passive: true }
  );
  document.addEventListener(
    "touchmove",
    (e) => {
      if (mode !== "pending" && mode !== "pull") return;
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;
      if (mode === "pending") {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          mode = "idle";
          return;
        }
        if (dy < 8 || window.scrollY > 0) return;
        clearTimeout(settleTimer);
        mode = "pull";
        lastTick = 0;
        armed = false;
        root.classList.remove("is-pull-settling");
        root.classList.add("is-pulling");
      }
      set(Math.max(0, Math.min(140, (dy - 8) * 0.5)));
    },
    { passive: true }
  );
  const end = (commit) => {
    if (mode !== "pull") {
      if (mode === "pending") mode = "idle";
      return;
    }
    mode = "idle";
    const go = commit && armed;
    armed = false;
    root.classList.remove("is-pulling");
    root.classList.add("is-pull-settling");
    root.style.setProperty("--pull-y", "0px");
    const settle = reducedMotion() ? 0 : 420;
    settleTimer = setTimeout(() => {
      root.classList.remove("is-pull-settling");
      root.style.removeProperty("--pull-y");
    }, settle);
    if (!go) return;
    hapticTick("strong");
    reloadAll().catch(() => {});
  };
  document.addEventListener("touchend", () => end(true), { passive: true });
  document.addEventListener("touchcancel", () => end(false), { passive: true });
}

/* —— Chrome ————————————————————————————————————————————————————————— */

/**
 * The header is one sheet of frosted glass (#headerGlass) behind the
 * brand row. A bar that pins under it — the day strip, or the stats
 * period switch — drops its own glass when it docks and the sheet grows
 * to cover it, so the two read as one panel with no seam between them.
 * The hairline and shadow sit at the bottom of the whole panel.
 */
function dockedBar() {
  if (S.activeTab === "day") return els.dayDock;
  return els.views?.[S.activeTab]?.querySelector(".period-bar") || null;
}

export function setupAppbarShadow() {
  const glass = document.getElementById("headerGlass");
  const root = document.documentElement.style;
  let queued = false;
  let joined = null;
  const update = () => {
    queued = false;
    const bar = barHeight();
    const scrolled = window.scrollY > 4;
    const dock = dockedBar();
    const docked =
      scrolled && dock?.offsetHeight > 0 && dock.getBoundingClientRect().top <= bar + 0.5 ? dock : null;
    if (joined && joined !== docked) joined.classList.remove("is-docked");
    docked?.classList.add("is-docked");
    joined = docked;
    root.setProperty("--glass-h", `${bar + (docked ? docked.offsetHeight : 0)}px`);
    glass?.classList.toggle("is-scrolled", scrolled);
  };
  // Sticky pieces below the bars (stats period, desktop day summary, the
  // pull-to-refresh bubble) need their real heights, which change per tab.
  const measure = () => {
    root.setProperty("--bar-h", `${barHeight()}px`);
    root.setProperty("--appbar-h", `${headerHeight()}px`);
    update();
  };
  if ("ResizeObserver" in window && els.appbar) {
    const ro = new ResizeObserver(measure);
    ro.observe(els.appbar);
    if (els.dayDock) ro.observe(els.dayDock);
  }
  measure();
  hooks.headerChanged = measure;
  window.addEventListener(
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(update);
    },
    { passive: true }
  );
}

/* —— Keep the screen on ——————————————————————————————————————————————— */

let wakeLock = null;

export async function applyWakeLock() {
  if (!("wakeLock" in navigator)) return;
  if (S.keepAwake && document.visibilityState === "visible") {
    if (wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    } catch {
      wakeLock = null;
    }
  } else if (wakeLock) {
    try {
      await wakeLock.release();
    } catch {
      /* already gone */
    }
    wakeLock = null;
  }
}

/* —— Install ————————————————————————————————————————————————————————— */

let installPrompt = null;

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}

export function installState() {
  if (isStandalone()) return "installed";
  if (installPrompt) return "available";
  if (/iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  return "none";
}

export async function promptInstall() {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  try {
    await prompt.prompt();
    await prompt.userChoice;
  } catch {
    /* dismissed */
  }
  if (S.activeTab === "settings") hooks.render();
}

export function setupInstall() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    if (S.activeTab === "settings") hooks.render();
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    if (S.activeTab === "settings") hooks.render();
  });
}

/** Which build a worker serves. "" when it does not say (one from before it could). */
function workerBuild(worker) {
  return new Promise((resolve) => {
    if (!worker) return resolve("");
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(""), 3000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(String(e.data || ""));
    };
    worker.postMessage({ type: "build" }, [channel.port2]);
  });
}

/* Both venues use the same worker. Check the build that actually took
 * control, including when a download finishes during a manual check. */
export let lastInput = Date.now();

export function setupUpdates(path, sheetOpen, saveView) {
  const touched = () => { lastInput = Date.now(); };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    addEventListener(type, touched, { passive: true, capture: true });
  }
  addEventListener("pageshow", e => { if (e.persisted) touched(); });
  const worker = navigator.serviceWorker;
  if (!worker) return;
  if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
    worker.getRegistration(path).then(reg => reg?.unregister()).catch(() => {});
    return;
  }

  const registration = worker.register(path).catch(() => null);
  let outdated = false;
  let reloading = false;
  const apply = (manual = false) => {
    if (!outdated || reloading || navigator.onLine === false) return false;
    if (sheetOpen() || document.querySelector("dialog[open]")) return false;
    if (!manual && !document.hidden && (Date.now() - lastInput < 45000 ||
        document.activeElement?.matches("input, textarea, select") ||
        document.documentElement.classList.contains("is-pulling"))) return false;
    reloading = true;
    saveView();
    location.reload();
    return true;
  };

  const inspect = async (active, manual) => {
    const build = await workerBuild(active).catch(() => "");
    if (!build) return "unavailable";
    outdated = build !== APP_VERSION;
    if (!outdated) return "current";
    return apply(manual) ? "updating" : "pending";
  };
  worker.addEventListener("controllerchange", () => inspect(worker.controller, false));
  // A phone unlocked after a deploy finds the new worker only now. Count
  // the return as a touch so it doesn't reload under the reader.
  let lastCheck = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return apply();
    touched();
    if (Date.now() - lastCheck > 600000) check(false);
  });
  setInterval(() => { if (!document.hidden) apply(); }, 5000);
  const check = async (manual) => {
    lastCheck = Date.now();
    const reg = await registration;
    if (!reg || navigator.onLine === false) return "unavailable";
    if (manual && apply(true)) return "updating";
    try {
      await reg.update();
      const next = reg.installing || reg.waiting;
      if (!manual) return;
      if (next) {
        await new Promise(resolve => {
          const done = () => {
            clearTimeout(timer);
            next.removeEventListener("statechange", changed);
            resolve();
          };
          const changed = () => {
            if (["activated", "redundant"].includes(next.state)) done();
          };
          const timer = setTimeout(done, 20000);
          next.addEventListener("statechange", changed);
          changed();
        });
        if (next.state === "redundant") return "unavailable";
        if (next.state !== "activated") return "pending";
      }
      return inspect(reg.active, true);
    } catch {
      return "unavailable";
    }
  };
  hooks.checkUpdate = () => check(true);
  setInterval(() => { if (!document.hidden && Date.now() - lastCheck > 600000) check(false); }, 60000);
}
