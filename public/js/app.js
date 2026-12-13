/**
 * Buen Info, cinema schedule.
 *
 * This is the entry point: it reads the settings, wires the modules
 * together through `hooks`, runs the five-second beat that keeps every
 * number live, and handles what makes it feel like an installed app —
 * tabs, pull to refresh, the back gesture, updates, keeping the screen on.
 */
import {
  S,
  els,
  hooks,
  seatState,
  APP_VERSION,
  TAB_ORDER,
  DARK_MQ,
  SEATS_OPEN_MQ,
  t,
  icon,
  escapeHtml,
  todayKey,
  loadPrefs,
  savePrefs,
} from "./core.js?v=dev";
import {
  BEAT_MS,
  PROGRAM_RECHECK_MS,
  load,
  reloadProgramIfChanged,
  refreshLive,
  syncScanned,
  enrichVisibleDay,
  refreshForTab,
  programDays,
  setStatus,
  isDone,
} from "./data.js?v=dev";
import {
  patchList,
  setupHaptics,
  setupTapRescue,
  setupMotion,
  setupHScroll,
  syncHScroll,
  toast,
} from "./ui.js?v=dev";
import {
  activateTab, workerBuild, setupTabs, renderStatus, setupStatus, applyTheme, applyLanguage,
  setupPullToRefresh, setupAppbarShadow, applyWakeLock, installState, promptInstall, setupInstall,
} from "./shell.js?v=dev";
import { initPageSwitch, pageAccessIsOpen, arrivedFromVenueSwitch } from "./page-access.js?v=dev";
import { captureBootNoticeState, initReleases } from "./releases.js?v=dev";
import { setupSeatCharts, refreshOpenSeatCharts } from "./seats.js?v=dev";
import { pullServerLive } from "./live.js?v=dev";
import {
  renderDay,
  renderDayStrip,
  markDoneDays,
  setupDaySwipe,
  setupDayInteractions,
  focusShow,
  goToDay,
  selectDay,
  stepDay,
} from "./day.js?v=dev";
import { renderMovies, setupMovies, focusSearch, refreshSearchLanguage } from "./movies.js?v=dev";
import { renderStats, setupStats } from "./stats.js?v=dev";
import { renderSettings, setupSettings } from "./settings.js?v=dev";
import { armRipple, playRipple, warmRipple } from "./ripple.js?v=dev";
import { openMovie, setupSheet, isSheetOpen, refreshSheet } from "./sheet.js?v=dev";

/** A selection left longer ago than this is not restored: open on today. */
const RESUME_MS = 30 * 60 * 1000;

/** What the page looked like just before it reloaded itself for an update. */
const RESUME_KEY = "cinemaInfoResume";
const resume = takeResume();

function takeResume() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(RESUME_KEY) || "null");
    sessionStorage.removeItem(RESUME_KEY);
    // Generous: iOS can hold a reload started in the background until the
    // app is opened again. Read once, so an old one is never reused.
    return saved && Date.now() - saved.at < RESUME_MS ? saved : null;
  } catch {
    return null;
  }
}

/** The scroll position and search an update's reload left behind. */
function restoreView() {
  if (resume.q && els.searchInput) {
    els.searchInput.value = resume.q;
    els.searchInput.dispatchEvent(new Event("input"));
  }
  if (!(resume.y > 0)) return;
  // Seat charts and live captions fill in after the first paint and push
  // the page down. Follow them back to the spot for a few seconds, until
  // someone touches the page.
  const since = Date.now();
  const place = () => {
    if (lastInput > since) return ro?.disconnect();
    window.scrollTo(0, resume.y);
  };
  const ro = "ResizeObserver" in window ? new ResizeObserver(place) : null;
  ro?.observe(document.body);
  setTimeout(() => ro?.disconnect(), 5000);
  place();
}

