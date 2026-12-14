# fbhome – FRITZ!DECT thermostats with Google Home

**Control FRITZ!DECT radiator thermostats through Google Home using a self-hosted Cloudflare Worker.** An independent, unofficial project for users of FRITZ!DECT thermostats, including former users of the discontinued FB Smart Home integration. No additional bridge hardware is required, but a FRITZ!Box with compatible thermostats and HTTPS remote access is.

**Deutsch:** Mit fbhome kannst du **FRITZ!DECT-Heizkörperthermostate über Google Home steuern** – per Sprache oder Google-Home-App. Das unabhängig entwickelte Projekt kann auch von ehemaligen Nutzern des eingestellten **FB Smart Home**-Dienstes verwendet werden. Es ist **kein offizieller Nachfolger** und nicht mit dessen Entwickler verbunden. Die ausführliche Einrichtungsanleitung steht unten auf Englisch; die FRITZ!Box-Menüpunkte sind auch auf Deutsch angegeben.

Control the FRITZ!DECT radiator thermostats on your FRITZ!Box with Google Home and your voice:

> "Hey Google, set the bedroom heating to 21.5 degrees."
> "Hey Google, make the bathroom 2 degrees warmer."
> "Hey Google, turn off the heating in the kitchen."
> "Hey Google, what's the temperature in the bedroom?"

It works in any language Google Assistant supports.

Cost: none. It runs as a **Cloudflare Worker** (free plan, no credit card) and talks to your FRITZ!Box via **MyFRITZ! remote access**.

```
Google Home ──► Cloudflare Worker (fbhome) ──► https://xxxx.myfritz.net ──► FRITZ!Box ──► thermostats
```

This is not a hosted service: everyone deploys their own copy to their own Cloudflare account.

> **Status:** Written with the help of an AI coding assistant and reviewed and tested by the author. So far it has only been tested with a single **FRITZ!Box 7530**. Other models with FRITZ!DECT thermostats should work the same way (same AHA HTTP interface), but that is not verified. Compatibility with other models has not yet been verified.

---

## What you need

