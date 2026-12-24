# After Hello

Writes networking follow-ups (LinkedIn message, LinkedIn connection note, or email) from a few notes about who you met and what you discussed.

Made by [JnV Solutions](https://jnvsolutions.com/apps/after-hello/).

## Install

- **Open-source edition (this repo):** download the APK from [Releases](https://github.com/JnV-Solutions/jnv_after-hello/releases/latest), or [add it to Obtainium](http://apps.obtainium.imranr.dev/redirect.html?r=obtainium://add/https://github.com/JnV-Solutions/jnv_after-hello) to get updates automatically (needs the [Obtainium](https://obtainium.imranr.dev/) app).
- **Google Play edition:** coming soon.

## Two editions, one codebase

| | **Google Play** | **Open source** |
|---|---|---|
| AI | Claude Haiku 5.5 via the JnV proxy | Your choice: Anthropic, OpenAI, or any OpenAI-compatible server (Ollama, vLLM, LM Studio, LiteLLM, OpenRouter, ...) |
| API key | Lives only on the proxy | Your own, stored on your device |
| Limit | 25 free messages a month, plus 25 per rewarded ad | None |
| Ads | Banner, plus optional rewarded ads (AdMob) | None, and no ad code in the build |
| Setup | None | Gear icon, or import a settings file |

## Run it

- **Quick look:** open `www/index.html` in a browser. It runs as the FOSS flavor.
- **Build a flavor:** `node scripts/build.mjs play` or `node scripts/build.mjs foss` writes the output to `dist/<flavor>/`. Use that folder as Capacitor's `webDir`.
- **Tests:** `node --test tests/prompt.test.js` and `node --disable-warning=ExperimentalWarning --test tests/proxy.test.js`
- **Proxy:** `proxy/` is the Play version's server. Deployment: `proxy/DEPLOY-HETZNER.md`.

## FOSS settings file

Import a file like this from Settings > Settings file. Exported files leave out `apiKey`.

```json
{
  "nfwSettings": 1,
  "provider": "openai-compatible",
  "baseUrl": "http://192.168.1.20:11434/v1",
  "model": "llama3.2",
  "apiKey": ""
}
```

`provider` is one of `anthropic`, `openai`, or `openai-compatible`.

## Proxy contract (Play)

The app never sends a prompt. The proxy (`proxy/server.js`) validates the input, builds the prompt with the same `www/js/prompt.js`, and calls Anthropic with `claude-haiku-5-5`. It has no npm dependencies (Node 22.13+, built-in SQLite).

App requests carry `x-install-id: <uuid>` and `x-app-version`.

**`GET /networking/v1/quota`**
```json
200 { "quota": { "used": 3, "limit": 50, "remaining": 47, "free": 25, "rewardSize": 25,
                 "rewards": 1, "maxRewards": 20, "canEarnReward": true, "resetsAt": "2027-01-01T00:00:00.000Z" } }
```

**`POST /networking/v1/generate`**
```json
{ "format": "linkedin|connect|email", "tone": "eager|interested|friendly",
  "sender": { "name": "", "points": [] }, "recipient": { "firstName": "", "lastName": "" },
  "event": "", "topics": [] }
```
```json
200 { "text": "...", "subject": "", "body": "...", "truncated": false, "quota": { ... } }
400 { "error": "invalid_input", "message": "..." }
429 { "error": "quota_exceeded", "quota": { ... } }   or   { "error": "rate_limited" }
503 { "error": "busy" }   (daily spend guard)
```
A message counts only after Anthropic succeeds.

**`GET /networking/v1/admob/ssv`** is called by Google, not the app. When a user finishes a rewarded ad, AdMob sends a signed callback with the install ID as `user_id`. The proxy checks Google's signature and the ad unit, then adds 25 messages, once per transaction.

## Layout

```
www/                 the app (index.html, css/, js/)
proxy/               the Play version's server, plus systemd, Caddy and Hetzner guide
flavors/play|foss/   per-flavor config.js
scripts/build.mjs    flavor build + CSP lock for Play
tests/               unit tests for the prompt logic and the proxy
REVIEW.md            v1.2 review and what changed
```

## Android (Capacitor 8)

Each flavor has its own app ID and native folder, created on first run:

| Flavor | App ID | Native folder |
|---|---|---|
| Play | `com.jnvsolutions.followup` | `android-play/` |
| F-Droid | `com.jnvsolutions.followup.foss` | `android-foss/` |

```
npm install
npm run android:play     # build www, create/sync android-play, open Android Studio
```

Run it again after any change to `www/`. The Play build uses Google's TEST
AdMob app ID and ad units until the real ones exist (see `scripts/android.mjs`
and `flavors/play/config.js`). The F-Droid build contains no AdMob code.

## Icon

`tools/make-icons.py` draws the icon (the JnV hexagon as a speech bubble with
a reply arrow) and writes everything under `assets/`. `scripts/android.mjs`
copies `assets/android/res` into the native project on every run. The Play
Store listing icon is `assets/store/play-icon-512.png`.

## F-Droid

Not listed yet: F-Droid asks for six months of public history, so the plan is to resubmit in mid-2027. The build is ready (a recipe draft that passed F-Droid's CI is in `fdroid/`).

The F-Droid build contains no Google or ad code:

- The AdMob plugin is an `optionalDependency`; F-Droid installs with
  `npm ci --omit=optional`, so it is never downloaded.
- `android-foss/` (committed) never includes the plugin (`includePlugins: []`).
- `android-play/` is generated locally and is not in the repository.

Store text and images live in `fastlane/metadata/android/en-US/`. A draft of
the fdroiddata build recipe is in `fdroid/`.

Prepare the F-Droid project the way F-Droid does:

```
npm ci --omit=optional
npm run fdroid:prepare
```