function boot() {
  captureBootNoticeState();
  collectElements();
  const prefs = loadPrefs();
  const fresh = Date.now() - (Number(prefs.selectedDayAt) || 0) < RESUME_MS;
  // Carried over a reload or a relaunch just after midnight, so a screen
  // that was on the old day still rolls to the new one.
  S.sessionDay = resume?.today || (fresh && prefs.sessionDay) || todayKey();
  const wanted = new URLSearchParams(location.search).get("tab");
  S.selectedDay = fresh ? prefs.selectedDay || "" : "";
  S.activeTab = TAB_ORDER.includes(wanted) ? wanted : fresh && TAB_ORDER.includes(prefs.activeTab) ? prefs.activeTab : "day";
  S.lang = prefs.lang === "en" ? "en" : "nb";
  S.theme = ["light", "dark", "system"].includes(prefs.theme) ? prefs.theme : "system";
  S.showSeatNumbers = prefs.showSeatNumbers !== false;
  S.hapticsOn = prefs.haptics !== false;
  S.keepAwake = prefs.keepAwake === true;
  S.statsPeriod = prefs.statsPeriod === "month" ? "month" : "week";
  S.rippleOn = prefs.ripple !== false;
  if (resume) {
    // Reloaded for an update: back exactly where it was.
    if (TAB_ORDER.includes(resume.tab)) S.activeTab = resume.tab;
    if (resume.day) S.selectedDay = resume.day;
    for (const id of resume.seats || []) seatState.open.add(id);
  }
  if (wanted) {
    // A home-screen shortcut opened us; don't keep the tab in the URL.
    const url = new URL(location.href);
    url.searchParams.delete("tab");
    history.replaceState(history.state, "", url);
  }

  wireHooks();
  applyTheme(S.theme, { silent: true });
  DARK_MQ.addEventListener?.("change", () => {
    if (S.theme === "system") applyTheme("system");
  });
  applyLanguage();

  setupHaptics();
  setupTapRescue();
  setupMotion();
  setupHScroll();
  setupSeatCharts();
  setupDayInteractions();
  setupDaySwipe();
  setupMovies();
  setupStats();
  setupSettings();
  initPageSwitch();
  setupSheet();
  setupTabs(reloadAll);
  setupStatus(refreshAll);
  setupPullToRefresh(reloadAll, isSheetOpen);
  setupKeyboard();
  setupAppbarShadow();
  setupConnectivity();
  setupServiceWorker();
  setupInstall();

  setTab(S.activeTab, { initial: true });

  setInterval(liveBeat, BEAT_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    // A phone in a pocket runs no beats; pick straight up again. The beat
    // also rolls the day over, once the old day's last film has ended.
    liveBeat();
    applyWakeLock();
    maybeCheckUpdate();
  });
  SEATS_OPEN_MQ.addEventListener?.("change", () => {
    if (S.activeTab === "day") renderDay();
  });

  start();
}

/** Resolves the first time a real page (not the skeleton) is on screen. */
let firstPaint = null;
const firstPainted = new Promise((resolve) => (firstPaint = resolve));

async function start() {
  // The opening ripple, once the first real page is on screen. Not after
  // an update's reload or a liquid venue switch.
  armRipple(firstPainted, { intro: !resume && !arrivedFromVenueSwitch() });
  if (resume) firstPainted.then(() => requestAnimationFrame(restoreView));
  // The Movies tab, built ahead while the app is idle, posters and all.
  firstPainted.then(() => {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    idle(() => S.activeTab !== "movies" && renderMovies({ background: true }), { timeout: 4000 });
    // And the ripple's WebGL, so the first pull does not stutter making it.
    idle(warmRipple, { timeout: 6000 });
    initReleases();
  });
  await load({ forceLive: true });
  applyWakeLock();
  // Backfill check-in counts for every day in the background, so flipping
  // back to yesterday already has numbers.
  syncScanned({ quiet: true }).catch((err) => console.warn("Scan backfill failed", err));
}

