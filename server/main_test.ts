// The gate end to end, in process: requests go straight to publicHandler,
// nothing listens on a port.
// deno test --allow-read --allow-write --allow-env server/
import { assert, assertEquals } from "jsr:@std/assert@1";

const quiet = { sanitizeOps: false, sanitizeResources: false };

const root = await Deno.makeTempDir({ prefix: "buen-main-" });
const siteDir = `${root}/site`;
const dataDir = `${root}/data`;
for (const dir of ["data", "js", "assets", "kulturhus"]) await Deno.mkdir(`${siteDir}/${dir}`, { recursive: true });
await Deno.mkdir(dataDir);
await Deno.writeTextFile(`${siteDir}/index.html`, "<!doctype html><title>kino app</title>");
await Deno.writeTextFile(`${siteDir}/kulturhus/index.html`, "<!doctype html><title>kulturhus app</title>");
await Deno.writeTextFile(`${siteDir}/data/program.json`, JSON.stringify({ shows: [{ eventId: "111" }] }));
await Deno.writeTextFile(`${siteDir}/data/kulturhus.json`, JSON.stringify({ shows: [{ id: "222" }, { id: null }] }));
await Deno.writeTextFile(`${siteDir}/js/core.js`, "export {};");
await Deno.writeTextFile(`${siteDir}/assets/favicon.svg`, "<svg/>");
Deno.env.set("SITE_DIR", siteDir);
Deno.env.set("DATA_DIR", dataDir);
Deno.env.delete("TAILNET_LOGIN");

const { publicHandler } = await import("./main.ts");
const { startAccess, register, decide } = await import("./access.ts");
const { startPages } = await import("./pages.ts");
await startAccess(dataDir);
await startPages({ siteDir, dataDir });

const PUBLIC = { "cf-connecting-ip": "203.0.113.9", "cf-ray": "x", "x-forwarded-proto": "https" };
const info = (hostname: string) =>
  ({ remoteAddr: { transport: "tcp", hostname, port: 1 }, completed: Promise.resolve() }) as unknown as Deno.ServeHandlerInfo;

