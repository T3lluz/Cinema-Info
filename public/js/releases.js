/**
 * Release notes, one-time "What's new" toasts and the shortcut reinstall guide.
 *
 * - Major releases show ONE toast strictly once per device (persisted before
 *   showing so reloads or switching between Kino and Kulturhus never repeat it).
 * - When an update changes the PWA manifest/icon/name (bumped REINSTALL_EPOCH),
 *   returning users get a clear, auto-assisted guide to refresh their home-screen
 *   shortcut (1-tap native install when Chrome offers it, 1-tap pop-out to
 *   browser with `?reinstall=1` when inside an old standalone install, and
 *   1-tap iOS Share sheet on Safari).
 * - Everything stays readable anytime under Settings → What's new.
 */
import {
  S,
  hooks,
  APP_RELEASE,
  PREFS_KEY,
  HISTORY_KEY,
  SEAT_MAP_KEY,
  icon,
  escapeHtml as esc,
} from "./core.js?v=dev";
import { toast, hapticTick, SEG_IND, syncSegs } from "./ui.js?v=dev";

const STORE_KEY = "buenInfoNotices";

/**
 * Bump this token ONLY when an update changes the PWA manifest, app name or
 * home-screen icon in a way that requires re-adding the home-screen shortcut.
 */
export const REINSTALL_EPOCH = "2026-12-buen-info";

/** Structured changelog (newest first). `major: true` triggers a one-time toast. */
export const RELEASES = [
  {
    version: "2.12.0",
    date: "2026-12-13",
    major: true,
    reinstallEpoch: REINSTALL_EPOCH,
    title: {
      nb: "Buen Kulturhus, samlede visninger og nytt ikon",
      en: "Buen Kulturhus, combined showings and new icon",
    },
    items: [
      {
        icon: "stage",
        tag: "new",
        title: { nb: "Buen Kulturhus", en: "Buen Kulturhus" },
        desc: {
          nb: "Bytt mellom Kino og Kulturhus rett i toppen med glidende overgang. Program, tidslinje, kjøreplan, salkart, notater og forhåndsvisning av filer.",
          en: "Switch between Kino and Kulturhus right in the header with a smooth transition. Programme, timeline, schedule, seat maps, staff notes and file previews.",
        },
      },
      {
        icon: "timeline",
        tag: "new",
        title: { nb: "Samlede forestillinger", en: "Combined showings" },
        desc: {
          nb: "Når samme forestilling spilles flere ganger samme dag samles de i ett kort, én tidslinjerad og én kjøreplan, med rask tidsvelger inne i detaljene.",
          en: "When the same show runs multiple times in one day it combines into one card, one timeline lane and one schedule, with a quick time switcher in the sheet.",
        },
      },
      {
        icon: "sparkle",
        tag: "reinstall",
        title: { nb: "Nytt navn og ikon: Buen Info", en: "New name & icon: Buen Info" },
        desc: {
          nb: "Appen heter nå Buen Info med nytt ikon og snarvei rett til Kulturhus. Legg til snarveien på nytt for å oppdatere ikonet på hjemskjermen.",
          en: "The app is now Buen Info with a refreshed icon and a Kulturhus shortcut. Re-add the home-screen shortcut to refresh your icon.",
        },
      },
      {
        icon: "info",
        tag: "improved",
        title: { nb: "Nyheter og veiledning", en: "Release notes & guide" },
        desc: {
          nb: "Se endringer når som helst under Innstillinger, med steg-for-steg guide når en oppdatering krever ny snarvei.",
          en: "Read what changed anytime under Settings, plus a step-by-step guide whenever an update needs a fresh shortcut.",
        },
      },
    ],
  },
  {
    version: "2.11.0",
    date: "2026-12-12",
    major: false,
    title: {
      nb: "Forhåndsvisning av filer og kjøreplan",
      en: "In-app file previews and schedule timeline",
    },
    items: [
      {
        icon: "clip",
        tag: "new",
        title: { nb: "Åpne vedlegg i appen", en: "Preview attachments in-app" },
        desc: {
          nb: "Les PDF, Word, Excel, PowerPoint, bilder og tekstfiler direkte uten å laste ned først.",
          en: "View PDF, Word, Excel, PowerPoint, images and text files directly without downloading first.",
        },
      },
      {
        icon: "clock",
        tag: "improved",
        title: { nb: "Automatisk kjøreplan", en: "Automatic schedule extraction" },
        desc: {
          nb: "Tidspunkter for rigg, lydprøve, innslipp og showstart hentes automatisk fra DX-notatene.",
          en: "Get-in, soundcheck, doors and show times are pulled automatically from DX notes.",
        },
      },
    ],
  },
];

