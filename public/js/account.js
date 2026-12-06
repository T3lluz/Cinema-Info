/**
 * The account this page is signed in with, for Settings → Account: who
 * you are, a new password, signing out here or on every device.
 *
 * Only on t3lluz.com, where the server's sign-in gate sits in front of
 * the app (server/access.ts). Fredde's own devices come in over the
 * tailnet without an account; Settings links them to the admin page.
 *
 * The password form is its own <dialog>, like Feedback, so a Settings
 * redraw never wipes what someone is typing.
 */
import { ACCESS_URL, t, icon, escapeHtml } from "./core.js?v=dev";
import { toast, hapticTick } from "./ui.js?v=dev";

/** { status: "approved" | "none" | …, user: { name, username } | null, tailnet } */
export const account = { known: false, status: "none", user: null, tailnet: false };

let dialog = null;
let busy = false;

export function accountAvailable() {
  return Boolean(ACCESS_URL);
}

/** Ask the server who this is; `then` redraws Settings once it knows. */
export async function loadAccount(then) {
  if (!ACCESS_URL) return;
  try {
    const res = await fetch(`${ACCESS_URL}/me`, { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const me = await res.json();
    Object.assign(account, { known: true, status: me.status, user: me.user, tailnet: me.tailnet });
    then?.();
  } catch {
    // Offline: Settings shows the account section once it is back.
  }
}

async function post(route, body) {
  try {
    const res = await fetch(`${ACCESS_URL}/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cinema": "1" },
      credentials: "same-origin",
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { code: "network" } };
  }
}

/** Sign out here (or everywhere); the reload shows the sign-in page. */
export async function signOut(everywhere = false) {
  if (!confirm(t(everywhere ? "accountSignOutAllAsk" : "accountSignOutAsk"))) return;
  hapticTick("medium");
  const res = await post("logout", { everywhere });
  if (!res.ok) {
    toast(t("accountError"));
    return;
  }
  // Clear what this device kept of the programme, so a shared phone
  // shows nothing once its user has signed out.
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("cinema-info")).map((k) => caches.delete(k)));
  } catch {
    // No Cache Storage: nothing kept.
  }
  location.replace(location.pathname);
}

/* —— Change password ——————————————————————————————————————————————— */

function markup() {
  return `<form class="fb-panel" novalidate>
    <header class="fb-head">
      <span class="fb-icon">${icon("key")}</span>
      <div class="fb-titles">
        <h2 class="fb-title" id="pwTitle">${escapeHtml(t("accountPassword"))}</h2>
        <p class="fb-sub">${escapeHtml(t("accountPasswordSub"))}</p>
      </div>
      <button type="button" class="fb-close" data-pw="close" aria-label="${escapeHtml(t("sheetClose"))}">${icon("close")}</button>
    </header>
    <input type="text" name="username" autocomplete="username" value="${escapeHtml(account.user?.username || "")}" hidden>
    <input class="fb-name" name="current" type="password" maxlength="200" autocomplete="current-password"
      aria-label="${escapeHtml(t("accountCurrent"))}" placeholder="${escapeHtml(t("accountCurrent"))}">
    <input class="fb-name" name="next" type="password" maxlength="200" minlength="8" autocomplete="new-password"
      aria-label="${escapeHtml(t("accountNew"))}" placeholder="${escapeHtml(t("accountNew"))}">
    <input class="fb-name" name="again" type="password" maxlength="200" autocomplete="new-password"
      aria-label="${escapeHtml(t("accountAgain"))}" placeholder="${escapeHtml(t("accountAgain"))}">
    <p class="fb-msg" role="status" aria-live="polite"></p>
    <div class="fb-actions">
      <button type="button" class="btn" data-pw="close">${escapeHtml(t("feedbackCancel"))}</button>
      <button type="submit" class="btn btn-primary" data-pw="save">${escapeHtml(t("accountSave"))}</button>
    </div>
  </form>`;
}

function say(text, kind = "") {
  const el = dialog?.querySelector(".fb-msg");
  if (!el) return;
  el.textContent = text;
  el.className = `fb-msg${kind ? ` is-${kind}` : ""}`;
}

function close() {
  if (!dialog?.open) return;
  dialog.classList.add("is-leaving");
  setTimeout(() => {
    dialog.classList.remove("is-leaving");
    dialog.close();
  }, 180);
}

async function save() {
  if (busy) return;
  const f = dialog.querySelector("form");
  const current = f.current.value;
  const next = f.next.value;
  if (!current) {
    say(t("accountNeedCurrent"), "err");
    return f.current.focus();
  }
  if (next.length < 8) {
    say(t("accountShort"), "err");
    return f.next.focus();
  }
  if (next !== f.again.value) {
    say(t("accountMismatch"), "err");
    return f.again.focus();
  }
  busy = true;
  const btn = f.querySelector('[data-pw="save"]');
  btn.disabled = true;
  const res = await post("password", { current, next });
  busy = false;
  btn.disabled = false;
  if (res.ok) {
    hapticTick("medium");
    close();
    toast(t("accountSaved"));
    return;
  }
  const code = res.data.code;
  say(
    t(code === "wrong" ? "accountWrong" : code === "rate" ? "accountRate" : code === "password-short" ? "accountShort" : "accountError"),
    "err"
  );
}

export function openPassword() {
  if (!account.user) return;
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.className = "fb";
    dialog.setAttribute("aria-labelledby", "pwTitle");
    document.body.append(dialog);
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog || e.target.closest('[data-pw="close"]')) close();
    });
    dialog.addEventListener("submit", (e) => {
      e.preventDefault();
      save();
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
  }
  dialog.innerHTML = markup();
  dialog.showModal();
  if (window.matchMedia("(hover: hover)").matches) dialog.querySelector('[name="current"]').focus();
}