type Opts = { cookie?: string; nav?: boolean; tailnet?: boolean; method?: string; body?: unknown; headers?: Record<string, string> };
function hit(path: string, o: Opts = {}) {
  const headers: Record<string, string> = {
    ...(o.tailnet ? {} : PUBLIC),
    "sec-fetch-mode": o.nav ? "navigate" : "cors",
    ...(o.cookie ? { cookie: o.cookie } : {}),
    ...(o.body ? { "content-type": "application/json", "x-cinema": "1", "sec-fetch-site": "same-origin" } : {}),
    ...o.headers,
  };
  const req = new Request(`https://t3lluz.com/CinemaInfo/${path}`, {
    method: o.method || (o.body ? "POST" : "GET"),
    headers,
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  return publicHandler(req, info(o.tailnet ? "127.0.0.1" : "172.30.0.9"));
}

async function account(username: string, pages?: string[], approve?: string[]) {
  const out = await register(
    { name: "Test Person", username, password: "correct horse", ...(pages ? { pages } : {}) },
    { country: "", device: "Test" },
  );
  if ("error" in out) throw new Error(out.error);
  if (approve !== undefined) await decide(out.user.id, approve.length ? { action: "approve", pages: approve } : { action: "approve" });
  return { user: out.user, cookie: `ci_session=${out.token}` };
}

const gateOf = (res: Response) => res.headers.get("x-cinema-gate");

Deno.test({
  name: "signed out: the sign-in page for pages, 401 for data",
  ...quiet,
  fn: async () => {
    const page = await hit("", { nav: true });
    assertEquals(page.status, 200);
    assertEquals(gateOf(page), "page");
    await page.body?.cancel();
    const data = await hit("data/kulturhus.json");
    assertEquals(data.status, 401);
    await data.body?.cancel();
    const icon = await hit("assets/favicon.svg");
    assertEquals(icon.status, 200);
    await icon.body?.cancel();
  },
});

Deno.test({
  name: "a legacy-style Kino account: Kino opens, Kulturhus does not",
  ...quiet,
  fn: async () => {
    // Approved with no choice of pages: what every account from before has.
    const { cookie } = await account("kino-person", undefined, []);
    const app = await hit("", { nav: true, cookie });
    assertEquals(app.status, 200);
    assertEquals(gateOf(app), null);
    assert((await app.text()).includes("kino app"));

    const data = await hit("data/kulturhus.json", { cookie });
    assertEquals(data.status, 403);
    assertEquals(data.headers.get("x-cinema-page"), "kulturhus");
    assertEquals(gateOf(data), null);
    await data.body?.cancel();

    const page = await hit("kulturhus/", { nav: true, cookie });
    assertEquals(gateOf(page), "page");
    await page.body?.cancel();

    const culture = await hit("api/kulturhus", { cookie });
    assertEquals(culture.status, 403);
    await culture.body?.cancel();

    const dx = await hit("api/dx", { cookie, body: { action: "seats", eventId: "222" } });
    assertEquals(dx.status, 403);
    await dx.body?.cancel();

    const me = await (await hit("api/access/me", { cookie })).json();
    assertEquals(me.pages, ["kino"]);
    assertEquals(me.requestedPages, []);
    assertEquals(me.open, false);

    // Asking for Kulturhus from Settings.
    const asked = await (await hit("api/access/request", { cookie, body: { pages: ["kulturhus"] } })).json();
    assertEquals(asked.pages, ["kino"]);
    assertEquals(asked.requestedPages, ["kulturhus"]);
  },
});

Deno.test({
  name: "a Kulturhus-only account is sent to its page and kept out of Kino data",
  ...quiet,
  fn: async () => {
    const { cookie } = await account("kh-person", ["kulturhus"], ["kulturhus"]);
    const home = await hit("", { nav: true, cookie });
    assertEquals(home.status, 302);
    assertEquals(home.headers.get("location"), "/CinemaInfo/kulturhus/");

    const page = await hit("kulturhus/", { nav: true, cookie });
    assertEquals(page.status, 200);
    assert((await page.text()).includes("kulturhus app"));

    const program = await hit("data/program.json", { cookie });
    assertEquals(program.status, 403);
    await program.body?.cancel();
    const own = await hit("data/kulturhus.json", { cookie });
    assertEquals(own.status, 200);
    assertEquals(own.headers.get("cache-control"), "private, no-cache");
    await own.body?.cancel();
    const code = await hit("js/core.js", { cookie });
    assertEquals(code.status, 200);
    await code.body?.cancel();

    // A check-in batch with only Kino ids answers no counts, not a 403 the
    // app would read as an expired DX session.
    const dx = await hit("api/dx", { cookie, body: { action: "scanned", eventIds: ["111"] } });
    assertEquals(dx.status, 200);
    assertEquals(await dx.json(), { counts: {} });
    const seats = await hit("api/dx", { cookie, body: { action: "seats", eventId: "111" } });
    assertEquals(seats.status, 403);
    assertEquals((await seats.json()).code, "page");

    const live = await hit("api/live", { cookie });
    assertEquals(live.status, 200);
    await live.body?.cancel();

    // The Kino address with ?page= offers to ask for it on the sign-in page.
    const login = await hit("login?page=kino", { nav: true, cookie });
    assertEquals(gateOf(login), "page");
    await login.body?.cancel();
  },
});

Deno.test({
  name: "waiting accounts see the sign-in page and get no data",
  ...quiet,
  fn: async () => {
    const { cookie } = await account("waiter", ["kino", "kulturhus"]);
    const page = await hit("", { nav: true, cookie });
    assertEquals(gateOf(page), "page");
    await page.body?.cancel();
    const live = await hit("api/live", { cookie });
    assertEquals(live.status, 401);
    assertEquals(gateOf(live), "waiting");
    await live.body?.cancel();
  },
});

Deno.test({
  name: "the tailnet opens everything, unless TAILNET_LOGIN; admin stays tailnet-only",
  ...quiet,
  fn: async () => {
    const data = await hit("data/kulturhus.json", { tailnet: true });
    assertEquals(data.status, 200);
    await data.body?.cancel();
    const me = await (await hit("api/access/me", { tailnet: true })).json();
    assertEquals(me.pages, ["kino", "kulturhus"]);
    assertEquals(me.open, true);
    assertEquals(me.tailnet, true);

    const outside = await hit("admin/", { nav: true });
    assertEquals(outside.status, 404);
    await outside.body?.cancel();

    Deno.env.set("TAILNET_LOGIN", "1");
    try {
      const shut = await hit("data/kulturhus.json", { tailnet: true });
      assertEquals(shut.status, 401);
      await shut.body?.cancel();
      const page = await hit("", { nav: true, tailnet: true });
      assertEquals(gateOf(page), "page");
      await page.body?.cancel();
      const me2 = await (await hit("api/access/me", { tailnet: true })).json();
      assertEquals(me2.pages, []);
      assertEquals(me2.open, false);
      assertEquals(me2.tailnet, true);
      // Signed in on the tailnet: that account's pages.
      const { cookie } = await account("preview", ["kulturhus"], ["kulturhus"]);
      const home = await hit("", { nav: true, tailnet: true, cookie });
      assertEquals(home.status, 302);
      await home.body?.cancel();
      const admin = await hit("admin/", { nav: true, tailnet: true });
      assertEquals(admin.status, 200);
      assert((await admin.text()).includes("Buen Info admin"));
    } finally {
      Deno.env.delete("TAILNET_LOGIN");
    }
  },
});

Deno.test({
  name: "a running tab sees grants, drops and revocation without signing in again",
  ...quiet,
  fn: async () => {
    const { cookie, user } = await account("switch-person", ["kino"], ["kino"]);
    const me = async () => (await hit("api/access/me", { cookie })).json();
    const expectStatus = async (path: string, status: number) => {
      const res = await hit(path, { cookie });
      assertEquals(res.status, status);
      await res.body?.cancel();
    };
    await expectStatus("data/kulturhus.json", 403);
    await decide(user.id, { action: "grant", page: "kulturhus" });
    assertEquals((await me()).pages, ["kino", "kulturhus"]);
    await expectStatus("data/kulturhus.json", 200);
    await decide(user.id, { action: "drop", page: "kino" });
    assertEquals((await me()).pages, ["kulturhus"]);
    await expectStatus("data/program.json", 403);
    await expectStatus("data/kulturhus.json", 200);
    await decide(user.id, { action: "revoke" });
    assertEquals((await me()).pages, []);
    await expectStatus("api/kulturhus", 401);
    await expectStatus("data/program.json", 401);
    await expectStatus("api/live", 401);
  },
});