const say = (nb, en) => (S.lang === "en" ? en : nb);
const pick = (obj) => (S.lang === "en" ? obj.en : obj.nb);
const SITE_ROOT = new URL("../", import.meta.url);
const APP_ICON_URL = new URL("assets/icons/icon-192.png", SITE_ROOT).href;
const CANONICAL_URL =
  location.pathname.startsWith("/CinemaInfo/")
    ? `${location.origin}/CinemaInfo/`
    : "https://t3lluz.com/CinemaInfo/";

let hadPriorData = false;
let wantReinstallFromUrl = false;
let bootCaptured = false;
let dialog = null;
let dialogView = "notes"; // "notes" | "reinstall"
let selectedPlatform = detectPlatform();

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function writeStore(patch) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...readStore(), ...patch }));
  } catch {
    /* private mode or full storage */
  }
}

function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

function detectPlatform() {
  const ua = navigator.userAgent || "";
  if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
    return "ios";
  }
  if (/android/i.test(ua)) return "android";
  return "desktop";
}

function latestMajorRelease() {
  return RELEASES.find((r) => r.major) || RELEASES[0];
}

/**
 * Call once at the very start of boot(), BEFORE savePrefs() writes PREFS_KEY.
 * That lets us tell an existing user upgrading from a brand-new install.
 */
export function captureBootNoticeState() {
  if (bootCaptured) return;
  bootCaptured = true;
  try {
    hadPriorData = Boolean(
      localStorage.getItem(PREFS_KEY) ||
        localStorage.getItem(HISTORY_KEY) ||
        localStorage.getItem(SEAT_MAP_KEY) ||
        localStorage.getItem(STORE_KEY)
    );
  } catch {
    hadPriorData = false;
  }
  const params = new URLSearchParams(location.search);
  if (params.has("reinstall")) {
    wantReinstallFromUrl = true;
    params.delete("reinstall");
    const url = new URL(location.href);
    url.search = params.toString();
    history.replaceState(history.state, "", url);
  }
}

/** True until the user opens What's new for the latest major release. */
export function hasUnreadRelease() {
  const latest = latestMajorRelease();
  if (!latest) return false;
  const store = readStore();
  return store.openedRelease !== latest.version;
}

/** True when a returning user has not yet confirmed updating their shortcut for REINSTALL_EPOCH. */
export function needsShortcutReinstall() {
  if (!REINSTALL_EPOCH) return false;
  const store = readStore();
  if (store.reinstallDone === REINSTALL_EPOCH) return false;
  return Boolean(store.reinstallEligible);
}

function markReinstallDone({ silent = false } = {}) {
  writeStore({
    reinstallDone: REINSTALL_EPOCH,
    reinstallEligible: false,
    seenToastReinstall: REINSTALL_EPOCH,
  });
  if (S.activeTab === "settings") hooks.render();
  if (!silent) toast(say("Flott! Du er helt oppdatert.", "All set! You're up to date."));
}

/**
 * Schedule the one-time What's new / Reinstall toast (strictly once per device),
 * or open the install guide straight away if launched with `?reinstall=1`.
 */
