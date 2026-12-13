/**
 * Settings: the account (on t3lluz.com) and which Buen Info pages it
 * opens, language and theme, the seat map's numbers, the device (haptics,
 * keeping the screen on), the DX admissions bridge with a one-tap
 * diagnosis, feedback, and the app itself — install, version, updates.
 *
 * Both pages use it. On Buen Kulturhus (S.venue "kulturhus") the
 * Kino-only parts stay out: the DX admissions card and the
 * day-strip keyboard shortcuts.
 */
import {
  S,
  els,
  hooks,
  APP_VERSION_LABEL,
  t,
  icon,
  escapeHtml,
  formatClock,
  shortDayLabel,
  toDayKey,
  savePrefs,
} from "./core.js?v=dev";
import { syncScanned, runDxScanDiagnostics, resetScanDone } from "./data.js?v=dev";
import { paint, viewHead, canHaptic, hapticTick, toast, SEG_IND, syncSegs } from "./ui.js?v=dev";
import { paintSeatChart, seatChartExpanded } from "./seats.js?v=dev";
import { feedbackAvailable, openFeedback } from "./feedback.js?v=dev";
import { account, accountAvailable, openPassword, signOut } from "./account.js?v=dev";
import {
  PAGES,
  PAGE_NAMES,
  askForPage,
  getPageAccess,
  pageAccessText,
  pageAskBusy,
  pageHref,
  pageState,
} from "./page-access.js?v=dev";
import {
  openReleaseNotes,
  openReinstallGuide,
  hasUnreadRelease,
  needsShortcutReinstall,
} from "./releases.js?v=dev";

/** The site root (where Kino lives), from js/settings.js. */
const SITE_ROOT = new URL("../", import.meta.url);
const ADMIN_HREF = new URL("admin/", SITE_ROOT).href;
const LOGIN_HREF = new URL("login", SITE_ROOT).href;

const isKulturhus = () => S.venue === "kulturhus";
const venuePage = () => (isKulturhus() ? "kulturhus" : "kino");

/** The last DX test, kept so a redraw does not wipe the verdict. */
let dxTest = null;
let dxBusy = "";
/** Settings → Check for updates is running. */
let updateBusy = false;
/** What getPageAccess() last said: the pages this account opens and has asked for. */
let pageAccess = null;

function row(iconName, title, hint, control, { stack = false, attrs = "", badge = "" } = {}) {
  return `<div class="row${stack ? " is-stack" : ""}" ${attrs}>
    <span class="row-icon">${icon(iconName)}</span>
    <span class="row-text">
      <span class="row-title">${escapeHtml(title)}${badge ? `<span class="row-new">${escapeHtml(badge)}</span>` : ""}</span>
      ${hint ? `<span class="row-hint">${escapeHtml(hint)}</span>` : ""}
    </span>
    ${control ? `<span class="row-control">${control}</span>` : ""}
  </div>`;
}

function seg(name, options, value) {
  return `<span class="seg" role="radiogroup" aria-label="${escapeHtml(t(name))}">${SEG_IND}${options
    .map(
      ([v, label]) =>
        `<button type="button" class="seg-btn" role="radio" aria-checked="${v === value}" data-set="${name}" data-value="${v}">${escapeHtml(
          label
        )}</button>`
    )
    .join("")}</span>`;
}

function toggle(name, on, label) {
  return `<button type="button" class="switch" role="switch" aria-checked="${on}" aria-label="${escapeHtml(
    label
  )}" data-toggle="${name}"><span class="switch-knob"></span></button>`;
}

function dxFacts() {
  const shows = (S.state?.shows || []).filter((s) => s.eventId);
  const withScan = shows.filter((s) => s.scanned != null).length;
  const synced = S.dxScanStatus.at ? formatClock(new Date(S.dxScanStatus.at)) : t("dxNeverSynced");
  return [
    [t("dxSourceLabel"), S.dxScanStatus.source || "app.dx.no"],
    [t("dxSyncedLabel"), synced],
    [t("dxCoverageLabel"), t("dxCoverageValue", { n: withScan, total: shows.length })],
  ];
}

