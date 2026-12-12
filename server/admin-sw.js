/* The admin page's worker, scope /CinemaInfo/admin/. It only shows pushes:
 * someone asking to get in, someone who is in asking for the other page,
 * someone using an invite, a test. A request carries Let in / Say no
 * buttons that answer straight from the notification (Let in gives the
 * pages they asked for); anything else opens the admin page. It caches
 * nothing. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const ICON = "/CinemaInfo/assets/icons/icon-192.png";

async function tellPages() {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const page of pages) page.postMessage({ type: "changed" });
}

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { title: "Buen Info", body: event.data ? event.data.text() : "" };
  }
  const options = {
    body: d.body || "",
    tag: d.tag || "cinema-info",
    renotify: true,
    icon: ICON,
    data: { url: d.url || "/CinemaInfo/admin/", userId: d.userId || "", who: d.who || "", kind: d.kind || "account" },
    timestamp: Date.now(),
  };
  if (d.actions && d.userId) {
    options.actions = [
      { action: "approve", title: "Let in" },
      { action: "deny", title: "Say no" },
    ];
    options.requireInteraction = true;
  }
  event.waitUntil(
    Promise.all([self.registration.showNotification(d.title || "Buen Info", options), tellPages()]),
  );
});

async function open(url) {
  const target = new URL(url, self.location.origin).href;
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const page of pages) {
    if (page.url.startsWith(`${self.location.origin}/CinemaInfo/admin/`)) {
      await page.focus();
      if (page.url !== target && "navigate" in page) await page.navigate(target).catch(() => {});
      return;
    }
  }
  await self.clients.openWindow(target);
}

async function decide(action, data, title) {
  const res = await fetch(`/CinemaInfo/admin/api/users/${data.userId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cinema-Admin": "1" },
    // The account as the push saw it, so an old notification cannot undo a later decision.
    body: JSON.stringify({ action, expect: data.kind === "pages" ? "approved" : "waiting" }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await tellPages();
  const who = data.who || title.replace(/ wants into (Cinema|Buen) Info$/, "");
  const more = data.kind === "pages";
  await self.registration.showNotification(action === "approve" ? `${who} is let in` : `Said no to ${who}`, {
    tag: `done-${data.userId}`,
    icon: ICON,
    body: more
      ? action === "approve" ? "They have the page they asked for now." : "They keep the pages they had."
      : action === "approve" ? "Their waiting page opens the app now." : "Their page says not this time.",
    data: { url: "/CinemaInfo/admin/#people" },
  });
}

self.addEventListener("notificationclick", (event) => {
  const note = event.notification;
  const data = note.data || {};
  note.close();
  if ((event.action === "approve" || event.action === "deny") && data.userId) {
    // Off the tailnet the call fails; then the admin page opens instead.
    event.waitUntil(decide(event.action, data, note.title).catch(() => open(data.url)));
    return;
  }
  event.waitUntil(open(data.url || "/CinemaInfo/admin/"));
});
