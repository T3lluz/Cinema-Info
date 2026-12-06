/**
 * Who may open Cinema Info.
 *
 * Everyone off the tailnet needs an account that Fredde has let in. People
 * make one on the sign-in page (server/gate.html), land on "waiting to be
 * let in", and Fredde gets a push on his phone and laptop plus a mail. Once
 * he approves them on /CinemaInfo/admin/ the waiting page opens the app by
 * itself. The account works on any device: sign in with the same username
 * and password.
 *
 * - Passwords: PBKDF2-SHA256, 600 000 rounds, a salt per account.
 * - Sessions: a random token in an HttpOnly cookie; only its SHA-256 is kept.
 *   Waiting and turned-off accounts keep their session, so their page can
 *   say where they stand and open the app the moment that changes.
 * - Invites: a link that makes an account that is let in straight away.
 * - Reset links: Fredde makes one on the admin page when someone forgets
 *   their password, and sends it to them himself. No mail addresses kept.
 *
 * One JSON file (data/access.json), written through a queue with a rename,
 * like feedback.json. A few dozen people at most.
 */
import { sendPush, type PushSubscriptionJSON } from "./webpush.ts";

export type Status = "waiting" | "approved" | "denied" | "revoked";

export type User = {
  id: string;
  username: string;
  name: string;
  note: string;
  status: Status;
  hash: string;
  salt: string;
  rounds: number;
  createdAt: string;
  decidedAt?: string;
  seenAt?: string;
  passwordAt?: string;
  via: "request" | "invite";
  country: string;
  device: string;
};

type Session = {
  /** SHA-256 of the cookie token, hex. */
  id: string;
  userId: string;
  createdAt: string;
  seenAt: string;
  device: string;
};

type Invite = { code: string; name: string; createdAt: string; expires: string; usedBy?: string };
type Reset = { code: string; userId: string; createdAt: string; expires: string };
type PushSub = PushSubscriptionJSON & { id: string; device: string; createdAt: string };

type Store = {
  users: User[];
  sessions: Session[];
  invites: Invite[];
  resets: Reset[];
  push: PushSub[];
  settings: { email: boolean };
};

export const COOKIE = "ci_session";
const ROUNDS = 600_000;
const MAX_WAITING = 40;
const INVITE_DAYS = 7;
const RESET_DAYS = 3;
const SESSION_IDLE_DAYS = 180;
const MAX_SESSIONS_PER_USER = 15;
const DAY = 86_400_000;

let file = "";
let outbox = "";
let outboxTmp = "";
let db: Store = emptyStore();
let writing: Promise<void> = Promise.resolve();
let dirty = false;
/** Bumped on every change the admin page should redraw for. */
let version = 0;

function emptyStore(): Store {
  return { users: [], sessions: [], invites: [], resets: [], push: [], settings: { email: true } };
}

export async function startAccess(dataDir: string) {
  file = `${dataDir}/access.json`;
  outbox = `${dataDir}/outbox`;
  outboxTmp = `${dataDir}/.outbox-tmp`;
  try {
    db = { ...emptyStore(), ...JSON.parse(await Deno.readTextFile(file)) };
  } catch {
    db = emptyStore();
  }
  await Deno.mkdir(outbox, { recursive: true });
  await Deno.mkdir(outboxTmp, { recursive: true });
  tidy();
  const waiting = db.users.filter((u) => u.status === "waiting").length;
  console.log(`access: ${db.users.length} accounts, ${waiting} waiting, ${db.push.length} push devices`);
  // "Last seen" changes on every request; it goes to disk once a minute.
  setInterval(() => {
    if (dirty) save();
  }, 60_000);
  setInterval(tidy, 6 * 3600_000);
}

function save() {
  dirty = false;
  version++;
  const snapshot = JSON.stringify(db, null, 2);
  writing = writing.then(async () => {
    const tmp = `${file}.tmp`;
    await Deno.writeTextFile(tmp, snapshot, { mode: 0o600 });
    await Deno.rename(tmp, file);
  }).catch((err) => console.error("access save failed", err));
  return writing;
}