export function initReleases({ delayMs = 950 } = {}) {
  if (!bootCaptured) captureBootNoticeState();
  const latest = latestMajorRelease();
  const store = readStore();

  // Brand-new visitor (no prior storage, not coming from ?reinstall=1):
  // record current release & epoch silently so they are not prompted to reinstall.
  if (!hadPriorData && !wantReinstallFromUrl && !store.initialized) {
    writeStore({
      initialized: true,
      seenToastRelease: latest?.version || APP_RELEASE,
      seenToastReinstall: REINSTALL_EPOCH,
      reinstallDone: REINSTALL_EPOCH,
      reinstallEligible: false,
      openedRelease: latest?.version || APP_RELEASE,
    });
  } else if (!store.initialized) {
    // Existing user upgrading to this release system for the first time.
    writeStore({
      initialized: true,
      reinstallEligible: true,
    });
  } else if (store.reinstallDone !== REINSTALL_EPOCH && !store.reinstallEligible && hadPriorData) {
    // Future REINSTALL_EPOCH bump for an already-tracked user.
    writeStore({ reinstallEligible: true });
  }

  // When Chrome's native install finishes, auto-mark reinstall complete!
  window.addEventListener("appinstalled", () => {
    markReinstallDone({ silent: true });
    if (dialog?.open && dialogView === "reinstall") closeDialog();
    toast(say("Buen Info er installert på hjemskjermen!", "Buen Info is installed on your home screen!"));
  });

  // Update the reinstall dialog live if beforeinstallprompt arrives while it is open.
  window.addEventListener("beforeinstallprompt", () => {
    queueMicrotask(() => {
      if (dialog?.open && dialogView === "reinstall") renderDialog();
    });
  });

  if (wantReinstallFromUrl) {
    wantReinstallFromUrl = false;
    setTimeout(() => openReinstallGuide(), 260);
    return;
  }

  const fresh = readStore();
  const unseenMajor = latest && fresh.seenToastRelease !== latest.version;
  const unseenReinstall = fresh.reinstallEligible && fresh.seenToastReinstall !== REINSTALL_EPOCH;
  if (!unseenMajor && !unseenReinstall) return;

  // Persist BEFORE showing so reloading or switching venues never fires a second toast.
  writeStore({
    seenToastRelease: latest?.version || APP_RELEASE,
    seenToastReinstall: REINSTALL_EPOCH,
  });

  setTimeout(() => {
    if (document.hidden || document.querySelector("dialog[open]")) return;
    if (unseenReinstall && isStandalone()) {
      toast(
        say("Nytt i Buen Info: Kulturhus & nytt appikon", "New in Buen Info: Kulturhus & new icon"),
        {
          id: "whats-new",
          action: say("Se nytt", "What's new"),
          onAction: () => openReleaseNotes(),
          timeout: 9000,
          dismissible: true,
        }
      );
    } else if (unseenMajor) {
      toast(
        say(`Nytt i Buen Info ${latest.version}`, `New in Buen Info ${latest.version}`),
        {
          id: "whats-new",
          action: say("Se nytt", "What's new"),
          onAction: () => openReleaseNotes(),
          timeout: 7500,
          dismissible: true,
        }
      );
    }
  }, delayMs);
}

/* —— Dialog UI —————————————————————————————————————————————————————— */

function tagLabel(tag) {
  if (tag === "new") return `<span class="rn-tag is-new">${say("Ny", "New")}</span>`;
  if (tag === "reinstall") return `<span class="rn-tag is-reinstall">${say("Snarvei", "Shortcut")}</span>`;
  return `<span class="rn-tag">${say("Forbedret", "Improved")}</span>`;
}