- A FRITZ!Box with FRITZ!DECT radiator thermostats (e.g. FRITZ!DECT 301/302) and the Google Home app
- A free Cloudflare account
- [Node.js](https://nodejs.org/) 22.12 or newer and git on your computer, for the one-time setup

```bash
git clone https://github.com/maps82/fbhome.git
```

```bash
cd fbhome
```

## 1. Prepare the FRITZ!Box

Menu names are from the English FRITZ!OS interface, with the German name in parentheses.

1. **Create a dedicated user**: *System → FRITZ!Box Users → Add User (System → FRITZ!Box-Benutzer → Benutzer hinzufügen)*
   - Name e.g. `smarthome`, with a long, random password.
   - Permissions: only **"Smart Home"** and **"Access from the internet allowed" ("Zugang auch aus dem Internet erlaubt")**, nothing else.
2. **Set up MyFRITZ!**: *Internet → MyFRITZ! Account (Internet → MyFRITZ!-Konto)*. Afterwards your MyFRITZ! address (`xxxxxxxx.myfritz.net`) is shown there.
3. **Enable internet access via HTTPS**: *Internet → Permit Access → FRITZ!Box Services (Internet → Freigaben → FRITZ!Box-Dienste)*
   - Check "Internet access to the FRITZ!Box via HTTPS enabled" ("Internetzugriff auf die FRITZ!Box über HTTPS aktiviert")
   - Select "for FRITZ!Box users" ("für FRITZ!Box-Benutzer")
   - Note the **TCP port** shown (e.g. `44312`)
4. Test: open `https://xxxxxxxx.myfritz.net:44312` from outside your network (e.g. a phone with Wi-Fi off). The FRITZ!Box login page must appear.

Your `FRITZ_URL` is then `https://xxxxxxxx.myfritz.net:44312`.

> **DS-Lite connection** (no public IPv4 address of your own, common with cable internet): the box is then only reachable via IPv6. The check page in step 3 shows whether the Worker can reach it that way. If not, ask your provider for a public IPv4 address or "dual stack" (usually free).

## 2. Create secrets

Choose these four values. Generate the random ones e.g. with:

```bash
openssl rand -hex 24
```

| Name                   | Purpose                                                                |
|------------------------|------------------------------------------------------------------------|
| `GOOGLE_CLIENT_ID`     | any value, e.g. `fbhome-google`                                        |
| `GOOGLE_CLIENT_SECRET` | random – you will also enter it at Google                              |
| `TOKEN_SECRET`         | random – signs the access tokens for Google                            |
| `LINK_PASSWORD`        | for linking in the Google Home app and for the check page – random as above, or a passphrase of 5–6 words from your password manager |

Keep them somewhere safe, e.g. in your password manager.

## 3. Deploy the Worker to Cloudflare

1. Create a free account at <https://dash.cloudflare.com/sign-up>.
2. In the `fbhome` folder:

   ```bash
   npm install
   ```

   ```bash
   npx wrangler login
   ```

   ```bash
   npx wrangler deploy
   ```

   At the end it prints your address, e.g. `https://fbhome.<your-subdomain>.workers.dev`.
3. Store the credentials (each command prompts for the value):

   ```bash
   npx wrangler secret put FRITZ_URL
   ```

   ```bash
   npx wrangler secret put FRITZ_USER
   ```

   ```bash
   npx wrangler secret put FRITZ_PASSWORD
   ```

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   ```

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

   ```bash
   npx wrangler secret put TOKEN_SECRET
   ```

   ```bash
   npx wrangler secret put LINK_PASSWORD
   ```

4. **Check**: open `https://fbhome.<your-subdomain>.workers.dev/check` and enter your `LINK_PASSWORD`. You should see all radiator thermostats with their current and target temperatures. Only continue once this works.

## 4. Create the Google Home integration

1. Open the **Google Home Developer Console**: <https://console.home.google.com> (with the Google account you use in the Google Home app).
2. **Create a project**, e.g. "fbhome".
3. **Add a cloud-to-cloud integration** and fill in:

   | Field                        | Value                                                    |
   |------------------------------|----------------------------------------------------------|
   | Integration name             | e.g. `FRITZ Heating`                                     |
   | Device type                  | Thermostat                                               |
   | OAuth Client ID              | your `GOOGLE_CLIENT_ID`                                  |
   | Client Secret                | your `GOOGLE_CLIENT_SECRET`                              |
   | Authorization URL            | `https://fbhome.<your-subdomain>.workers.dev/auth`       |
   | Token URL                    | `https://fbhome.<your-subdomain>.workers.dev/token`      |
   | Cloud fulfillment URL        | `https://fbhome.<your-subdomain>.workers.dev/smarthome`  |

   Save and choose **"Test"**. The integration stays in test mode permanently and is only visible to your Google account. No review by Google is needed.

   Optional app icon: under **App branding**, upload `branding/icon.png` (144×144, transparent PNG). Google expects the file to be named after your project ID, so copy or rename it to `<your-project-id>.png` before uploading.
4. Optional but recommended: store the **project ID** (shown in the console) as a secret, so the Worker only accepts redirects to exactly your project:

   ```bash
   npx wrangler secret put GOOGLE_PROJECT_ID
   ```

## 5. Link in the Google Home app

1. Google Home app → **+** → **Set up device** → **Works with Google**.
2. Search for your integration. It is called `[test] FRITZ Heating`.
3. The fbhome page opens → enter `LINK_PASSWORD` → **Link**.
4. The thermostats appear with their FRITZ!Box names. **Assign each thermostat to the right room** (e.g. "Bedroom"). Then Google understands "heating in the bedroom".

New or renamed thermostats? "Hey Google, sync my devices."

---

## What works

| Voice command / app                    | What happens on the FRITZ!Box                                  |
|----------------------------------------|----------------------------------------------------------------|
| Set temperature (8–28 °C, 0.5 steps)   | Sets the target temperature (until the next switching time in the heating schedule) |
| "x degrees warmer/cooler"              | Target temperature ± x                                         |
| "Turn off the heating"                 | Thermostat set to OFF                                          |
| "Turn on the heating"                  | Comfort temperature (a thermostat that is already heating keeps its value) |
| "What's the temperature …?"            | Measured room temperature                                      |

Notes:
- The FRITZ!Box schedule keeps running: a value set by voice applies until the next change in the heating schedule, just like a change in the FRITZ!App.
- If the summer period or holiday mode is active for a thermostat, the FRITZ!Box ignores changes. The check page shows this.
- Without Report State (see below), Google queries the state fresh each time. Changes made in the FRITZ!App show up in the Google Home app the next time you open it.

## Battery

Google shows the battery level of each thermostat, and for groups that of the weakest one. If the box reports "battery low", Google shows at most "low".

If you linked an older version of fbhome without battery support, say "Hey Google, sync my devices" once.

## Instant updates (Report State, optional)

Without this setup, Google only learns about changes when it asks, e.g. when you open a tile. With Report State, fbhome actively reports changes to Google: after each command, and every 5 minutes if something changed on the box (weekly schedule, turning the thermostat by hand, FRITZ!App). Note: the Google Home app does not always redraw an open tile right away, e.g. after switching between "Heat" and "Off"; that is up to the app.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and select the project `<your-project-id>` at the top.
2. **APIs & Services → Library**: search for "HomeGraph API" and click **Enable**.
3. **IAM & Admin → Service Accounts → Create service account**: name e.g. `fbhome`. No roles are needed, just click **Done**.
4. Open the new service account → **Keys → Add key → Create new key → JSON**. The file is downloaded.
5. Store the key as a secret, then delete the file:
   ```bash
   npx wrangler secret put GOOGLE_SERVICE_ACCOUNT < ~/Downloads/<your-project-id>-xxxxxxxx.json
   ```
6. Say "Hey Google, sync my devices" once.

The log (`npx wrangler tail`) then shows lines like `Report State: <AIN> heat 19.5 °C`. Without the secret, fbhome works as before.

## Groups and temperature sensors

**Several thermostats in one room:** combine them into a group on the FRITZ!Box (in the *Smart Home* menu; depending on the FRITZ!OS version under *Groups and Templates* or *Devices and Groups*). fbhome reports the group to Google as **one** thermostat with the group's name, e.g. "Living Room". One voice command sets all thermostats in the group at once. fbhome hides the group's individual thermostats from Google so Google doesn't ask which one you mean. If you still want to see them individually, set `SHOW_GROUP_MEMBERS = "1"` under `[vars]` in `wrangler.toml`.

**Room temperature from a FRITZ!Smart Control 440 (or another sensor):** by default fbhome reports the average of a group's thermostats as its room temperature. If a separate sensor measures the temperature, map it with the `TEMP_SENSORS` secret:

```bash
npx wrangler secret put TEMP_SENSORS
```

Example value:

```
Living Room=Smart Control Living Room
```

The thermostat or group goes on the left, the sensor on the right, each by name or AIN. Separate multiple mappings with `;`. The check page `/check` lists the exact names and AINs of all sensors under "Temperature sensors".

After changing groups: "Hey Google, sync my devices."

## Troubleshooting

| Problem | Solution |
|---|---|
| Check page: "FRITZ!Box not reachable" | Check `FRITZ_URL` including the port. Is HTTPS access enabled? DS-Lite? (see step 1) |
| Check page: "FRITZ!Box login failed" | Check user/password; the user needs "access from the internet" |
| "FRITZ!Box rejects the session despite a new login" | The user lacks the "Smart Home" permission |
| "Worker exceeded CPU time limit" in the Cloudflare logs | Set `FRITZ_LEGACY_LOGIN = "1"` under `[vars]` in `wrangler.toml` and redeploy (simpler login, uses less CPU) |
| Google says "device unavailable" | Open `/check`; live logs with `npx wrangler tail` |
| Occasional "FRITZ!Box rejected session (403)" in the log | fbhome handles single rejections with a new login. If they pile up: is another program accessing the box with the same user? |
| "Offline" or "Error" when adjusting quickly in the app | Should no longer happen (see "Slow FRITZ!Box"). If it does: check the log with `npx wrangler tail` |
| Revoke the link | Change `TOKEN_SECRET` (`npx wrangler secret put TOKEN_SECRET`) – all tokens become invalid |

## Slow FRITZ!Box

Over MyFRITZ!, a FRITZ!Box 7530 took up to 7 seconds per login and up to 4 seconds for the device list in our measurements, and it processes everything one at a time. Google gives up after a few seconds. Therefore:

- **A single gateway:** all access goes through a Durable Object (`src/box.js`, included in the free plan). There is only one session and one device list, even if Cloudflare starts several Worker instances. Both are persisted and survive a restart.
- **Commands without the device list:** Google sends the thermostat's AIN along. "Set to 21.5 degrees" is a single request to the box.
- **Cache:** the device list is reused for 10 s. If it is older, Google immediately gets the last known state and the list is refreshed in the background.
- **Time budget:** fbhome answers Google within 4.5 s at the latest. If the box is still busy, fbhome reports "pending" and keeps sending in the background.
- **Rapid taps are merged:** if a thermostat is still waiting for its command, only the value is replaced. The box receives the last selected value.

## Security

- The Worker stores credentials for a FRITZ!Box user with **only** Smart Home permissions. If compromised, these credentials may allow access to or control of Smart Home devices. Keep them secure.
- The HTTPS remote access makes the FRITZ!Box login page reachable from the internet. All FRITZ!Box users with internet access therefore need strong passwords. After failed logins the box makes you wait longer and longer before the next attempt.
- Only someone who knows `LINK_PASSWORD` can link or open the check page. fbhome does not limit login attempts, so use a long random value. Only someone who knows `GOOGLE_CLIENT_SECRET` can obtain tokens.

## Updating

```bash
git pull
```

```bash
npx wrangler deploy
```

If Google is missing a new feature afterwards (e.g. the battery level), say "Hey Google, sync my devices".

## Development

```bash
npm test
```

Starts a simulated FRITZ!Box and the Worker locally (`wrangler dev`) and runs through linking, SYNC, QUERY and EXECUTE. `FRITZ_LEGACY_LOGIN=1 npm test` tests the MD5 login.

```bash
npm run test:load
```

Load test (about 1 minute): a box with the measured timings of a real 7530, and a burst like rapid tapping in the app (8 commands and 3 queries in 5 s). It compares the old flow with the new one. The new one must not push any request over Google's time limit, and the last selected value must arrive.

Structure:
- `src/fritz.js` – login and AHA HTTP interface of the FRITZ!Box
- `src/google.js` – Google Smart Home (SYNC/QUERY/EXECUTE)
- `src/oauth.js` – minimal OAuth server for account linking
- `src/box.js` – Durable Object: the only place with access to the box
- `src/homegraph.js` – Report State: service account authentication, reporting states to Google
- `src/ui.js` – pages (check page, password form)
- `src/index.js` – routing and the `/check` page

## Background and compatibility

fbhome was created after the independent **FB Smart Home** service was discontinued. It aims to make a similar Google Home thermostat use case possible through a separately deployed Cloudflare Worker; it is **not an official successor, fork, or full feature-for-feature replacement**. In particular, this project focuses on FRITZ!DECT heating controls via Google Home, not Alexa or every device type previously supported by FB Smart Home.

Currently confirmed by the author: **FRITZ!Box 7530**. Compatibility with other FRITZ!Box models and FRITZ!DECT thermostats is not yet verified. This README documents only the author's tested setup.

## Disclaimer

This is an unofficial hobby project. It is not affiliated with or endorsed by FRITZ! GmbH (formerly AVM), Google or Cloudflare. FRITZ!, FRITZ!Box and MyFRITZ! are trademarks of FRITZ! GmbH; Google Home is a trademark of Google LLC.

Much of the code was written with an AI coding assistant. It is provided as-is, without warranty or support. You are responsible for your heating and for exposing your FRITZ!Box to the internet.

## License

MIT, see [LICENSE](LICENSE).
