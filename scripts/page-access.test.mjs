import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initPageSwitch, getPageAccess, pageState, pageHref, currentPage } from "../public/js/page-access.js";

test("both entry URLs load the shared shell and preload only their own programme", () => {
  for (const page of ["kino", "kulturhus"]) {
    const url = new URL(pageHref(page));
    globalThis.location = new URL("?tab=day#event", url);
    assert.equal(currentPage(), page);
    const html = readFileSync(new URL("index.html", url), "utf8");
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ["day", "settings", "movies", "stats", "program", "files"]) {
      assert(ids.includes("tab-" + id) && ids.includes("view-" + id));
    }
    const schedules = [...html.matchAll(/href="([^"]+\.json)"/g)].map(m => new URL(m[1], url).href);
    const file = page === "kino" ? "program" : "kulturhus";
    assert.deepEqual(schedules, [new URL("data/" + file + ".json", pageHref("kino")).href]);
    assert.match(html, /<script src="[^"]*js\/app\.js\?v=dev" type="module">/);
    assert.match(html, new RegExp('data-page="' + page + '"[^>]*aria-current="page"'));
  }
});

test("only confirmed server grants open a tab, even after a successful check", async t => {
  globalThis.CINEMA_INFO_BRIDGE = { access: "https://example.invalid/api/access" };
  let answer;
  const fetch = t.mock.method(globalThis, "fetch", async () => answer());
  const read = getPageAccess;
  answer = () => Response.json({ pages: ["kino", "other"], requestedPages: ["kulturhus"] });
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(a, b);
  assert.deepEqual(a.pages, ["kino"]);
  assert.equal(pageState(a, "kulturhus", "kino"), "asked");
  answer = () => Response.json({ pages: ["kino", "kulturhus"] });
  assert.equal(pageState(await read(), "kulturhus", "kino"), "open");
  answer = () => { throw new Error("offline"); };
  const offline = await read();
  assert.equal(offline.known, false);
  assert.deepEqual(offline.pages, []);
  answer = () => new Response(null, { status: 401 });
  assert.deepEqual((await read()).pages, []);
  answer = () => Response.json({ pages: ["kulturhus"] });
  assert.equal(pageState(await read(), "kino", "kulturhus"), "ask");
});

test("warm switches are synchronous, but a hidden tab has to revalidate before switching", async t => {
  globalThis.CINEMA_INFO_BRIDGE = { access: "https://example.invalid/api/access" };
  globalThis.location = new URL(pageHref("kino"));
  globalThis.history = { pushState: (_, __, url) => { location.href = url; } };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  t.mock.method(globalThis, "setInterval", () => {});
  const element = page => Object.assign(new EventTarget(), {
    dataset: { page }, setAttribute() {}, removeAttribute() {}, focus() {},
    querySelector() { return null; }, closest() { return this; },
  });
  const [nav, main, kino, house] = [null, null, "kino", "kulturhus"].map(element);
  nav.querySelectorAll = () => [kino, house];
  document.getElementById = id => id === "pages" ? nav : main;
  const click = link => {
    const e = new Event("click", { cancelable: true });
    Object.defineProperty(e, "target", { value: link });
    e.button = 0;
    document.dispatchEvent(e);
  };
  let respond;
  t.mock.method(globalThis, "fetch", () => new Promise(resolve => { respond = resolve; }));
  const answer = async ({ pages = ["kino", "kulturhus"], open = false } = {}) => {
    respond(Response.json({ user: { username: "staff" }, pages, open }));
    await new Promise(resolve => setImmediate(resolve));
  };
  let active = "kino";
  let denied = false;
  let warmed;
  initPageSwitch({
    active: () => active,
    switchTo: page => { active = page; },
    warm: page => { warmed = page; },
    loaded: () => true,
    denied: () => { denied = true; },
  });
  assert.equal(warmed, undefined);
  await answer();
  assert.equal(warmed, "kulturhus");
  click(house);
  assert.equal(active, "kulturhus"); // No network response yet.
  await answer({ open: true }); // Tailscale turned on, same person and grants.
  assert.equal(denied, false);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  click(kino);
  assert.equal(active, "kulturhus");
  await answer();
  assert.equal(active, "kino");
  assert.equal(denied, false);
  window.dispatchEvent(new Event("offline"));
  click(house);
  assert.equal(active, "kino");
  await answer({ pages: ["kino"] });
  assert.equal(denied, true);
  assert.equal(active, "kino");
});