/** Who is signed in, or the way to the admin page on Fredde's own devices. */
function accountGroup() {
  if (!accountAvailable() || !account.known) return "";
  const rows = [];
  if (account.user && account.status === "approved") {
    rows.push(
      row(
        "user",
        account.user.name,
        t("accountAs", { username: account.user.username }),
        `<button type="button" class="btn btn-sm" data-action="password">${escapeHtml(t("accountPasswordBtn"))}</button>`
      ),
      row(
        "logout",
        t("accountSignOut"),
        t("accountSignOutHint"),
        `<button type="button" class="btn btn-sm" data-action="signout">${escapeHtml(t("accountSignOutBtn"))}</button>`
      ),
      row(
        "shield",
        t("accountSignOutAll"),
        t("accountSignOutAllHint"),
        `<button type="button" class="btn btn-sm" data-action="signout-all">${escapeHtml(t("accountSignOutAllBtn"))}</button>`
      )
    );
  }
  if (account.tailnet) {
    if (!account.user) rows.push(row("shield", t("accountTailnet"), t("accountTailnetHint")));
    rows.push(
      row(
        "users",
        t("accountAdmin"),
        t("accountAdminHint"),
        `<a class="btn btn-sm btn-primary" href="${escapeHtml(ADMIN_HREF)}">${escapeHtml(t("accountAdminOpen"))}</a>`
      ),
      row(
        "key",
        t("accountLogin"),
        t("accountLoginHint"),
        `<a class="btn btn-sm" href="${escapeHtml(LOGIN_HREF)}">${escapeHtml(t("accountAdminOpen"))}</a>`
      )
    );
  }
  if (!rows.length) return "";
  return `<section class="group">
          <h2 class="group-label">${escapeHtml(t("groupAccount"))}</h2>
          <div class="card list">${rows.join("")}</div>
        </section>`;
}

/** Buen Kino and Buen Kulturhus: open the other one, or ask Fredde for it. */
function pagesGroup() {
  if (!pageAccess?.known) return "";
  const rows = PAGES.map((page) => {
    const state = pageState(pageAccess, page, venuePage());
    const control =
      state === "here"
        ? `<span class="pill pill-ok"><span class="dot"></span>${escapeHtml(pageAccessText("here"))}</span>`
        : state === "open"
          ? `<a class="btn btn-sm btn-primary" href="${escapeHtml(pageHref(page))}">${escapeHtml(pageAccessText("open"))}</a>`
          : state === "asked"
            ? `<span class="pill">${escapeHtml(pageAccessText("asked"))}</span>`
            : `<button type="button" class="btn btn-sm" data-action="page-ask" data-page="${page}" ${pageAskBusy() ? "disabled" : ""}>${escapeHtml(
                pageAccessText(pageAskBusy() ? "asking" : "ask")
              )}</button>`;
    const hint = state === "asked" ? pageAccessText("askedHint") : pageAccessText(`${page}Hint`);
    return row(page === "kino" ? "film" : "stage", PAGE_NAMES[page], hint, control);
  });
  return `<section class="group">
          <h2 class="group-label">${escapeHtml(pageAccessText("title"))}</h2>
          <div class="card list">${rows.join("")}</div>
        </section>`;
}

async function askPage(page) {
  hapticTick("medium");
  const out = await askForPage(page, renderSettings);
  if (!out) return;
  if (out.ok) document.dispatchEvent(new CustomEvent("page-access-changed", { detail: out.access }));
  toast(out.ok ? pageAccessText("askedToast") : pageAccessText(out.code === "off" ? "off" : "error"));
  renderSettings();
}

async function loadPageAccess(fresh = false) {
  pageAccess = await getPageAccess({ fresh });
  if (pageAccess.known) Object.assign(account, pageAccess);
  if (fresh) document.dispatchEvent(new CustomEvent("page-access-changed", { detail: pageAccess }));
  else if (S.activeTab === "settings") renderSettings();
}

function programFetched() {
  const at = S.state?.updatedAt ? new Date(S.state.updatedAt) : null;
  if (!at || Number.isNaN(at.getTime())) return "–";
  return `${shortDayLabel(toDayKey(at))} ${formatClock(at)}`;
}