function notesMarkup() {
  const showReinstallCallout = needsShortcutReinstall();
  const callout = showReinstallCallout
    ? `<div class="rn-callout">
        <img class="rn-callout-icon" src="${esc(APP_ICON_URL)}" alt="" width="44" height="44" />
        <div class="rn-callout-copy">
          <strong>${say("Oppdater app-snarveien", "Update your app shortcut")}</strong>
          <p>${say(
            "Appen heter nå Buen Info med nytt ikon. Fjern den gamle snarveien og legg til på nytt for å få oppdatert ikon og snarveier.",
            "The app is now Buen Info with a new icon. Re-add your home-screen shortcut to get the new icon and shortcuts."
          )}</p>
          <button type="button" class="btn btn-sm btn-primary" data-rn="reinstall">${icon("download", "icon icon-sm")}${say("Åpne veiledning", "Open guide")}</button>
        </div>
      </div>`
    : "";

  const blocks = RELEASES.map((rel, idx) => {
    const items = rel.items
      .map(
        (it) => `<li class="rn-item">
          <span class="rn-item-ico">${icon(it.icon, "icon icon-sm")}</span>
          <div class="rn-item-copy">
            <div class="rn-item-head"><strong>${esc(pick(it.title))}</strong>${idx === 0 ? tagLabel(it.tag) : ""}</div>
            <p>${esc(pick(it.desc))}</p>
          </div>
        </li>`
      )
      .join("");
    return `<section class="rn-release${idx === 0 ? " is-latest" : ""}">
      <div class="rn-rel-head">
        <span class="rn-ver">v${esc(rel.version)}</span>
        <h3>${esc(pick(rel.title))}</h3>
      </div>
      <ul class="rn-list">${items}</ul>
    </section>`;
  }).join("");

  return `<div class="rn-panel">
    <header class="fb-head">
      <img class="rn-app-mark" src="${esc(APP_ICON_URL)}" alt="" width="40" height="40" />
      <div class="fb-titles">
        <h2 class="fb-title" id="rnTitle">${say("Hva er nytt", "What's new")}</h2>
        <p class="fb-sub">Buen Info · v${esc(APP_RELEASE)}</p>
      </div>
      <button type="button" class="fb-close" data-rn="close" aria-label="${esc(say("Lukk", "Close"))}">${icon("close")}</button>
    </header>
    ${callout}
    <div class="rn-releases">${blocks}</div>
    <footer class="rn-foot">
      ${!showReinstallCallout ? `<button type="button" class="btn btn-sm" data-rn="reinstall">${icon("download", "icon icon-sm")}${say("Snarvei-guide", "Shortcut guide")}</button>` : ""}
      <button type="button" class="btn btn-primary" data-rn="close">${say("Ferdig", "Done")}</button>
    </footer>
  </div>`;
}

function autoActionCard() {
  const inst = hooks.installState();
  const standalone = isStandalone();
  const canShare = typeof navigator.share === "function";
  const reopenUrl = `${CANONICAL_URL}?reinstall=1`;

  if (inst === "available") {
    return `<div class="rn-auto is-ready">
      <div class="rn-auto-copy">
        <strong>${say("Klar for 1-trykks installasjon", "Ready for 1-tap install")}</strong>
        <p>${say("Trykk knappen under for å installere nye Buen Info rett på hjemskjermen.", "Tap below to install the new Buen Info straight to your home screen.")}</p>
      </div>
      <button type="button" class="btn btn-primary rn-auto-btn" data-rn="auto-install">${icon("download", "icon icon-sm")}${say("Installer Buen Info nå", "Install Buen Info now")}</button>
    </div>`;
  }

  if (standalone) {
    return `<div class="rn-auto">
      <div class="rn-auto-copy">
        <strong>${say("Åpne i nettleser for å installere", "Open in browser to install")}</strong>
        <p>${say(
          "Nettleseren lar ikke appen avinstallere seg selv. Fjern det gamle ikonet, og åpne lenken i nettleseren for å legge til den nye.",
          "Browsers don't let an app uninstall itself. Remove the old icon, then open the link in your browser to add the new one."
        )}</p>
      </div>
      <a class="btn btn-primary rn-auto-btn" href="${esc(reopenUrl)}" target="_blank" rel="noopener noreferrer">${icon("external", "icon icon-sm")}${say("Åpne i nettleser", "Open in browser")}</a>
    </div>`;
  }

  if (selectedPlatform === "ios" && canShare) {
    return `<div class="rn-auto is-ready">
      <div class="rn-auto-copy">
        <strong>${say("Legg til på Hjem-skjerm", "Add to Home Screen")}</strong>
        <p>${say("Åpne Del-menyen og velg «Legg til på Hjem-skjerm» for å få det nye Buen Info-ikonet.", "Open the Share menu and tap “Add to Home Screen” to get the new Buen Info icon.")}</p>
      </div>
      <button type="button" class="btn btn-primary rn-auto-btn" data-rn="ios-share">${icon("external", "icon icon-sm")}${say("Åpne Del-menyen", "Open Share menu")}</button>
    </div>`;
  }

  return `<div class="rn-auto">
    <div class="rn-auto-copy">
      <strong>${say("Har du allerede den gamle snarveien?", "Still have the old shortcut?")}</strong>
      <p>${say(
        "Fjern den gamle snarveien fra hjemskjermen først og last inn siden på nytt, så dukker «Installer»-knappen opp automatisk.",
        "Remove the old shortcut from your home screen first and reload this page, and the Install button will appear automatically."
      )}</p>
    </div>
    <button type="button" class="btn rn-auto-btn" data-rn="reload">${icon("refresh", "icon icon-sm")}${say("Last inn på nytt", "Reload page")}</button>
  </div>`;
}

