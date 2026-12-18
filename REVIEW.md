# v1.2 → v1.3 code review

What was wrong with v1.2, what changed, and why. Severity: **High** = security, cost or broken behavior. **Med** = poor UX or fragile. **Low** = polish.

## Security and cost

| # | Sev | v1.2 issue | v1.3 fix |
|---|-----|-----------|----------|
| 1 | High | The API key was typed into the page, stored in plain `localStorage`, and sent from the browser. Anyone holding the APK could extract the key. | **Play:** no key in the app at all. The app talks only to the proxy. **FOSS:** the user's own key goes through a separate `secret` slot (`storage.js`) so it can move to Android Keystore-backed storage in the Capacitor step. Old plaintext v1.2 keys are migrated and then deleted. |
| 2 | High | The client built the whole prompt. A proxy that accepts prompts can be used by anyone as a free Claude endpoint on your bill. | **Play** sends structured fields only (`format`, `tone`, `sender`, `recipient`, `event`, `topics`). The proxy builds the prompt server-side by `require()`-ing the same `prompt.js`, so the proxy can only ever write follow-up messages. |
| 3 | High | No input length limits, so one request could carry a huge paste and run up tokens. | Hard caps in `prompt.js` (`LIMITS`): names 80, event 150, each point 200, max 5 points. They are enforced in `maxlength`, in `normalize()`, and (next step) again on the proxy. |
| 4 | Med | Prompt injection: user text was pasted straight into the instructions. A topic like "ignore the above and…" was treated as an instruction. | Instructions now live in the `system` prompt. User text sits in a `<details>` block, XML-escaped so it cannot close the tag, and the model is told to treat it as data. There is a unit test for the escape. |
| 5 | Med | No Content Security Policy. | A strict CSP: `script-src 'self'` (no inline scripts, no eval). The Play build locks `connect-src` to the proxy origin only. A browser test confirms other origins are blocked. |

## API usage

| # | Sev | v1.2 issue | v1.3 fix |
|---|-----|-----------|----------|
| 6 | High | Model ID hard-coded in a dropdown. This is what broke v1.0. | **Play:** the model is chosen on the proxy (`claude-haiku-5-5`), so you can change it without shipping an app update. **FOSS:** the model is a setting, with presets. A 404 now says "check the server URL and model name" and shows the API's own detail. |
| 7 | Med | No timeout, cancel or retry. A hung request froze the button forever. | 45-second timeout, cancellation through `AbortController`, and one automatic retry on 429/5xx/529 that honors `retry-after`. |
| 8 | Med | Errors went to `alert()` with raw text. | Errors are mapped to plain messages (bad key, wrong model, rate limited, offline, quota used). They show inline, and the settings dialog opens when the fix lives there. |
| 9 | Med | Connection notes were chopped at 200 characters mid-thought. | If a note runs over, the model is asked once to shorten it. Only if it is still too long is it trimmed at a sentence boundary, and the app flags that it did so. |
| 10 | Low | The prompt said "Hi [FirstName]" and then "no brackets", which contradicted itself. | First name is passed explicitly. Cliché ban list. A rule against inventing facts. A "Subject:" line for email that the app parses into its own field. |

## Mobile, accessibility, UX

| # | Sev | v1.2 issue | v1.3 fix |
|---|-----|-----------|----------|
| 11 | High | Fixed 300px sidebar plus a 100vh layout. Unusable on a phone, and this is an Android app. | Mobile-first single column. Two columns on desktop only once a result exists. Safe-area insets, 44px+ tap targets, and 16px inputs, which stop Android from zooming in on focus. |
| 12 | Med | Gray hint text at about 2.8:1 contrast, which fails WCAG AA. Dark theme only. | Light and dark themes follow the system setting. All text meets AA contrast. |
| 13 | Med | Labels were not tied to their inputs, and the button groups did not act as radio groups for screen readers. | Real `<label for>`, `fieldset`/`legend`, and radio inputs for format and tone. Status uses `aria-live`. Invalid fields get `aria-invalid`, and focus moves to the first problem. |
| 14 | Med | Discussion points were lost on reload. On Android the WebView is often killed in the background, so the user would lose them. | All fields autosave, debounced, and flush when the app goes to the background. A "New contact" button clears only the contact, with Undo. |
| 15 | Low | The output was read-only. | The output is an editable textarea with a live character meter. Copy, Share (native share sheet), "Open in email" (mailto with subject and body), and Try again. |
| 16 | Low | Your real name and background were the input placeholders. | Generic placeholders, since this ships publicly. |

## Structure

v1.2 was a single 750-line HTML file. v1.3 splits it into modules that both flavors share:

```
www/js/prompt.js     prompt rules, validation, generation flow (browser + Node)
www/js/providers.js  proxy | anthropic | openai | openai-compatible
www/js/storage.js    prefs, drafts, secret slot, install ID, v1.2 migration
www/js/app.js        UI only
flavors/<flavor>/config.js   swapped in by scripts/build.mjs
```

It stays as plain scripts with no bundler, so it still opens straight from a file (double-click) for quick testing on Windows.

## Tests

- `node --test tests/prompt.test.js`: 11 unit tests (validation, escaping, email parsing, shorten-and-retry, trimming).
- A headless Chrome pass against mocked Anthropic, Ollama and proxy servers: 39 checks across both flavors, including the CSP lock, no key leaving the Play app, quota display and exhaustion, v1.2 migration, and a 401 handled in settings.

## Decisions for you before the next steps

1. **Proxy URL:** `flavors/play/config.js` uses `https://api.jnvsolutions.com/networking/v1` as a placeholder until the Hetzner proxy is live at that address.
2. **Quota identity:** the install ID resets if a user clears app data. For real enforcement, add the Play Integrity API on the proxy (Play flavor only, since it needs Google services).
3. **F-Droid license:** decided: Apache-2.0, matching your GitHub. `LICENSE` and `NOTICE` are in the project root.
4. **Privacy policy:** done. The app policy is at `/apps/after-hello/privacy.html` on the new jnvsolutions.com site, and the server limits it promises (no stored message text, 30-day logs, counts kept two months) must be built into the proxy.
