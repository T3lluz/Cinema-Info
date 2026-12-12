// deno test --allow-read --allow-write --allow-env server/
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  adminState,
  decide,
  makeInvite,
  pagesOf,
  publicUser,
  register,
  requestPagesFor,
  startAccess,
  type User,
  waitingCount,
} from "./access.ts";

// startAccess keeps timers running; the store is one per process.
const quiet = { sanitizeOps: false, sanitizeResources: false };
const where = { country: "NO", device: "Test" };

async function fresh(seed?: unknown) {
  const dir = await Deno.makeTempDir({ prefix: "buen-access-" });
  if (seed) await Deno.writeTextFile(`${dir}/access.json`, JSON.stringify(seed));
  await startAccess(dir);
  return dir;
}

function legacyUser(id: string, status: User["status"]): User {
  return {
    id,
    username: `user-${id.slice(0, 4)}`,
    name: "Old Account",
    note: "",
    status,
    hash: "x",
    salt: "y",
    rounds: 1,
    createdAt: "2026-01-01T10:00:00.000Z",
    via: "request",
    country: "",
    device: "Chrome on Android",
  };
}

const user = (id: string) => adminState().users.find((u) => u.id === id)!;

async function signUp(username: string, extra: Record<string, unknown> = {}) {
  const out = await register({ name: "Ola Test", username, password: "correct horse", ...extra }, where);
  if ("error" in out) throw new Error(out.error);
  return out.user;
}

Deno.test({
  name: "accounts from before keep Kino and nothing else",
  ...quiet,
  fn: async () => {
    const approvedId = "aaaaaaaa-0000-4000-8000-000000000001";
    const waitingId = "aaaaaaaa-0000-4000-8000-000000000002";
    await fresh({
      users: [legacyUser(approvedId, "approved"), legacyUser(waitingId, "waiting")],
      sessions: [],
      invites: [{ code: "oldinvite123", name: "Kari", createdAt: "2026-12-01T00:00:00Z", expires: "2099-01-01T00:00:00Z" }],
      resets: [],
      push: [],
      settings: { email: false },
    });
    assertEquals(user(approvedId).pages, ["kino"]);
    assertEquals(user(approvedId).requested, []);
    // A waiting account from before was asking for Kino.
    assertEquals(user(waitingId).requested, ["kino"]);
    assertEquals(adminState().invites[0].pages, ["kino"]);

    // The push's Let in, with no pages: they get Kino.
    const r = await decide(waitingId, { action: "approve" });
    assert(r && !("error" in r));
    assertEquals(user(waitingId).pages, ["kino"]);
    assertEquals(user(waitingId).status, "approved");

    // The old invite link still works, and gives Kino.
    const invited = await signUp("kari", { invite: "oldinvite123" });
    assertEquals(invited.status, "approved");
    assertEquals(pagesOf(invited), ["kino"]);
    // An old sign-in page sends no pages: a request for Kino.
    const old = await signUp("plain");
    assertEquals(old.status, "waiting");
    assertEquals(publicUser(old).requestedPages, ["kino"]);
    assertEquals(pagesOf(old), []);
  },
});

Deno.test({
  name: "new accounts pick one page or both, and Fredde picks what they get",
  ...quiet,
  fn: async () => {
    await fresh();
    const none = await register({ name: "No Page", username: "nopage", password: "correct horse", pages: [] }, where);
    assertEquals("error" in none && none.code, "pages");

    const kh = await signUp("kh-only", { pages: ["kulturhus"] });
    assertEquals(publicUser(kh).requestedPages, ["kulturhus"]);
    const both = await signUp("both", { pages: ["kulturhus", "kino"] });
    assertEquals(publicUser(both).requestedPages, ["kino", "kulturhus"]);
    assertEquals(waitingCount(), 2);

    await decide(kh.id, { action: "approve", pages: ["kulturhus"] });
    assertEquals(pagesOf(kh), ["kulturhus"]);
    // Fewer than they asked for is a no to the rest.
    await decide(both.id, { action: "approve", pages: ["kino"] });
    assertEquals(pagesOf(both), ["kino"]);
    assertEquals(user(both.id).requested, []);
    assertEquals(waitingCount(), 0);

    const bad = await decide(kh.id, { action: "approve", pages: [] });
    assertEquals(bad && "error" in bad && bad.code, "pages");
  },
});

