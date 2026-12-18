/**
 * Buen Info, cinema schedule.
 *
 * This is the entry point: it reads the settings, wires the modules
 * together through `hooks`, runs the five-second beat that keeps every
 * number live, and handles what makes it feel like an installed app —
 * tabs, pull to refresh, the back gesture, updates, keeping the screen on.
 */
import {
  S, kino, culture, reducedMotion,
  els,
  hooks,
  seatState,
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
  programDays,
  isDone,
} from "./data.js?v=dev";
import {
  patchList,
  setupHaptics,
  setupTapRescue,
  setupMotion,
  setupImageFallbacks,
  setupHScroll,
  syncHScroll,
  toast,
} from "./ui.js?v=dev";
import {
  activateTab, setupUpdates, lastInput, setupTabs, renderStatus, setupStatus, applyTheme, applyLanguage,
  setupPullToRefresh, setupAppbarShadow, applyWakeLock, installState, promptInstall, setupInstall,
} from "./shell.js?v=dev";
import { initPageSwitch, currentPage, pageHref, pageAccessText, PAGE_NAMES } from "./page-access.js?v=dev";
import * as house from "./kulturhus.js?v=dev";
import { clearLocalProgramme } from "./account.js?v=dev";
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
const resume = currentPage() === "kino" ? takeResume() : null;
const inKino = () => S.venue === "kino";
const sheetOpen = () => isSheetOpen() || house.isCultureSheetOpen();
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
let paintSwitch;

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
  if (!inKino()) return;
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
    if (!inKino() || lastInput > since) return ro?.disconnect();
    window.scrollTo(0, resume.y);
  };
  const ro = "ResizeObserver" in window ? new ResizeObserver(place) : null;
  ro?.observe(document.body);
  setTimeout(() => ro?.disconnect(), 5000);
  place();
}

function boot() {
  // pushState changes the base for relative manifest and icon URLs.
  for (const link of document.querySelectorAll('link[rel="manifest"], link[rel$="icon"]')) {
    link.href = new URL(link.getAttribute("href"), location.href).href;
  }
  captureBootNoticeState();
  collectElements();
  const prefs = loadPrefs();
  const fresh = Date.now() - (Number(prefs.selectedDayAt) || 0) < RESUME_MS;
  // Carried over a reload or a relaunch just after midnight, so a screen
  // that was on the old day still rolls to the new one.
  S.sessionDay = resume?.today || (fresh && prefs.sessionDay) || todayKey();
  const wanted = new URLSearchParams(location.search).get("tab");
  kino.selectedDay = fresh ? prefs.selectedDay || "" : "";
  kino.activeTab = TAB_ORDER.includes(wanted) ? wanted : fresh && TAB_ORDER.includes(prefs.activeTab) ? prefs.activeTab : "day";
  S.lang = prefs.lang === "en" ? "en" : "nb";
  S.theme = ["light", "dark", "system"].includes(prefs.theme) ? prefs.theme : "system";
  S.showSeatNumbers = prefs.showSeatNumbers !== false;
  S.hapticsOn = prefs.haptics !== false;
  S.keepAwake = prefs.keepAwake === true;
  S.statsPeriod = prefs.statsPeriod === "month" ? "month" : "week";
  S.rippleOn = prefs.ripple !== false;
  if (resume) {
    // Reloaded for an update: back exactly where it was.
    if (TAB_ORDER.includes(resume.tab)) kino.activeTab = resume.tab;
    if (resume.day) kino.selectedDay = resume.day;
    for (const id of resume.seats || []) seatState.open.add(id);
  }
  if (wanted === "day") kino.selectedDay = todayKey();
  if (wanted) {
    // A home-screen shortcut opened us; don't keep the tab in the URL.
    const url = new URL(location.href);
    url.searchParams.delete("tab");
    history.replaceState(history.state, "", url);
  }

  S.venue = currentPage();
  history.scrollRestoration = "manual";
  wireHooks();
  applyTheme(S.theme, { silent: true });
  DARK_MQ.addEventListener?.("change", () => {
    if (S.theme === "system") applyTheme("system");
  });
  applyLanguage();

  setupHaptics();
  setupTapRescue();
  setupMotion();
  setupImageFallbacks();
  setupHScroll();
  setupSeatCharts();
  setupDayInteractions();
  setupDaySwipe();
  setupMovies();
  setupStats();
  setupSettings();
  house.setup(prefs);
  paintSwitch = initPageSwitch({
    active: () => S.venue, switchTo, warm, denied: leaveApp,
    loaded: page => Boolean((page === "kino" ? kino : culture).state),
    unavailable: () => toast(pageAccessText("unavailable"), { kind: "warn", id: "access" }),
  });
  setupSheet();
  setupTabs(reloadAll);
  setupStatus(refreshAll);
  setupPullToRefresh(reloadAll, sheetOpen);
  setupKeyboard();
  setupConnectivity();
  setupUpdates(new URL("../sw.js", import.meta.url).href, sheetOpen, saveView);
  setupInstall();

  switchTo(S.venue, true);
  setupAppbarShadow();

  setInterval(liveBeat, BEAT_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    // A phone in a pocket runs no beats; pick straight up again. The beat
    // also rolls the day over, once the old day's last film has ended.
    if (inKino()) liveBeat();
    else house.refreshIfDue();
    applyWakeLock();
  });
  SEATS_OPEN_MQ.addEventListener?.("change", () => {
    if (S.activeTab === "day") renderDay();
  });

  armRipple(firstPainted, { intro: !resume && !location.hash });
  if (resume) firstPainted.then(() => requestAnimationFrame(restoreView));
  firstPainted.then(() => {
    idle(warmRipple, { timeout: 6000 });
    initReleases();
  });
  applyWakeLock();
}

