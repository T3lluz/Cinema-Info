/**
 * Web Push from the server, with nothing but WebCrypto.
 *
 * The admin page subscribes each of Fredde's browsers (phone, laptop) to
 * push. When someone asks to get in, the server encrypts a short note for
 * every subscription (RFC 8291, aes128gcm) and posts it to the browser's
 * push service, signed with the server's VAPID key (RFC 8292). The push
 * service only ever sees ciphertext.
 *
 * The VAPID key pair is made on first start and kept in data/vapid.json.
 * Losing it only means re-enabling notifications on each device.
 */

export type PushSubscriptionJSON = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

type Vapid = { publicKey: string; jwk: JsonWebKey };

/** Bytes backed by a plain ArrayBuffer, which is what WebCrypto takes. */
type Bytes = Uint8Array<ArrayBuffer>;

const enc = new TextEncoder();
let vapid: Vapid | null = null;
let signingKey: CryptoKey | null = null;

export function b64url(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(text: string): Bytes {
  const s = text.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmac(key: Bytes, data: Bytes) {
  const k = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** HKDF with a single block of output, which is all RFC 8291 needs. */
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);
}

/** An uncompressed P-256 point (65 bytes) as a public JWK. */
function pointToJwk(raw: Uint8Array): JsonWebKey {
  return {
    kty: "EC",
    crv: "P-256",
    x: b64url(raw.slice(1, 33)),
    y: b64url(raw.slice(33, 65)),
    ext: true,
  };
}

/**
 * Encrypt one message for one subscription (RFC 8291 section 3 and 4).
 * `fixed` is only for checking against the RFC's worked example.
 */
export async function encryptPayload(
  payload: Bytes,
  sub: PushSubscriptionJSON,
  fixed?: { asPrivate: JsonWebKey; asPublic: Bytes; salt: Bytes },
) {
  const uaPublic = unb64url(sub.keys.p256dh);
  const authSecret = unb64url(sub.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("bad subscription keys");

  let asPrivate: CryptoKey;
  let asPublic: Bytes;
  if (fixed) {
    asPrivate = await crypto.subtle.importKey(
      "jwk",
      fixed.asPrivate,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    asPublic = fixed.asPublic;
  } else {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    ) as CryptoKeyPair;
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  }
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));

  const uaKey = await crypto.subtle.importKey(
    "jwk",
    pointToJwk(uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asPrivate, 256),
  );

  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      concat(payload, new Uint8Array([2])),
    ),
  );

  // Header: salt, record size (4096), key id length, key id (as_public).
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

/* —— VAPID ———————————————————————————————————————————————————————— */

export async function startPush(dataDir: string) {
  const file = `${dataDir}/vapid.json`;
  try {
    vapid = JSON.parse(await Deno.readTextFile(file));
  } catch {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    ) as CryptoKeyPair;
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    vapid = { publicKey: b64url(raw), jwk: await crypto.subtle.exportKey("jwk", pair.privateKey) };
    await Deno.writeTextFile(file, JSON.stringify(vapid), { mode: 0o600 });
    console.log("push: made a new VAPID key");
  }
  signingKey = await crypto.subtle.importKey(
    "jwk",
    vapid!.jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

export function vapidPublicKey() {
  return vapid?.publicKey || "";
}

const jwtCache = new Map<string, { jwt: string; until: number }>();

async function vapidJwt(audience: string, subject: string) {
  const hit = jwtCache.get(audience);
  if (hit && hit.until > Date.now() + 60_000) return hit.jwt;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const head = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64url(enc.encode(JSON.stringify({ aud: audience, exp, sub: subject })));
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey!,
      enc.encode(`${head}.${body}`),
    ),
  );
  const jwt = `${head}.${body}.${b64url(sig)}`;
  jwtCache.set(audience, { jwt, until: exp * 1000 });
  return jwt;
}

/**
 * Send one message. Resolves to "ok", "gone" (the subscription is dead and
 * should be dropped) or "failed".
 */
export async function sendPush(
  sub: PushSubscriptionJSON,
  message: unknown,
  { subject = "https://t3lluz.com/CinemaInfo/", ttl = 86_400, topic = "" } = {},
): Promise<"ok" | "gone" | "failed"> {
  if (!signingKey || !vapid) return "failed";
  let url: URL;
  try {
    url = new URL(sub.endpoint);
    if (url.protocol !== "https:") return "gone";
  } catch {
    return "gone";
  }
  try {
    const body = await encryptPayload(enc.encode(JSON.stringify(message)), sub);
    const jwt = await vapidJwt(url.origin, subject);
    const headers: Record<string, string> = {
      Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttl),
      Urgency: "high",
    };
    // A newer message with the same topic replaces one still waiting.
    if (topic) headers.Topic = topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
    const res = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel();
    if (res.status === 404 || res.status === 410) return "gone";
    if (!res.ok) {
      console.warn(`push: ${url.host} answered ${res.status}`);
      return "failed";
    }
    return "ok";
  } catch (err) {
    console.warn(`push: ${url.host} failed`, err);
    return "failed";
  }
}