Deno.test({
  name: "someone who is in asks for the other page",
  ...quiet,
  fn: async () => {
    await fresh();
    const u = await signUp("asker", { pages: ["kino"] });
    await decide(u.id, { action: "approve", pages: ["kino"] });

    const out = await requestPagesFor(u, { pages: ["kulturhus", "kino"] });
    assert(!("error" in out));
    assertEquals(publicUser(u).requestedPages, ["kulturhus"]);
    assertEquals(pagesOf(u), ["kino"]);
    assertEquals(waitingCount(), 1);
    assertEquals(adminState().asking, 1);

    // The push's Say no: the request goes, the account stays.
    await decide(u.id, { action: "deny" });
    assertEquals(u.status, "approved");
    assertEquals(pagesOf(u), ["kino"]);
    assertEquals(publicUser(u).requestedPages, []);

    // Asked again, the push's Let in gives what they asked for.
    await requestPagesFor(u, { pages: ["kulturhus"] });
    await decide(u.id, { action: "approve" });
    assertEquals(pagesOf(u), ["kino", "kulturhus"]);
    assertEquals(waitingCount(), 0);

    // Taking one page away, but never the last.
    await decide(u.id, { action: "drop", page: "kino" });
    assertEquals(pagesOf(u), ["kulturhus"]);
    const last = await decide(u.id, { action: "drop", page: "kulturhus" });
    assertEquals(last && "error" in last && last.code, "pages");
    await decide(u.id, { action: "grant", page: "kino" });
    assertEquals(pagesOf(u), ["kino", "kulturhus"]);
    await decide(u.id, { action: "pages", pages: ["kino"] });
    assertEquals(pagesOf(u), ["kino"]);

    // Turned off: no pages, nothing to ask for. Back on: what they had.
    await decide(u.id, { action: "revoke" });
    assertEquals(pagesOf(u), []);
    const off = await requestPagesFor(u, { pages: ["kulturhus"] });
    assertEquals("error" in off && off.code, "off");
    // An old page-request push answered after the revoke changes nothing.
    const stale = await decide(u.id, { action: "approve", expect: "approved" });
    assertEquals(stale && "error" in stale && stale.code, "stale");
    assertEquals(u.status, "revoked");
    await decide(u.id, { action: "approve" });
    assertEquals(pagesOf(u), ["kino"]);
  },
});

Deno.test({
  name: "a waiting account can change what it asks for",
  ...quiet,
  fn: async () => {
    await fresh();
    const u = await signUp("changer", { pages: ["kino"] });
    await requestPagesFor(u, { pages: ["kulturhus"] });
    assertEquals(publicUser(u).requestedPages, ["kulturhus"]);
    assertEquals(u.status, "waiting");
  },
});

Deno.test({
  name: "invites give their pages; ticking more is a request",
  ...quiet,
  fn: async () => {
    await fresh();
    const empty = await makeInvite({ name: "Nobody", pages: [] });
    assertEquals("error" in empty && empty.code, "pages");
    const inv = await makeInvite({ name: "Kari", pages: ["kulturhus"] });
    assert(!("error" in inv));
    const u = await signUp("kari2", { invite: inv.code, pages: ["kino", "kulturhus"] });
    assertEquals(u.status, "approved");
    assertEquals(pagesOf(u), ["kulturhus"]);
    assertEquals(publicUser(u).requestedPages, ["kino"]);
    assertEquals(waitingCount(), 1);
  },
});