let firstPaint;
const firstPainted = new Promise(resolve => { firstPaint = resolve; });
let kinoLoading;
let kinoStarted = false;
let stripDirty = true;

function loadKino(options) {
  kinoLoading ||= load(options).finally(() => { kinoLoading = null; });
  return kinoLoading;
}

// One read of the other programme, after the visible one has painted.
// No polling, movie enrichment or seat requests for a background venue.
function warm(page) {
  if (navigator.connection?.saveData) return;
  firstPainted.then(() => idle(() => {
    if (document.hidden || S.leaving || S.venue === page) return;
    if (page === "kino" && !kino.state) loadKino({ silent: true });
    if (page === "kulturhus" && !culture.state) house.refresh();
  }, { timeout: 2000 }));
}

async function leaveApp(destination = pageHref("kino")) {
  if (S.leaving) return;
  S.leaving = true;
  document.body.replaceChildren();
  await clearLocalProgramme();
  location.replace(destination);
}

function switchTo(page, initial = false) {
  if (S.leaving) return;
  if (!initial) {
    if (inKino()) hooks.leaveDay();
    else house.closeCultureSheet();
    S.current.scroll[S.activeTab] = window.scrollY;
    S.current.track = els.dayTabs.firstElementChild;
    S.current.today = els.dayTabs.dataset.today;
  }
  S.venue = page;
  document.title = PAGE_NAMES[page] + " | Buen Info";
  document.body.dataset.venue = page;
  const tabs = inKino() ? TAB_ORDER : house.tabs;
  for (const button of els.tabbar.querySelectorAll(".tab")) {
    button.hidden = !tabs.includes(button.dataset.tab);
    if (button.hidden) button.setAttribute("aria-selected", "false");
  }
  els.views = Object.fromEntries(tabs.map(tab => [tab, document.getElementById("view-" + tab)]));
  for (const view of document.querySelectorAll(".main > .view")) {
    if (!tabs.includes(view.id.slice(5))) view.hidden = true;
  }
  els.pager.hidden = !inKino();
  els.cultureDay.hidden = inKino();
  document.getElementById("notice").hidden = true;
  els.dayTabs.replaceChildren(...(S.current.track ? [S.current.track] : []));
  els.dayTabs.dataset.today = S.current.today || "";
  if (inKino()) {
    if (kino.state && stripDirty) {
      renderDayStrip();
      stripDirty = false;
    }
  } else house.prepare();
  renderStatus();
  setTab(S.activeTab, { initial: true });
  if (!initial) {
    window.scrollTo(0, S.current.scroll[S.activeTab] || 0);
    hooks.headerChanged();
    if (!reducedMotion()) {
      els.views[S.activeTab].animate?.(
        [{ opacity: .86, translate: (inKino() ? "-6px" : "6px") + " 0" }, { opacity: 1, translate: "0 0" }],
        { duration: 140, easing: "ease-out" }
      );
    }
  }
  if (!inKino()) {
    house.syncSheet();
    house.refreshIfDue();
    return;
  }
  const reconnecting = kino.status.kind === "offline" && navigator.onLine !== false;
  if (!kino.state || reconnecting) {
    loadKino({ forceLive: true }).then(ok => {
      if (!ok && inKino() && !kino.state && !S.leaving) showLoadError(t("loadError"));
    });
  }
  if (!kinoStarted) {
    kinoStarted = true;
    firstPainted.then(() => idle(() => {
      if (inKino() && !document.hidden && !navigator.connection?.saveData && S.activeTab !== "movies") {
        renderMovies({ background: true });
      }
    }, { timeout: 4000 }));
  }
  if (!initial && !reconnecting && kino.state && Date.now() - kino.lastLiveAt >= BEAT_MS) liveBeat(false);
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
    cultureDay: $("cultureDay"),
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
  });
}