function platformSteps(platform) {
  if (platform === "ios") {
    return [
      {
        title: say("Fjern den gamle snarveien", "Remove the old shortcut"),
        desc: say(
          "Hold inne det gamle Cinema Info-ikonet på hjemskjermen → trykk «Fjern app» → «Slett bokmerke».",
          "Press and hold the old Cinema Info icon on your Home Screen → tap “Remove App” → “Delete Bookmark”."
        ),
      },
      {
        title: say("Åpne lenken i Safari", "Open the link in Safari"),
        desc: say(
          "Bruk knappen over eller kopier lenken under og åpne den i Safari.",
          "Use the button above or copy the link below and open it in Safari."
        ),
      },
      {
        title: say("Legg til på Hjem-skjerm", "Add to Home Screen"),
        desc: say(
          "Trykk på Del-knappen nederst (firkant med pil opp) → velg «Legg til på Hjem-skjerm» → «Legg til».",
          "Tap the Share button at the bottom (square with arrow up) → choose “Add to Home Screen” → “Add”."
        ),
      },
      {
        title: say("Logg inn igjen", "Sign back in"),
        desc: say(
          "Bruk samme brukernavn og passord som før — tilgangen din er uendret.",
          "Use the same username and password as before — your access stays unchanged."
        ),
      },
    ];
  }
  if (platform === "android") {
    return [
      {
        title: say("Fjern den gamle snarveien", "Remove the old shortcut"),
        desc: say(
          "Hold inne det gamle ikonet på hjemskjermen og velg «Avinstaller» eller «Fjern».",
          "Press and hold the old icon on your home screen and choose “Uninstall” or “Remove”."
        ),
      },
      {
        title: say("Åpne i Chrome", "Open in Chrome"),
        desc: say(
          "Åpne lenken i Chrome — når den gamle er borte kan du trykke «Installer Buen Info nå» øverst her.",
          "Open the link in Chrome — once the old one is removed you can tap “Install Buen Info now” above."
        ),
      },
      {
        title: say("Eller via menyen", "Or via the menu"),
        desc: say(
          "Trykk på menyen (⋮) øverst til høyre i Chrome → velg «Installer app» eller «Legg til på startskjermen».",
          "Tap the menu (⋮) in the top-right of Chrome → choose “Install app” or “Add to Home screen”."
        ),
      },
    ];
  }
  return [
    {
      title: say("Avinstaller den gamle appen", "Uninstall the old app"),
      desc: say(
        "Klikk på menyen (⋮) øverst i appvinduet og velg «Avinstaller Cinema Info / Buen Info».",
        "Click the menu (⋮) in the top bar of the app window and choose “Uninstall Cinema Info / Buen Info”."
      ),
    },
    {
      title: say("Installer på nytt i Chrome / Edge", "Reinstall in Chrome / Edge"),
      desc: say(
        "Åpne lenken under og klikk installasjonsikonet til høyre i adressefeltet (eller «Installer» øverst her).",
        "Open the link below and click the install icon in the address bar (or the Install button above)."
      ),
    },
  ];
}