function collectElements() {
  const $ = (id) => document.getElementById(id);
  Object.assign(els, {
    app: $("app"),
    appbar: $("appbar"),
    statusBtn: $("statusBtn"),
    statusText: $("statusText"),
    dayDock: $("dayDock"),
    dayBar: $("dayBar"),
    dayTabs: $("dayTabs"),
    jumpTodayBtn: $("jumpTodayBtn"),
    tabbar: $("tabbar"),
    tabIndicator: document.querySelector(".tab-indicator"),
    pager: $("pager"),
    dayPage: $("dayPage"),
    dayGhost: $("dayGhost"),
    moviesHead: $("moviesHead"),
    moviesBody: $("moviesBody"),
    searchInput: $("searchInput"),
    searchClear: $("searchClear"),
    searchResults: $("searchResults"),
    statsContent: $("statsContent"),
    settingsContent: $("settingsContent"),
    sheet: $("sheet"),
    sheetPanel: document.querySelector("#sheet .sheet-panel"),
    sheetBody: $("sheetBody"),
    toasts: $("toasts"),
    views: {
      day: $("view-day"),
      movies: $("view-movies"),
      stats: $("view-stats"),
      settings: $("view-settings"),
    },
  });
}

function wireHooks() {
  hooks.render = renderActive;
  hooks.renderStatus = renderStatus;
  hooks.programChanged = () => renderDayStrip();
  hooks.loadError = showLoadError;
  hooks.goToShow = focusShow;
  hooks.goToDay = goToDay;
  hooks.openMovie = openMovie;
  hooks.setTab = setTab;
  hooks.applyTheme = applyTheme;
  hooks.languageChanged = () => {
    applyLanguage();
    renderDayStrip();
    refreshSearchLanguage();
    renderActive();
  };
  hooks.applyWakeLock = applyWakeLock;
  hooks.installState = installState;
  hooks.install = promptInstall;
  hooks.checkUpdate = () => checkUpdate({ apply: true });
  hooks.pullLive = pullServerLive;
}

/* —— Rendering ———————————————————————————————————————————————————— */

function renderActive() {
  if (!S.state?.shows) return;
  if (S.activeTab === "day") renderDay();
  else if (S.activeTab === "movies") renderMovies();
  else if (S.activeTab === "stats") renderStats();
  else renderSettings();
  refreshSheet();
  syncHScroll();
  firstPaint?.();
  firstPaint = null;
}

function showLoadError(message) {
  patchList(els.dayPage, [
    {
      key: "error",
      html: `<div class="empty is-error">
        <span class="empty-icon">${icon("offline")}</span>
        <p class="empty-title">${escapeHtml(message)}</p>
        <button type="button" class="btn btn-primary" data-action="retry">${escapeHtml(t("retry"))}</button>
      </div>`,
    },
  ]);
}

/* —— Beat ——————————————————————————————————————————————————————————
 * Every beat: redraw what the clock has moved (progress bars, the
 * now-line, a showing that just finished), then send off whatever
 * figures have come due. Each job skips a beat if its last run is still
 * going, so a slow purchase list never queues up behind itself.
 */
const beatJobs = new Set();

function beatJob(name, run) {
  if (beatJobs.has(name)) return;
  beatJobs.add(name);
  Promise.resolve()
    .then(run)
    .catch((err) => console.warn(`Live beat (${name}) failed`, err))
    .finally(() => beatJobs.delete(name));
}

function liveBeat() {
  if (document.visibilityState !== "visible") return;
  // A screen left on at the box office is never hidden, so it looks for
  // a new build from here as well, and takes it once nobody is using it.
  maybeCheckUpdate();
  if (applyUpdateIfQuiet()) return;
  if (!S.state?.shows) return;
  rollToTodayIfStale();
  renderActive();
  markDoneDays();
  renderStatus();
  beatJob("program", async () => {
    if (Date.now() - S.lastProgramAt < PROGRAM_RECHECK_MS) return;
    await reloadProgramIfChanged();
  });
  // The server's answer first: whatever it covered is stamped fresh, so
  // the three reads below only go to DX for what it left out.
  const pulled = pullServerLive();
  beatJob("live", () => pulled.then(() => refreshLive({ quiet: true })));
  beatJob("scan", () => pulled.then(() => syncScanned({ quiet: true })));
  beatJob("seats", () => pulled.then(() => refreshOpenSeatCharts({ quiet: true })));
}

/**
 * Once the date has changed, move a screen that was on today to the new
 * today: a phone that slept past midnight, or one kept on all night. It
 * waits for the old day's last showing to end, so a film running past
 * midnight stays on screen. Runs on the beat, which also runs on unlock.
 */