export function renderSettings() {
  const host = els.settingsContent;
  if (!host) return;
  const bridgeDown = Boolean(S.dxScanStatus.error);
  const install = hooks.installState();
  const wakeSupported = "wakeLock" in navigator;
  const kino = !isKulturhus();

  const installRow =
    install === "available"
      ? row("download", t("installApp"), t("installHint"), `<button type="button" class="btn btn-sm btn-primary" data-action="install">${escapeHtml(t("installApp"))}</button>`)
      : install === "ios"
        ? row("download", t("installApp"), t("installIos"))
        : install === "installed"
          ? row("check", t("installed"), "")
          : "";

  const testMsg = dxTest
    ? `<p class="dx-msg ${dxTest.ok ? "is-ok" : "is-err"}">${escapeHtml(dxTest.text)}</p>${
        dxTest.details
          ? `<details class="dx-details"><summary>${escapeHtml(t("dxDetails"))}</summary><pre>${escapeHtml(
              dxTest.details
            )}</pre></details>`
          : ""
      }`
    : "";

  paint(
    host,
    `${viewHead(t("settingsTitle"), t(kino ? "settingsSub" : "settingsSubCulture"))}
    <div class="settings-grid">
      <div class="settings-col">
        ${accountGroup()}
        ${pagesGroup()}
        <section class="group">
          <h2 class="group-label">${escapeHtml(t("groupLook"))}</h2>
          <div class="card list">
            ${row("language", t("language"), "", seg("language", [["nb", t("langNb")], ["en", t("langEn")]], S.lang))}
            ${row(
              "theme",
              t("theme"),
              "",
              seg("theme", [["light", t("themeLight")], ["dark", t("themeDark")], ["system", t("themeSystem")]], S.theme)
            )}
          </div>
        </section>

        <section class="group">
          <h2 class="group-label">${escapeHtml(t("groupMotion"))}</h2>
          <div class="card list">
            ${row("sparkle", t("ripple"), t("rippleHint"), toggle("ripple", S.rippleOn, t("ripple")), {
              attrs: 'data-row-toggle="ripple"',
            })}
          </div>
        </section>

        <section class="group">
          <h2 class="group-label">${escapeHtml(t("groupSeats"))}</h2>
          <div class="card list">
            ${row("seats", t("seatNumbers"), t("seatNumbersHint"), toggle("seatNumbers", S.showSeatNumbers, t("seatNumbers")), {
              attrs: 'data-row-toggle="seatNumbers"',
            })}
          </div>
        </section>

        ${canHaptic() || wakeSupported ? `<section class="group">
          <h2 class="group-label">${escapeHtml(t("groupDevice"))}</h2>
          <div class="card list">
            ${canHaptic() ? row("haptics", t("haptics"), t("hapticsHint"), toggle("haptics", S.hapticsOn, t("haptics")), {
              attrs: 'data-row-toggle="haptics"',
            }) : ""}
            ${
              wakeSupported
                ? row("sun", t("keepAwake"), t("keepAwakeHint"), toggle("keepAwake", S.keepAwake, t("keepAwake")), {
                    attrs: 'data-row-toggle="keepAwake"',
                  })
                : ""
            }
          </div>
        </section>` : ""}
      </div>

      <div class="settings-col">
        ${
          kino
            ? `<section class="group">
          <div class="group-head">
            <h2 class="group-label">${escapeHtml(t("dxTitle"))}</h2>
            <span class="pill ${bridgeDown ? "pill-bad" : "pill-ok"}"><span class="dot"></span>${escapeHtml(
              t(bridgeDown ? "dxChipOff" : "dxChipOn")
            )}</span>
          </div>
          <div class="card dx-card">
            <p class="dx-sub">${escapeHtml(t("dxSubtitle"))}</p>
            <dl class="facts compact">${dxFacts()
              .map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd></div>`)
              .join("")}</dl>
            ${testMsg}
            <div class="btn-row">
              <button type="button" class="btn" data-action="dx-refresh" ${dxBusy ? "disabled" : ""}>${icon("refresh", "icon icon-sm")}${escapeHtml(
                dxBusy === "refresh" ? t("dxRefreshing") : t("dxRefreshScans")
              )}</button>
              <button type="button" class="btn" data-action="dx-test" ${dxBusy ? "disabled" : ""}>${icon("link", "icon icon-sm")}${escapeHtml(
                dxBusy === "test" ? t("dxTesting") : t("dxTest")
              )}</button>
            </div>
          </div>
        </section>`
            : ""
        }

        ${
          feedbackAvailable()
            ? `<section class="group">
          <h2 class="group-label">${escapeHtml(t("groupFeedback"))}</h2>
          <div class="card list">
            ${row(
              "chat",
              t("feedbackRow"),
              t("feedbackHint"),
              `<button type="button" class="btn btn-sm btn-primary" data-action="feedback">${escapeHtml(t("feedbackOpen"))}</button>`,
              { attrs: 'data-row-action="feedback"' }
            )}
          </div>
        </section>`
            : ""
        }

        <section class="group">
          <h2 class="group-label">${escapeHtml(t("groupApp"))}</h2>
          <div class="card list">
            ${installRow}
            ${row(
              "sparkle",
              t("whatsNewRow"),
              t("whatsNewHint"),
              `<button type="button" class="btn btn-sm" data-action="whats-new">${escapeHtml(t("whatsNewOpen"))}</button>`,
              { attrs: 'data-row-action="whats-new"', badge: hasUnreadRelease() ? t("newBadge") : "" }
            )}
            ${row(
              "download",
              t("reinstallRow"),
              t(needsShortcutReinstall() ? "reinstallHintNeeded" : "reinstallHint"),
              `<button type="button" class="btn btn-sm${needsShortcutReinstall() ? " btn-primary" : ""}" data-action="reinstall-guide">${escapeHtml(t("reinstallOpen"))}</button>`,
              { attrs: 'data-row-action="reinstall-guide"', badge: needsShortcutReinstall() ? t("newBadge") : "" }
            )}
            ${row(
              "info",
              t("version"),
              APP_VERSION_LABEL,
              `<button type="button" class="btn btn-sm" data-action="update" ${updateBusy ? "disabled" : ""}>${escapeHtml(
                t(updateBusy ? "checkingUpdate" : "checkUpdate")
              )}</button>`
            )}
            ${row("day", t("programUpdated"), programFetched())}
          </div>
          <p class="group-foot hide-touch">${escapeHtml(t("shortcutsHint"))}</p>
        </section>
      </div>
    </div>`
  );
  syncSegs(host);
}

async function runDxTest() {
  dxBusy = "test";
  renderSettings();
  let result;
  try {
    result = await runDxScanDiagnostics();
  } catch (err) {
    result = { code: "empty", details: String(err?.message || err) };
  }
  const title = result.show ? `${result.show.title} ${formatClock(result.show.start)}` : "";
  dxTest = {
    ok: result.code === "ok",
    text:
      result.code === "ok"
        ? t("dxTestOk", { n: result.scanned, show: title })
        : result.code === "noShows"
          ? t("dxTestNoShows")
          : result.code === "auth"
            ? t("dxTestAuth")
            : t("dxTestEmpty", { show: title }),
    details: result.details || "",
  };
  dxBusy = "";
  renderSettings();
}

function setToggle(name) {
  if (name === "seatNumbers") {
    S.showSeatNumbers = !S.showSeatNumbers;
    if (isKulturhus()) hooks.seatNumbersChanged();
    else for (const show of S.state?.shows || []) if (seatChartExpanded(show)) paintSeatChart(show);
  } else if (name === "haptics") {
    S.hapticsOn = !S.hapticsOn;
    if (S.hapticsOn) hapticTick("medium");
  } else if (name === "ripple") {
    S.rippleOn = !S.rippleOn;
  } else if (name === "keepAwake") {
    S.keepAwake = !S.keepAwake;
    hooks.applyWakeLock();
  }
  savePrefs();
  renderSettings();
}

export function setupSettings() {
  const host = els.settingsContent;
  loadPageAccess();
  document.addEventListener("page-access-changed", e => {
    pageAccess = e.detail;
    if (S.activeTab === "settings") renderSettings();
  });
  // Fredde may say yes while the app is in the background.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && pageAccess?.requestedPages?.length) loadPageAccess(true);
  });
  host?.addEventListener("click", async (e) => {
    const setBtn = e.target.closest("[data-set]");
    if (setBtn) {
      const value = setBtn.dataset.value;
      if (setBtn.dataset.set === "language" && value !== S.lang) {
        S.lang = value === "en" ? "en" : "nb";
        savePrefs();
        hooks.languageChanged();
      } else if (setBtn.dataset.set === "theme" && value !== S.theme) {
        hooks.applyTheme(value);
        savePrefs();
        renderSettings();
      }
      return;
    }
    const sw = e.target.closest("[data-toggle]");
    if (sw) {
      setToggle(sw.dataset.toggle);
      return;
    }
    const rowToggle = e.target.closest("[data-row-toggle]");
    if (rowToggle && !e.target.closest("button, a")) {
      setToggle(rowToggle.dataset.rowToggle);
      return;
    }
    const action =
      e.target.closest("[data-action]")?.dataset.action ||
      e.target.closest("[data-row-action]")?.dataset.rowAction;
    if (action === "password") {
      openPassword();
    } else if (action === "signout" || action === "signout-all") {
      signOut(action === "signout-all");
    } else if (action === "page-ask") {
      askPage(e.target.closest("[data-page]")?.dataset.page);
    } else if (action === "feedback") {
      openFeedback();
    } else if (action === "whats-new") {
      openReleaseNotes();
    } else if (action === "reinstall-guide") {
      openReinstallGuide();
    } else if (action === "dx-test" && !isKulturhus()) runDxTest();
    else if (action === "dx-refresh" && !isKulturhus()) {
      dxBusy = "refresh";
      renderSettings();
      resetScanDone();
      try {
        await syncScanned({ force: true });
      } finally {
        dxBusy = "";
        renderSettings();
      }
    } else if (action === "install") {
      hooks.install();
    } else if (action === "update" && !updateBusy) {
      // Drawn through the render, not set on the button: the next redraw
      // compares against what it last drew, so a hand-set label would stick.
      updateBusy = true;
      renderSettings();
      let result = "";
      try {
        result = await hooks.checkUpdate();
      } finally {
        updateBusy = false;
        renderSettings();
      }
      const said = { updating: "updating", current: "upToDate", pending: "updatePending" };
      toast(t(said[result] || "updateCheckFailed"));
    }
  });
}