function reinstallMarkup() {
  const steps = platformSteps(selectedPlatform)
    .map(
      (st, i) => `<li class="rn-step">
        <span class="rn-step-num">${i + 1}</span>
        <div class="rn-step-copy">
          <strong>${esc(st.title)}</strong>
          <p>${esc(st.desc)}</p>
        </div>
      </li>`
    )
    .join("");

  const plats = [
    ["ios", "iPhone / iPad"],
    ["android", "Android"],
    ["desktop", "PC / Mac"],
  ];

  return `<div class="rn-panel">
    <header class="fb-head">
      <img class="rn-app-mark" src="${esc(APP_ICON_URL)}" alt="" width="40" height="40" />
      <div class="fb-titles">
        <h2 class="fb-title" id="rnTitle">${say("Oppdater app-snarveien", "Update app shortcut")}</h2>
        <p class="fb-sub">${say("Slik får du nytt ikon, navn og snarveier", "How to get the new icon, name and shortcuts")}</p>
      </div>
      <button type="button" class="fb-close" data-rn="close" aria-label="${esc(say("Lukk", "Close"))}">${icon("close")}</button>
    </header>

    ${autoActionCard()}

    <div class="seg rn-plats" role="tablist" aria-label="${esc(say("Velg enhet", "Choose device"))}">
      ${SEG_IND}
      ${plats
        .map(
          ([id, label]) =>
            `<button type="button" class="seg-btn" role="tab" aria-selected="${selectedPlatform === id}" data-rn-plat="${id}">${label}</button>`
        )
        .join("")}
    </div>

    <ol class="rn-steps">${steps}</ol>

    <div class="rn-copy-bar">
      <code class="rn-url">${esc(CANONICAL_URL.replace(/^https:\/\//, ""))}</code>
      <button type="button" class="btn btn-sm" data-rn="copy">${icon("link", "icon icon-sm")}<span>${say("Kopier", "Copy")}</span></button>
    </div>

    <footer class="rn-foot">
      <button type="button" class="btn" data-rn="notes">${say("Tilbake", "Back")}</button>
      <button type="button" class="btn btn-primary" data-rn="done-reinstall">${icon("check", "icon icon-sm")}${say("Jeg har oppdatert", "I've updated")}</button>
    </footer>
  </div>`;
}

function renderDialog() {
  if (!dialog) return;
  dialog.innerHTML = dialogView === "reinstall" ? reinstallMarkup() : notesMarkup();
  requestAnimationFrame(() => syncSegs(dialog));
}

function closeDialog() {
  if (!dialog?.open) return;
  dialog.classList.add("is-leaving");
  setTimeout(() => {
    dialog.classList.remove("is-leaving");
    dialog.close();
  }, 180);
}

function ensureDialog() {
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.className = "fb rn";
  dialog.setAttribute("aria-labelledby", "rnTitle");
  document.body.append(dialog);

  dialog.addEventListener("click", async (e) => {
    if (e.target === dialog) return closeDialog();
    const platBtn = e.target.closest("[data-rn-plat]");
    if (platBtn) {
      selectedPlatform = platBtn.dataset.rnPlat;
      hapticTick("light");
      renderDialog();
      return;
    }
    const act = e.target.closest("[data-rn]")?.dataset.rn;
    if (!act) return;
    if (act === "close") return closeDialog();
    if (act === "reinstall") {
      hapticTick("medium");
      dialogView = "reinstall";
      renderDialog();
      return;
    }
    if (act === "notes") {
      hapticTick("light");
      dialogView = "notes";
      renderDialog();
      return;
    }
    if (act === "done-reinstall") {
      hapticTick("medium");
      closeDialog();
      markReinstallDone();
      return;
    }
    if (act === "auto-install") {
      hapticTick("medium");
      await hooks.install();
      if (dialog?.open) renderDialog();
      return;
    }
    if (act === "ios-share") {
      hapticTick("medium");
      try {
        await navigator.share({ title: "Buen Info", url: CANONICAL_URL });
      } catch {
        /* user cancelled share sheet */
      }
      return;
    }
    if (act === "reload") {
      hapticTick("medium");
      location.reload();
      return;
    }
    if (act === "copy") {
      hapticTick("light");
      const btn = e.target.closest("[data-rn='copy']");
      const span = btn?.querySelector("span");
      try {
        await navigator.clipboard.writeText(CANONICAL_URL);
        if (span) span.textContent = say("Kopiert ✓", "Copied ✓");
      } catch {
        toast(CANONICAL_URL);
      }
    }
  });

  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeDialog();
  });
  return dialog;
}

/** Open the What's new / Release notes modal. */
export function openReleaseNotes() {
  const latest = latestMajorRelease();
  if (latest) {
    writeStore({
      openedRelease: latest.version,
      seenToastRelease: latest.version,
    });
    if (S.activeTab === "settings") hooks.render();
  }
  ensureDialog();
  dialogView = "notes";
  renderDialog();
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => syncSegs(dialog));
}

/** Open the step-by-step / auto-install shortcut update tutorial modal. */
export function openReinstallGuide() {
  ensureDialog();
  dialogView = "reinstall";
  selectedPlatform = detectPlatform();
  renderDialog();
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => syncSegs(dialog));
}
