// Minimal OAuth 2.0 server for account linking with Google Home.
// There is exactly one user (you). Tokens are HMAC-signed and stored nowhere.
// To invalidate all tokens: change TOKEN_SECRET.

import { passwordPage } from "./ui.js";

const enc = new TextEncoder();
const CODE_TTL = 10 * 60; // s
const ACCESS_TTL = 60 * 60; // s

const GOOGLE_REDIRECT = /^https:\/\/oauth-redirect(?:-sandbox)?\.googleusercontent\.com\/r\/([^/?#]+)$/;

// ---------- Tokens ----------

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function signToken(secret, payload) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}

/** Returns the payload if signature, type and expiry are valid, otherwise null. */
export async function verifyToken(secret, token, type) {
  const [body, sig] = String(token ?? "").split(".");
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(sig), enc.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    if (payload.t !== type) return null;
    if (payload.exp && payload.exp < now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function now() {
  return Math.floor(Date.now() / 1000);
}

/** Constant-time comparison (against timing attacks). */
export async function safeEqual(a, b) {
  const key = await hmacKey("cmp");
  const [ha, hb] = await Promise.all([
    crypto.subtle.sign("HMAC", key, enc.encode(String(a))),
    crypto.subtle.sign("HMAC", key, enc.encode(String(b))),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

// ---------- Endpoints ----------

function validRedirect(env, uri) {
  const m = GOOGLE_REDIRECT.exec(uri ?? "");
  if (!m) return false;
  return !env.GOOGLE_PROJECT_ID || m[1] === env.GOOGLE_PROJECT_ID;
}

/** GET/POST /auth – Google sends you here, you confirm with your link password. */
export async function handleAuth(request, env) {
  const params =
    request.method === "POST" ? new URLSearchParams(await request.text()) : new URL(request.url).searchParams;
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  const state = params.get("state") ?? "";

  if (!(await safeEqual(clientId, env.GOOGLE_CLIENT_ID)) || !validRedirect(env, redirectUri)) {
    console.warn(`Account linking rejected: client_id ${clientId === env.GOOGLE_CLIENT_ID ? "matches" : "does NOT match"}, redirect_uri=${redirectUri}`);
    return new Response("Invalid request (client_id or redirect_uri)", { status: 400 });
  }

  let error = "";
  if (request.method === "POST") {
    if (await safeEqual(params.get("password") ?? "", env.LINK_PASSWORD)) {
      const code = await signToken(env.TOKEN_SECRET, { t: "code", ru: redirectUri, exp: now() + CODE_TTL });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      target.searchParams.set("state", state);
      console.log(`Account linking: password correct, redirecting to ${redirectUri} (state ${state ? "present" : "MISSING"})`);
      return Response.redirect(target.toString(), 302);
    }
    console.warn("Account linking: wrong password");
    error = "Wrong password.";
    await new Promise((r) => setTimeout(r, 1000)); // slows down guessing
  }

  return passwordPage({
    title: "Link with Google Home",
    intro: "Enter your link password. Google Home can then control your FRITZ!Box thermostats.",
    button: "Link",
    hidden: { client_id: clientId, redirect_uri: redirectUri, state },
    error,
  });
}

/** POST /token – Google exchanges a code or refresh token for an access token. */
export async function handleToken(request, env) {
  const params = new URLSearchParams(await request.text());
  let clientId = params.get("client_id");
  let clientSecret = params.get("client_secret");
  const basic = /^Basic\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  if (basic) {
    const [id, secret] = atob(basic[1]).split(":");
    clientId = decodeURIComponent(id);
    clientSecret = decodeURIComponent(secret ?? "");
  }

  const clientOk =
    (await safeEqual(clientId ?? "", env.GOOGLE_CLIENT_ID)) &
    (await safeEqual(clientSecret ?? "", env.GOOGLE_CLIENT_SECRET));
  const grant = params.get("grant_type");
  if (!clientOk) {
    console.warn(`Token (${grant}): client_id/client_secret do not match – check the values in the Google Console`);
    return json({ error: "invalid_client" }, 401);
  }

  if (grant === "authorization_code") {
    const code = await verifyToken(env.TOKEN_SECRET, params.get("code"), "code");
    if (!code) {
      console.warn("Token (authorization_code): code invalid or expired");
      return json({ error: "invalid_grant" }, 400);
    }
    if (code.ru !== params.get("redirect_uri")) {
      console.warn(`Token (authorization_code): redirect_uri does not match (${params.get("redirect_uri")} instead of ${code.ru})`);
      return json({ error: "invalid_grant" }, 400);
    }
    console.log("Token: account linking complete, access token issued");
    return json({
      token_type: "Bearer",
      access_token: await accessToken(env),
      refresh_token: await signToken(env.TOKEN_SECRET, { t: "refresh", iat: now() }),
      expires_in: ACCESS_TTL,
    });
  }
  if (grant === "refresh_token") {
    const refresh = await verifyToken(env.TOKEN_SECRET, params.get("refresh_token"), "refresh");
    if (!refresh) {
      console.warn("Token (refresh_token): refresh token invalid (TOKEN_SECRET changed?)");
      return json({ error: "invalid_grant" }, 400);
    }
    return json({ token_type: "Bearer", access_token: await accessToken(env), expires_in: ACCESS_TTL });
  }
  console.warn(`Token: unknown grant_type ${grant}`);
  return json({ error: "unsupported_grant_type" }, 400);
}

function accessToken(env) {
  return signToken(env.TOKEN_SECRET, { t: "access", exp: now() + ACCESS_TTL });
}

/** Checks the bearer token of a fulfillment request. */
export async function isAuthorized(request, env) {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  return !!m && !!(await verifyToken(env.TOKEN_SECRET, m[1], "access"));
}

// ---------- Helpers ----------

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json;charset=UTF-8", "cache-control": "no-store" },
  });
}