function rollToTodayIfStale() {
  const today = todayKey();
  if (today === S.sessionDay || !S.state?.shows) return;
  const now = new Date();
  if (S.state.shows.some((s) => s.dayKey === S.sessionDay && !isDone(s, now))) return;
  // Only a screen that was showing today follows it; a day picked on
  // purpose stays picked.
  const followed = S.selectedDay === S.sessionDay;
  S.sessionDay = today;
  if (followed && programDays().includes(today)) S.selectedDay = today;
  savePrefs();
  renderDayStrip();
  renderActive();
}

/* —— Tabs ——————————————————————————————————————————————————————————— */

function setTab(tab, options) {
  if (!activateTab(tab, options, () => {
    const today = todayKey();
    if (S.selectedDay === today || !programDays().includes(today)) return false;
    selectDay(today);
    return true;
  })) return;
  if (!S.state?.shows) return;
  if (tab === "day") {
    const stale =
      Date.now() - S.lastLiveAt > 60_000 ||
      S.state.shows.some((s) => s.dayKey === S.selectedDay && s.eventId && s.sold == null);
    if (stale) enrichVisibleDay().catch((err) => console.warn("Day enrich failed", err));
  }
}

/** One manual reload at a time; a second ask joins the one running. */
let manualReload = null;
function reloadAll() {
  manualReload ||= load({ forceLive: true }).finally(() => (manualReload = null));
  return manualReload;
}

/** Read everything again and let the ripple say so. Always answers the
 * tap, even while a background fetch (the one a day change starts, say)
 * is still running — that used to swallow it without a sign. */
async function refreshAll() {
  const done = reloadAll();
  playRipple();
  await done;
}

/* —— Keyboard ——————————————————————————————————————————————————————— */

function setupKeyboard() {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (isSheetOpen() || pageAccessIsOpen()) return;
    const key = e.key;
    if (S.activeTab === "day" && (key === "ArrowLeft" || key === "ArrowRight")) {
      if (e.target.closest?.(".tabbar, .seg")) return;
      e.preventDefault();
      stepDay(key === "ArrowRight" ? 1 : -1);
    } else if (key === "t" || key === "T") {
      goToDay(todayKey());
    } else if (key === "/") {
      e.preventDefault();
      setTab("movies");
      requestAnimationFrame(focusSearch);
    } else if (/^[1-4]$/.test(key)) {
      setTab(TAB_ORDER[Number(key) - 1]);
    } else if (key === "r" || key === "R") {
      refreshAll();
    }
  });
}

function setupConnectivity() {
  window.addEventListener("offline", () => {
    setStatus("offline");
    toast(t("offlineToast"), { id: "net", kind: "warn", timeout: 4000 });
  });
  window.addEventListener("online", () => {
    toast(t("backOnline"), { id: "net", timeout: 1800 });
    load({ forceLive: true, silent: true }).then(() => refreshForTab());
  });
}

/* —— Service worker & updates —————————————————————————————————————————
 * The worker serves the app offline. A deploy installs a new worker in
 * the background and it takes over at once. Nobody is asked to update:
 *
 * - Opening the app already runs the new build, since the worker fetches
 *   the page network first. When the worker that takes over reports the
 *   build this page runs, there is nothing to do.
 * - A page left open across a deploy reloads itself quietly: as soon as
 *   it goes to the background, or once nobody has touched it for
 *   IDLE_RELOAD_MS. Never with a film sheet or the feedback form open,
 *   and never offline. It comes back on the same tab, day, scroll
 *   position, unfolded seat charts and search, without the opening ripple.
 * - Settings → Check for updates applies one straight away.
 *
 * A snapshot refresh is not a new build (deploy/server/update.sh stamps
 * the last commit that changed the app), so the programme reaches an
 * open app through its own two-minute re-read, not through a reload.
 */
const IDLE_RELOAD_MS = 45_000;
const UPDATE_CHECK_MS = 10 * 60_000;
let swReg = null;
let lastUpdateCheck = 0;
let lastInput = Date.now();
/** A newer build has taken this page over; reload at the next quiet moment. */
let outdated = false;
/** Settings, waiting to hear whether the worker it found makes this page outdated. */
let checkWaiter = null;
let reloading = false;