/** Drop sessions nobody used in half a year, and links that ran out. */
function tidy() {
  const now = Date.now();
  const before = db.sessions.length + db.invites.length + db.resets.length;
  db.sessions = db.sessions.filter((s) => now - Date.parse(s.seenAt) < SESSION_IDLE_DAYS * DAY);
  db.invites = db.invites.filter((i) => !i.usedBy && Date.parse(i.expires) > now);
  db.resets = db.resets.filter((r) => Date.parse(r.expires) > now);
  if (db.sessions.length + db.invites.length + db.resets.length !== before) save();
}

export function accessVersion() {
  return version;
}

/* —— Small helpers ———————————————————————————————————————————————— */

const enc = new TextEncoder();

function hex(bytes: Uint8Array) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function token(bytes = 32) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(text: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

async function pbkdf2(password: string, salt: string, rounds: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: rounds },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}

function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function clean(value: unknown, max: number) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()
    .slice(0, max);
}

function cleanNote(value: unknown, max: number) {
  return String(value ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ")
    .replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

export function normUsername(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;

/** "Chrome on Android", roughly, from a user agent. */
export function deviceOf(ua: string | null) {
  ua = ua || "";
  const browsers: [string, string][] = [
    ["Edg/", "Edge"],
    ["OPR/", "Opera"],
    ["SamsungBrowser", "Samsung Internet"],
    ["Firefox/", "Firefox"],
    ["FxiOS", "Firefox"],
    ["CriOS", "Chrome"],
    ["Chrome/", "Chrome"],
    ["Safari/", "Safari"],
  ];
  const systems: [string, string][] = [
    ["Android", "Android"],
    ["iPhone", "iPhone"],
    ["iPad", "iPad"],
    ["Windows", "Windows"],
    ["Mac OS X", "Mac"],
    ["CrOS", "ChromeOS"],
    ["Linux", "Linux"],
  ];
  const browser = browsers.find(([k]) => ua.includes(k))?.[1] || "";
  const system = systems.find(([k]) => ua.includes(k))?.[1] || "";
  if (browser && system) return `${browser} on ${system}`;
  return browser || system || "Unknown device";
}

export type Where = { country: string; device: string };

function now() {
  return new Date().toISOString();
}

/* —— Sessions ————————————————————————————————————————————————————— */

export function readCookie(header: string | null) {
  for (const part of (header || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=").trim() || "";
  }
  return "";
}

export function sessionCookie(value: string, secure: boolean) {
  const maxAge = value ? 400 * 86400 : 0;
  return `${COOKIE}=${value}; Path=/CinemaInfo; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${
    secure ? "; Secure" : ""
  }`;
}

async function newSession(user: User, where: Where) {
  const raw = token();
  const session: Session = {
    id: await sha256(raw),
    userId: user.id,
    createdAt: now(),
    seenAt: now(),
    device: where.device,
  };
  db.sessions.push(session);
  const mine = db.sessions.filter((s) => s.userId === user.id);
  if (mine.length > MAX_SESSIONS_PER_USER) {
    const oldest = mine.sort((a, b) => a.seenAt.localeCompare(b.seenAt))[0];
    db.sessions = db.sessions.filter((s) => s !== oldest);
  }
  return raw;
}

/** The account behind a cookie, or null. Marks it as seen. */
export async function whoIs(cookieHeader: string | null) {
  const raw = readCookie(cookieHeader);
  if (!raw || raw.length > 100) return null;
  const id = await sha256(raw);
  const session = db.sessions.find((s) => s.id === id);
  if (!session) return null;
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) return null;
  const t = Date.now();
  if (t - Date.parse(session.seenAt) > 5 * 60_000) {
    session.seenAt = now();
    if (user.status === "approved") user.seenAt = session.seenAt;
    dirty = true;
  }
  return { user, session };
}

/* —— What people do on the sign-in page ——————————————————————————— */

type Fail = { error: string; code: string; status?: number };

function fail(code: string, error: string, status = 400): Fail {
  return { error, code, status };
}

function checkPassword(password: unknown): Fail | null {
  const p = String(password ?? "");
  if (p.length < 8) return fail("password-short", "The password needs at least 8 characters.");
  if (p.length > 200) return fail("password-long", "That password is too long.");
  return null;
}

export function publicUser(user: User) {
  return {
    name: user.name,
    username: user.username,
    status: user.status,
    createdAt: user.createdAt,
    via: user.via,
  };
}

export function findInvite(code: string) {
  const inv = db.invites.find((i) => i.code === code);
  if (!inv || inv.usedBy || Date.parse(inv.expires) < Date.now()) return null;
  return inv;
}

export function findReset(code: string) {
  const r = db.resets.find((x) => x.code === code);
  if (!r || Date.parse(r.expires) < Date.now()) return null;
  const user = db.users.find((u) => u.id === r.userId);
  return user ? { reset: r, user } : null;
}

export async function register(body: Record<string, unknown>, where: Where) {
  const name = clean(body.name, 60);
  const username = normUsername(body.username);
  const note = cleanNote(body.note, 300);
  const password = String(body.password ?? "");
  if (name.length < 2) return fail("name", "Write your name.");
  if (!USERNAME_RE.test(username)) {
    return fail(
      "username",
      "Usernames are 3 to 32 letters, digits, dots, dashes or underscores.",
    );
  }
  const bad = checkPassword(password);
  if (bad) return bad;
  if (db.users.some((u) => u.username === username)) {
    return fail("taken", "That username is taken.", 409);
  }

  const code = String(body.invite ?? "");
  const invite = code ? findInvite(code) : null;
  if (code && !invite) return fail("invite", "That invite link was used already or has run out.");
  if (!invite && db.users.filter((u) => u.status === "waiting").length >= MAX_WAITING) {
    return fail("full", "A lot of people are waiting already. Try again later.", 429);
  }

  const salt = token(16);
  const user: User = {
    id: crypto.randomUUID(),
    username,
    name,
    note,
    status: invite ? "approved" : "waiting",
    hash: await pbkdf2(password, salt, ROUNDS),
    salt,
    rounds: ROUNDS,
    createdAt: now(),
    decidedAt: invite ? now() : undefined,
    seenAt: invite ? now() : undefined,
    via: invite ? "invite" : "request",
    country: where.country,
    device: where.device,
  };
  // Someone may have taken the name while the hash was being made.
  if (db.users.some((u) => u.username === username)) {
    return fail("taken", "That username is taken.", 409);
  }
  db.users.push(user);
  if (invite) invite.usedBy = user.id;
  const raw = await newSession(user, where);
  await save();

  if (invite) {
    notify({
      title: `${user.name} joined Cinema Info`,
      body: `@${user.username} used the invite${invite.name ? ` for ${invite.name}` : ""}.`,
      tag: `access-${user.id}`,
      url: "/CinemaInfo/admin/#people",
    }, mailText(user, "came in with an invite link"));
  } else {
    notify({
      title: `${user.name} wants into Cinema Info`,
      body: [`@${user.username} · ${user.device}${user.country ? ` · ${user.country}` : ""}`, note]
        .filter(Boolean).join("\n"),
      tag: `access-${user.id}`,
      url: "/CinemaInfo/admin/#requests",
      actions: true,
      userId: user.id,
    }, mailText(user, "is waiting to be let in"));
  }
  return { user, token: raw };
}

/** Same work whether or not the name exists, so timing tells nothing. */
const DUMMY = { salt: "cinema-info-dummy-salt", hash: "" };

export async function login(body: Record<string, unknown>, where: Where) {
  const username = normUsername(body.username);
  const password = String(body.password ?? "");
  const user = db.users.find((u) => u.username === username);
  const hash = await pbkdf2(password.slice(0, 200), user?.salt || DUMMY.salt, user?.rounds || ROUNDS);
  if (!user || !password || !sameText(hash, user.hash)) {
    return fail("wrong", "Wrong username or password.", 401);
  }
  const raw = await newSession(user, where);
  if (user.status === "approved") user.seenAt = now();
  await save();
  return { user, token: raw };
}

export async function logout(sessionId: string, everywhere: boolean) {
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  db.sessions = everywhere
    ? db.sessions.filter((s) => s.userId !== session.userId)
    : db.sessions.filter((s) => s.id !== sessionId);
  await save();
}

export async function changePassword(
  user: User,
  sessionId: string,
  body: Record<string, unknown>,
) {
  const current = String(body.current ?? "");
  const hash = await pbkdf2(current.slice(0, 200), user.salt, user.rounds);
  if (!sameText(hash, user.hash)) return fail("wrong", "The current password is wrong.", 401);
  const bad = checkPassword(body.next);
  if (bad) return bad;
  await setPassword(user, String(body.next));
  // Other devices sign in again with the new password.
  db.sessions = db.sessions.filter((s) => s.userId !== user.id || s.id === sessionId);
  await save();
  return { ok: true };
}

async function setPassword(user: User, password: string) {
  user.salt = token(16);
  user.rounds = ROUNDS;
  user.hash = await pbkdf2(password, user.salt, ROUNDS);
  user.passwordAt = now();
}

export async function useReset(body: Record<string, unknown>, where: Where) {
  const found = findReset(String(body.code ?? ""));
  if (!found) return fail("reset", "That reset link was used already or has run out.");
  const bad = checkPassword(body.password);
  if (bad) return bad;
  const { reset, user } = found;
  await setPassword(user, String(body.password));
  db.resets = db.resets.filter((r) => r !== reset);
  db.sessions = db.sessions.filter((s) => s.userId !== user.id);
  const raw = await newSession(user, where);
  await save();
  return { user, token: raw };
}

/* —— The admin page —————————————————————————————————————————————— */

export function adminState() {
  const t = Date.now();
  return {
    users: [...db.users]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((u) => {
        const sessions = db.sessions.filter((s) => s.userId === u.id)
          .sort((a, b) => b.seenAt.localeCompare(a.seenAt));
        return {
          id: u.id,
          username: u.username,
          name: u.name,
          note: u.note,
          status: u.status,
          via: u.via,
          country: u.country,
          device: u.device,
          createdAt: u.createdAt,
          decidedAt: u.decidedAt,
          seenAt: sessions[0]?.seenAt || u.seenAt,
          devices: sessions.map((s) => ({ device: s.device, seenAt: s.seenAt })),
          reset: db.resets.some((r) => r.userId === u.id && Date.parse(r.expires) > t),
        };
      }),
    invites: db.invites.filter((i) => !i.usedBy && Date.parse(i.expires) > t),
    push: db.push.map((p) => ({ id: p.id, device: p.device, createdAt: p.createdAt, endpoint: p.endpoint })),
    settings: db.settings,
    waiting: db.users.filter((u) => u.status === "waiting").length,
  };
}

export function waitingCount() {
  return db.users.filter((u) => u.status === "waiting").length;
}

export async function decide(id: string, body: Record<string, unknown>) {
  const user = db.users.find((u) => u.id === id);
  if (!user) return null;
  const action = String(body.action ?? "");
  let extra: Record<string, unknown> = {};
  if (action === "approve" || action === "deny" || action === "revoke") {
    user.status = action === "approve" ? "approved" : action === "deny" ? "denied" : "revoked";
    user.decidedAt = now();
  } else if (action === "delete") {
    db.users = db.users.filter((u) => u !== user);
    db.sessions = db.sessions.filter((s) => s.userId !== id);
    db.resets = db.resets.filter((r) => r.userId !== id);
  } else if (action === "signout") {
    db.sessions = db.sessions.filter((s) => s.userId !== id);
  } else if (action === "rename") {
    const name = clean(body.name, 60);
    if (name.length < 2) return fail("name", "A name needs at least 2 characters.");
    user.name = name;
  } else if (action === "reset") {
    db.resets = db.resets.filter((r) => r.userId !== id);
    const reset: Reset = {
      code: token(18),
      userId: id,
      createdAt: now(),
      expires: new Date(Date.now() + RESET_DAYS * DAY).toISOString(),
    };
    db.resets.push(reset);
    extra = { code: reset.code };
  } else {
    return fail("action", "Unknown action.");
  }
  await save();
  return { ok: true, ...extra };
}

export async function makeInvite(body: Record<string, unknown>) {
  const invite: Invite = {
    code: token(18),
    name: clean(body.name, 60),
    createdAt: now(),
    expires: new Date(Date.now() + INVITE_DAYS * DAY).toISOString(),
  };
  db.invites.push(invite);
  await save();
  return invite;
}

export async function dropInvite(code: string) {
  const before = db.invites.length;
  db.invites = db.invites.filter((i) => i.code !== code);
  if (db.invites.length === before) return false;
  await save();
  return true;
}

export async function setSettings(body: Record<string, unknown>) {
  if (typeof body.email === "boolean") db.settings.email = body.email;
  await save();
  return db.settings;
}

/* —— Push subscriptions ——————————————————————————————————————————— */

export async function addPush(body: Record<string, unknown>, device: string) {
  const sub = body.subscription as PushSubscriptionJSON | undefined;
  const endpoint = String(sub?.endpoint ?? "");
  const p256dh = String(sub?.keys?.p256dh ?? "");
  const auth = String(sub?.keys?.auth ?? "");
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) {
    return fail("subscription", "That is not a push subscription.");
  }
  db.push = db.push.filter((p) => p.endpoint !== endpoint);
  db.push.push({
    id: crypto.randomUUID(),
    endpoint,
    keys: { p256dh: p256dh.slice(0, 200), auth: auth.slice(0, 100) },
    device: clean(body.device, 60) || device,
    createdAt: now(),
  });
  await save();
  return { ok: true };
}

export async function dropPush(body: Record<string, unknown>) {
  const before = db.push.length;
  db.push = db.push.filter((p) => p.id !== body.id && p.endpoint !== body.endpoint);
  if (db.push.length !== before) await save();
  return { ok: true };
}

/* —— Telling Fredde ——————————————————————————————————————————————— */

type Note = {
  title: string;
  body: string;
  tag: string;
  url: string;
  actions?: boolean;
  userId?: string;
};

function mailText(user: User, what: string) {
  return {
    subject: `Cinema Info: ${user.name} ${what}`,
    text: [
      `${user.name} (@${user.username}) ${what}.`,
      "",
      user.note ? `They wrote: ${user.note}` : "They did not write a note.",
      `Device: ${user.device}${user.country ? `, from ${user.country}` : ""}`,
      `Asked: ${new Date(user.createdAt).toLocaleString("en-GB", { timeZone: "Europe/Oslo" })}`,
      "",
      "Let them in or say no on the admin page (tailnet only):",
      "https://t3lluz.com/CinemaInfo/admin/#requests",
    ].join("\n"),
  };
}

/** Push to every subscribed device, and queue a mail if mail is on. */
export function notify(note: Note, mail?: { subject: string; text: string }) {
  (async () => {
    const subs = [...db.push];
    const results = await Promise.all(
      subs.map((s) => sendPush(s, note, { topic: note.tag })),
    );
    const gone = new Set(subs.filter((_, i) => results[i] === "gone").map((s) => s.id));
    if (gone.size) {
      db.push = db.push.filter((p) => !gone.has(p.id));
      await save();
      console.log(`push: dropped ${gone.size} expired subscription(s)`);
    }
    const sent = results.filter((r) => r === "ok").length;
    console.log(`notify: "${note.title}" pushed to ${sent}/${subs.length} device(s)`);
  })().catch((err) => console.error("push failed", err));

  if (mail && db.settings.email) queueMail(mail).catch((err) => console.error("mail queue failed", err));
}

/**
 * The host sends the mail: deploy/server/send-mail.sh, started by a
 * systemd path unit the moment a file lands in data/outbox. Written
 * elsewhere first and moved in, so it never reads half a file.
 */
export async function queueMail(mail: { subject: string; text: string }) {
  const name = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.json`;
  await Deno.writeTextFile(`${outboxTmp}/${name}`, JSON.stringify(mail));
  await Deno.rename(`${outboxTmp}/${name}`, `${outbox}/${name}`);
}

export async function testNotify() {
  const subs = [...db.push];
  const results = await Promise.all(
    subs.map((s) =>
      sendPush(s, {
        title: "Cinema Info test",
        body: "Notifications reach this device.",
        tag: "test",
        url: "/CinemaInfo/admin/#alerts",
      }, { topic: "test" })
    ),
  );
  const gone = new Set(subs.filter((_, i) => results[i] === "gone").map((s) => s.id));
  if (gone.size) {
    db.push = db.push.filter((p) => !gone.has(p.id));
    await save();
  }
  let mailed = false;
  if (db.settings.email) {
    await queueMail({
      subject: "Cinema Info: test mail",
      text: "Mail from the Cinema Info admin page reaches you.\n\nhttps://t3lluz.com/CinemaInfo/admin/",
    });
    mailed = true;
  }
  return {
    pushed: results.filter((r) => r === "ok").length,
    devices: subs.length,
    dropped: gone.size,
    mailed,
  };
}
