/** Release notes and the home screen guide shared by both venues. */
import {
  S,
  hooks,
  APP_RELEASE,
  reducedMotion,
  PREFS_KEY,
  HISTORY_KEY,
  SEAT_MAP_KEY,
  icon,
  escapeHtml as esc,
} from "./core.js?v=dev";
import { toast, SEG_IND, syncSegs } from "./ui.js?v=dev";

const STORE_KEY = "buenInfoNotices";

/**
 * Bump this token ONLY when an update changes the PWA manifest, app name or
 * home-screen icon in a way that requires re-adding the home-screen shortcut.
 */
export const REINSTALL_EPOCH = "2026-12-buen-info";

/** Structured changelog (newest first). `major: true` triggers a one-time toast. */
export const RELEASES = [
  {
    version: "2.13.0",
    date: "2026-12-18",
    major: false,
    title: { nb: "Kino og Kulturhus i samme app", en: "Two venues in one app" },
    items: [
      {
        icon: "stage", tag: "improved",
        title: { nb: "Bytt uten å miste plassen", en: "Switch without losing your place" },
        desc: {
          nb: "Bruk fanene øverst for å bytte mellom Kino og Kulturhus. Hver fane husker dagen, søket og hvor langt du har rullet. Trykk på låsen for å be om tilgang.",
          en: "Use the tabs at the top to switch between Kino and Kulturhus. Each keeps your day, search and scroll position. Tap the lock to request access.",
        },
      },
      {
        icon: "key", tag: "improved",
        title: { nb: "Delte telefoner", en: "Shared phones" },
        desc: {
          nb: "Når du logger ut eller mister tilgang, fjernes lagrede program og salkart fra telefonen.",
          en: "Signing out or losing access clears saved schedules and seat maps from this phone.",
        },
      },
    ],
  },
  {
    version: "2.12.2",
    date: "2026-12-13",
    major: false,
    title: { nb: "Jevnere bytte mellom Kino og Kulturhus", en: "Smoother venue switch" },
    items: [
      {
        icon: "stage", tag: "improved",
        title: { nb: "Glir over uten hakking", en: "Slides across without stutter" },
        desc: {
          nb: "Nettleseren tar seg av overgangen, og markeringen i toppen glir rett over til den nye siden. Programmet tegnes når overgangen er ferdig.",
          en: "The browser runs the transition, and the header pill slides straight to the new page. The programme draws once the slide is done.",
        },
      },
    ],
  },
  {
    version: "2.12.1",
    date: "2026-12-13",
    major: false,
    title: { nb: "Raskere og roligere", en: "Faster and calmer" },
    items: [
      {
        icon: "stage", tag: "improved",
        title: { nb: "Bytt mellom Kino og Kulturhus med en gang", en: "Switch venues straight away" },
        desc: {
          nb: "Bryteren i toppen reagerer på trykket, og programmet blir stående til neste side er klar. Hver side husker dagen du valgte i 30 minutter.",
          en: "The header switch answers on tap, and the programme stays on screen until the next page is ready. Each venue remembers your day for 30 minutes.",
        },
      },
      {
        icon: "photo", tag: "improved",
        title: { nb: "Detaljer åpner seg før bildene", en: "Details open before images" },
        desc: {
          nb: "Arket glir opp med en gang. En plakat som ikke lastes viser forbokstaven, og på Kulturhus forsvinner bildet i stedet for å vises ødelagt.",
          en: "The sheet slides up at once. A poster that fails to load shows its first letter, and on Kulturhus a broken image is left out.",
        },
      },
      {
        icon: "addHome", tag: "improved",
        title: { nb: "Tydeligere hjemskjerm-guide", en: "Clearer home screen guide" },
        desc: {
          nb: "Egne steg for iPhone, Android og datamaskin, med de samme symbolene du ser i nettleseren.",
          en: "Separate steps for iPhone, Android and computers, with the same symbols your browser shows.",
        },
      },
    ],
  },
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
  if (!silent) toast(say("Veiledningen er fullført.", "Guide completed."));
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

  setTimeout(() => {
    if (document.hidden || document.querySelector("dialog[open], .sheet.is-open")) return;
    const current = readStore();
    if (current.seenToastRelease === latest?.version && current.seenToastReinstall === REINSTALL_EPOCH) return;
    writeStore({ seenToastRelease: latest?.version || APP_RELEASE, seenToastReinstall: REINSTALL_EPOCH });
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
            "Står det fortsatt Cinema Info på hjemskjermen? Slik får du det nye ikonet. Appen oppdateres automatisk.",
            "Still seeing Cinema Info on your home screen? Follow the guide for the new icon. App updates are automatic."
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
  if (selectedPlatform !== detectPlatform()) return "";
  if (hooks.installState() === "available") {
    return `<button type="button" class="btn btn-primary rn-auto-btn" data-rn="auto-install">
      ${icon("download", "icon icon-sm")}${say("Installer Buen Info", "Install Buen Info")}</button>`;
  }
  if (!isStandalone()) return "";
  return `<div class="rn-auto">
    <div class="rn-auto-copy">
      <strong>${say("Du bruker allerede appen", "You're already using the app")}</strong>
      <p>${say(
        "Har du det nye ikonet? Da er du ferdig. Ellers kan du kopiere lenken og åpne den i nettleseren.",
        "If your icon matches the one above, you're done. Otherwise copy the link and open it in your browser."
      )}</p>
    </div>
    <a class="btn rn-auto-btn" href="${esc(CANONICAL_URL)}?reinstall=1" target="_blank" rel="noopener noreferrer">
      ${icon("external", "icon icon-sm")}${say("Åpne i nettleser", "Open in browser")}</a>
  </div>`;
}

function platformSteps(platform) {
  if (platform === "ios") return [
    {
      icon: "share",
      title: say("Åpne Buen Info i Safari", "Open Buen Info in Safari"),
      desc: say("Trykk på Del, firkanten med pil opp. Du finner den på verktøylinjen eller i sidemenyen.",
        "Tap Share, the square with an arrow pointing up. Look in the toolbar or the page menu."),
    },
    {
      icon: "addHome",
      title: say("Velg «Legg til på Hjem-skjerm»", "Choose Add to Home Screen"),
      desc: say("Rull ned i listen. Mangler valget, trykk «Rediger handlinger» nederst.",
        "Scroll down the list. If the option is missing, tap Edit Actions at the bottom."),
    },
    {
      icon: "check",
      title: say("Trykk «Legg til»", "Tap Add"),
      desc: say("Slå på «Åpne som nettapp» hvis du ser valget. Åpne Buen Info fra hjemskjermen.",
        "Turn on Open as Web App if you see it. Launch Buen Info from your home screen."),
    },
  ];
  if (platform === "android") return [
    {
      icon: "more",
      title: say("Åpne Buen Info i Chrome", "Open Buen Info in Chrome"),
      desc: say("Trykk på menyen med tre prikker. Er du i en annen app, kopier lenken og lim den inn i Chrome.",
        "Tap the three dots. If you're reading this inside another app, copy the link and paste it into Chrome."),
    },
    {
      icon: "addHome",
      title: say("Velg «Legg til på startskjermen»", "Choose Add to Home screen"),
      desc: say("Trykk «Installer» eller «Opprett snarvei». Noen nettlesere viser «Installer app» i menyen.",
        "Tap Install or Create shortcut. Some browsers show Install app directly in the menu."),
    },
    {
      icon: "check",
      title: say("Åpne det nye ikonet", "Open the new icon"),
      desc: say("Finner du ikke «Installer»? Se etter Buen Info i applisten. Du kan dra ikonet til startskjermen.",
        "No Install option? Check your app list for Buen Info. You can drag its icon to the home screen."),
    },
  ];
  return [
    {
      icon: "download",
      title: say("Chrome eller Edge", "Chrome or Edge"),
      desc: say("Åpne lenken og se etter installasjonsikonet i adressefeltet. Du kan også lagre et bokmerke.",
        "Open the link and look for the install icon in the address bar. You can also bookmark the page."),
    },
    {
      icon: "addHome",
      title: say("Safari på Mac", "Safari on Mac"),
      desc: say("Velg «Arkiv», deretter «Legg til i Dock» hvis valget er tilgjengelig.",
        "Open the File menu and choose Add to Dock if available."),
    },
  ];
}

function reinstallMarkup() {
  const steps = platformSteps(selectedPlatform)
    .map(
      (st) => `<li class="rn-step">
        <span class="rn-step-icon" aria-hidden="true">${icon(st.icon)}</span>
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
        <h2 class="fb-title" id="rnTitle">${say("Buen Info på hjemskjermen", "Buen Info on your home screen")}</h2>
        <p class="fb-sub">${say("Appen oppdateres automatisk.", "The app updates automatically.")}</p>
      </div>
      <button type="button" class="fb-close" data-rn="close" aria-label="${esc(say("Lukk", "Close"))}">${icon("close")}</button>
    </header>

    <div class="seg rn-plats" role="radiogroup" aria-label="${esc(say("Velg enhet", "Choose device"))}">
      ${SEG_IND}
      ${plats
        .map(
          ([id, label]) =>
            `<button type="button" class="seg-btn" role="radio" tabindex="${selectedPlatform === id ? 0 : -1}" aria-checked="${selectedPlatform === id}" data-rn-plat="${id}">${label}</button>`
        )
        .join("")}
    </div>

    ${autoActionCard()}
    <div class="rn-copy-bar">
      <input class="rn-url" readonly value="${esc(CANONICAL_URL)}" aria-label="${say("Nettadresse", "Web address")}">
      <button type="button" class="btn btn-sm" data-rn="copy">${icon("link", "icon icon-sm")}<span>${say("Kopier", "Copy")}</span></button>
    </div>

    <ol class="rn-steps" role="list">${steps}</ol>
    <p class="rn-hint">${say("Test det nye ikonet før du fjerner en gammel snarvei.", "Try the new icon before removing an old shortcut.")}</p>
    <footer class="rn-foot">
      <button type="button" class="btn" data-rn="notes">${say("Nyheter", "What's new")}</button>
      <button type="button" class="btn btn-primary" data-rn="done-reinstall">${icon("check", "icon icon-sm")}${say("Ferdig", "Done")}</button>
    </footer>
  </div>`;
}

function renderDialog() {
  if (!dialog) return;
  dialog.innerHTML = dialogView === "reinstall" ? reinstallMarkup() : notesMarkup();
  dialog.scrollTop = 0;
  if (dialog.open) dialog.querySelector(".fb-close")?.focus({ preventScroll: true });
  requestAnimationFrame(() => syncSegs(dialog));
}

function closeDialog() {
  if (!dialog?.open || dialog.classList.contains("is-leaving")) return;
  if (reducedMotion()) return dialog.close();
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

  dialog.addEventListener("keydown", e => {
    if (!e.target.matches("[data-rn-plat]") || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const buttons = [...dialog.querySelectorAll("[data-rn-plat]")];
    const delta = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
    buttons[(buttons.indexOf(e.target) + delta + buttons.length) % buttons.length].click();
  });
  dialog.addEventListener("click", async (e) => {
    if (e.target === dialog) return closeDialog();
    const platBtn = e.target.closest("[data-rn-plat]");
    if (platBtn) {
      selectedPlatform = platBtn.dataset.rnPlat;
      renderDialog();
      dialog.querySelector('[data-rn-plat][aria-checked="true"]').focus({ preventScroll: true });
      return;
    }
    const act = e.target.closest("[data-rn]")?.dataset.rn;
    if (!act) return;
    if (act === "close") return closeDialog();
    if (act === "reinstall") {
      dialogView = "reinstall";
      renderDialog();
      return;
    }
    if (act === "notes") {
      dialogView = "notes";
      renderDialog();
      return;
    }
    if (act === "done-reinstall") {
      closeDialog();
      markReinstallDone();
      return;
    }
    if (act === "auto-install") {
      await hooks.install();
      if (dialog?.open) renderDialog();
      return;
    }
    if (act === "copy") {
      const btn = e.target.closest("[data-rn='copy']");
      const span = btn?.querySelector("span");
      try {
        await navigator.clipboard.writeText(CANONICAL_URL);
        if (span) span.textContent = say("Kopiert ✓", "Copied ✓");
      } catch {
        const input = dialog.querySelector(".rn-url");
        input.focus();
        input.select();
        if (span) span.textContent = say("Kopier manuelt", "Copy manually");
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