function wireHooks() {
  hooks.render = renderActive;
  hooks.painted = () => {
    firstPaint?.();
    firstPaint = null;
  };
  hooks.renderStatus = renderStatus;
  hooks.accessDenied = leaveApp;
  hooks.renderKino = () => { if (inKino()) renderActive(); };
  hooks.seatNumbersChanged = () => house.syncSheet(true);
  hooks.programChanged = () => {
    stripDirty = !inKino();
    if (!stripDirty) renderDayStrip();
  };
  hooks.loadError = showLoadError;
  hooks.goToShow = id => { if (inKino()) focusShow(id); };
  hooks.goToDay = goToDay;
  hooks.openMovie = openMovie;
  hooks.setTab = setTab;
  hooks.applyTheme = applyTheme;
  hooks.languageChanged = () => {
    applyLanguage();
    paintSwitch();
    house.languageChanged();
    hooks.programChanged();
    refreshSearchLanguage();
    if (inKino()) renderActive();
  };
  hooks.applyWakeLock = applyWakeLock;
  hooks.installState = installState;
  hooks.install = promptInstall;
  hooks.pullLive = pullServerLive;
}

/* —— Rendering ———————————————————————————————————————————————————— */

function renderActive() {
  if (S.leaving) return;
  if (!inKino()) {
    house.draw();
    return;
  }
  if (!S.state?.shows) {
    if (S.activeTab === "settings") renderSettings();
    else if (kino.status.kind === "error" || kino.status.kind === "offline") showLoadError(t("loadError"));
    else if (S.activeTab !== "day") {
      const host = S.activeTab === "movies" ? els.moviesBody : els.statsContent;
      patchList(host, [{ key: "loading", html: '<div class="card skeleton-card is-short" aria-hidden="true"><i></i><i></i></div>' }]);
    }
    return;
  }
  if (S.activeTab === "day") renderDay();
  else if (S.activeTab === "movies") renderMovies();
  else if (S.activeTab === "stats") renderStats();
  else renderSettings();
  refreshSheet();
  syncHScroll(els.views[S.activeTab]);
  hooks.painted();
}

function showLoadError(message) {
  if (!inKino() || S.activeTab === "settings") return;
  const host = { day: els.dayPage, movies: els.moviesBody, stats: els.statsContent }[S.activeTab];
  patchList(host, [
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

function liveBeat(redraw = true) {
  if (S.leaving || !inKino() || document.visibilityState !== "visible") return;
  if (!S.state?.shows) return;
  rollToTodayIfStale();
  if (redraw) renderActive();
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
  if (!inKino()) return house.setTab(tab, options);
  if (!activateTab(tab, options, () => {
    const today = todayKey();
    if (S.selectedDay === today || !programDays().includes(today)) return false;
    selectDay(today);
    return true;
  })) return;
  if (!S.state?.shows) return;
  if (tab === "day" && !options?.initial) {
    const stale =
      Date.now() - kino.lastLiveAt > 60_000 ||
      S.state.shows.some((s) => s.dayKey === S.selectedDay && s.eventId && s.sold == null);
    if (stale) enrichVisibleDay().catch((err) => console.warn("Day enrich failed", err));
  }
}

function reloadAll() {
  return inKino() ? loadKino({ forceLive: true, manual: true }) : house.refresh();
}

/** Read everything again and let the ripple say so. Always answers the
 * tap, even while a background fetch (the one a day change starts, say)
 * is still running — that used to swallow it without a sign. */
async function refreshAll() {
  const done = reloadAll();
  playRipple();
  await done;
  if (house.isCultureSheetOpen()) house.refreshCultureSheetSeats();
}

/* —— Keyboard ——————————————————————————————————————————————————————— */

function setupKeyboard() {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (sheetOpen() || document.querySelector("dialog[open]")) return;
    const key = e.key;
    if (S.activeTab === "day" && (key === "ArrowLeft" || key === "ArrowRight")) {
      if (e.target.closest?.(".tabbar, .seg")) return;
      e.preventDefault();
      (inKino() ? stepDay : house.stepDay)(key === "ArrowRight" ? 1 : -1);
    } else if (key === "t" || key === "T") {
      if (inKino()) goToDay(todayKey());
      else {
        if (S.activeTab !== "day") setTab("day");
        house.selectDay();
      }
    } else if (key === "/") {
      e.preventDefault();
      if (inKino()) {
        setTab("movies");
        requestAnimationFrame(focusSearch);
      } else {
        if (S.activeTab !== "files" && S.activeTab !== "program") setTab("program");
        document.getElementById(S.activeTab === "files" ? "fileQuery" : "query").focus();
      }
    } else if (/^[1-4]$/.test(key)) {
      setTab((inKino() ? TAB_ORDER : house.tabs)[Number(key) - 1]);
    } else if (key === "r" || key === "R") {
      refreshAll();
    }
  });
}

function setupConnectivity() {
  window.addEventListener("offline", () => {
    for (const venue of [kino, culture]) venue.status = { kind: "offline", at: Date.now() };
    renderStatus();
    toast(t("offlineToast"), { id: "net", kind: "warn", timeout: 4000 });
  });
  window.addEventListener("online", () => {
    toast(t("backOnline"), { id: "net", timeout: 1800 });
    reloadAll();
  });
}

/** Reload for the new build, keeping what is on screen for the next page. */
function saveView() {
  if (!inKino()) return house.saveView();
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
}

boot();
