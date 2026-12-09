// Google HomeGraph "Report State": fbhome actively reports changes to Google so the Google Home app
// shows new values right away (not only the next time the tile is opened).
// https://developers.home.google.com/cloud-to-cloud/integration/report-state
//
// Google sign-in with a service account (secret GOOGLE_SERVICE_ACCOUNT = JSON key file):
// fbhome signs a JWT with the private key and exchanges it for an access token (valid for 1 hour).

const SCOPE = "https://www.googleapis.com/auth/homegraph";
const API = "https://homegraph.googleapis.com";

let cachedToken = null; // { email, token, expires }

export class HomeGraph {
  /**
   * serviceAccount: contents of the JSON key file (string or object)
   * apiUrl: for tests only (default homegraph.googleapis.com)
   */
  constructor(serviceAccount, { apiUrl = API } = {}) {
    this.account = typeof serviceAccount === "string" ? JSON.parse(serviceAccount) : serviceAccount;
    if (!this.account?.client_email || !this.account?.private_key) {
      throw new Error("GOOGLE_SERVICE_ACCOUNT is not a valid key file (client_email/private_key missing)");
    }
    this.apiUrl = apiUrl.replace(/\/+$/, "");
  }

  /** Reports states: states = { deviceId: { online, thermostatMode, … } } */
  async reportState(agentUserId, states) {
    const res = await fetch(`${this.apiUrl}/v1/devices:reportStateAndNotification`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), agentUserId, payload: { devices: { states } } }),
    });
    if (!res.ok) {
      if (res.status === 401) cachedToken = null;
      throw new Error(`HomeGraph responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
  }

  /** Asks Google to fetch the device list again (SYNC), e.g. after new features. */
  async requestSync(agentUserId) {
    const res = await fetch(`${this.apiUrl}/v1/devices:requestSync`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" },
      body: JSON.stringify({ agentUserId, async: true }),
    });
    if (!res.ok) throw new Error(`HomeGraph requestSync ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }

  async token() {
    const { client_email: email } = this.account;
    if (cachedToken?.email === email && cachedToken.expires - Date.now() > 60_000) return cachedToken.token;

    const now = Math.floor(Date.now() / 1000);
    const tokenUrl = this.account.token_uri || "https://oauth2.googleapis.com/token";
    const jwt = await signJwt(
      { alg: "RS256", typ: "JWT", kid: this.account.private_key_id },
      { iss: email, scope: SCOPE, aud: tokenUrl, iat: now, exp: now + 3600 },
      this.account.private_key,
    );
    const res = await fetch(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(`Google sign-in of the service account failed (${res.status}): ${data.error_description ?? data.error ?? ""}`);
    }
    cachedToken = { email, token: data.access_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 };
    return cachedToken.token;
  }
}

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

async function signJwt(header, claims, pem) {
  const der = Uint8Array.from(
    atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")),
    (c) => c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const input = `${b64urlJson(header)}.${b64urlJson(claims)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
  return `${input}.${b64url(sig)}`;
}