function setupServiceWorker() {
  const touched = () => (lastInput = Date.now());
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    addEventListener(type, touched, { passive: true, capture: true });
  }
  // Coming back to the app (unlocking, switching to it, or the browser
  // restoring it from its back/forward cache) counts as a touch: someone
  // is about to read it. A phone unlocked after a deploy finds the new
  // worker only now, and must not reload under them a few seconds later
  // because the last real touch was before it went in a pocket.
  // (Registered before boot's own visibility handler, which runs a beat
  // straight away.)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") touched();
  });
  addEventListener("pageshow", (e) => e.persisted && touched());
  if (!("serviceWorker" in navigator)) return;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  if (local) {
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
    return;
  }
  navigator.serviceWorker
    .register("./sw.js")
    .then((reg) => {
      swReg = reg;
    })
    .catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", async () => {
    const build = await workerBuild(navigator.serviceWorker.controller);
    // The first install, or a deploy this page already loaded, changes
    // nothing. Anything else means this page runs an older build.
    if (build !== APP_VERSION) outdated = true;
    checkWaiter?.(outdated);
    if (document.visibilityState === "hidden") applyUpdateIfQuiet({ hidden: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") applyUpdateIfQuiet({ hidden: true });
  });
}

/** Reload for the new build, keeping what is on screen for the next page. */
function reloadQuietly() {
  if (reloading) return;
  reloading = true;
  try {
    sessionStorage.setItem(
      RESUME_KEY,
      JSON.stringify({
        at: Date.now(),
        tab: S.activeTab,
        day: S.selectedDay,
        today: S.sessionDay,
        y: Math.round(window.scrollY),
        seats: [...seatState.open],
        q: els.searchInput?.value || "",
      })
    );
  } catch {
    /* private mode: it reloads onto today instead */
  }
  location.reload();
}

/**
 * Reload for an update if nothing would be lost: no film sheet or
 * feedback form open, a connection to fetch the live figures again, and,
 * while the page is on screen, nobody touching it for IDLE_RELOAD_MS,
 * typing, or pulling. Going to the background needs only the first two.
 */
function applyUpdateIfQuiet({ hidden = false } = {}) {
  if (!outdated || reloading) return false;
  if (navigator.onLine === false) return false;
  if (isSheetOpen() || document.querySelector("dialog[open]")) return false;
  if (!hidden) {
    if (Date.now() - lastInput < IDLE_RELOAD_MS) return false;
    if (document.activeElement?.matches?.("input, textarea, select")) return false;
    if (document.documentElement.classList.contains("is-pulling")) return false;
  }
  reloadQuietly();
  return true;
}

/**
 * Look for a new build. From Settings (`apply`) it waits to see what the
 * check found and says so: "updating" (the page reloads now), "current",
 * "pending" (still downloading after 20 s) or "unavailable" (offline, or
 * nothing to ask).
 */
async function checkUpdate({ apply = false } = {}) {
  lastUpdateCheck = Date.now();
  if (apply && outdated) {
    reloadQuietly();
    return "updating";
  }
  if (!swReg || navigator.onLine === false) return "unavailable";
  try {
    await swReg.update();
  } catch {
    return "unavailable";
  }
  if (!apply) return "";
  if (!swReg.installing && !swReg.waiting) return "current";
  // A new worker is on its way: give it 20 s to take over and say whether
  // it serves anything newer than this page. One still downloading after
  // that applies the quiet way, by itself.
  const worker = swReg.installing || swReg.waiting;
  const behind = await new Promise((resolve) => {
    checkWaiter = resolve;
    setTimeout(() => resolve("slow"), 20_000);
    // An install that dies (a precache fetch failing on a weak signal)
    // leaves nothing on its way; say so rather than "downloading".
    worker?.addEventListener("statechange", () => worker.state === "redundant" && resolve("failed"));
  });
  checkWaiter = null;
  if (behind === "failed") return "unavailable";
  if (behind === "slow") return "pending";
  if (!behind) return "current";
  reloadQuietly();
  return "updating";
}

function maybeCheckUpdate() {
  if (Date.now() - lastUpdateCheck > UPDATE_CHECK_MS) checkUpdate();
}

// Last, so every const above is initialised before boot reads it.
boot();
