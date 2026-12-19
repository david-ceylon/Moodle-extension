# Security — Moodle+

This file lists what must be protected in this project. The daily security routine uses it to
decide which vulnerabilities matter: only those that touch a point below are reported.

**Merge policy:** merging to the default branch publishes the Android APK, the Chrome extension
and the GitHub Pages web app. No security PR (Dependabot or other) is merged without the owner's
explicit approval, and auto-merge stays off.

## Reporting a vulnerability

Use **Security → Report a vulnerability** on GitHub (private advisory). Do not open a public issue:
this repository is public.

## 1. Secrets

| Secret | Where it lives | What it gives |
|---|---|---|
| `MOODLE_TOKEN` | Fly.io secrets (app `moodle-plus-david`); optionally GitHub secret for the first deploy | Moodle web-service token of the owner: everything the Moodle mobile app can do on the owner's account (read courses, grades, messages; some write actions) |
| `CONNECTOR_PASSWORD` | Fly.io secrets; optionally GitHub secret | Sign-in to the MCP connector (OAuth) |
| `AUTH_SECRET` (optional) | Fly.io secrets | OAuth token signing key; otherwise derived from `CONNECTOR_PASSWORD` + `MOODLE_TOKEN` |
| `FLY_API_TOKEN` | GitHub secret | Deploys to the owner's Fly.io organization |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` | GitHub secrets | Signing key of the published APK: whoever has it can ship an "update" Android accepts |
| User Moodle tokens | On each device: Electron `safeStorage` (desktop), `chrome.storage` (extension), app storage (Android), browser storage (web app) | Full access to that user's Moodle account |

Notes:
- No signing key is kept in the repository. The old `android/app/moodleplus-public.keystore`
  (public password `moodleplus`) was removed and retired in December 2026: it stays in git
  history, so treat any APK signed with it as untrusted. The release key and its password exist
  only in the GitHub secrets above and in the owner's offline backup.
- `android.yml` fails if any `ANDROID_KEYSTORE_*` secret is missing, and `build.gradle` leaves the
  release build unsigned without `MOODLEPLUS_KEYSTORE`: there is no fallback key. Check that this
  still holds before approving any change to `android/app/build.gradle` or
  `.github/workflows/android.yml`. `android/.gitignore` ignores `*.jks` and `*.keystore`.
- Rotating the release key forces every user to uninstall and reinstall the app once.
- `.gitignore` does not list `.env`: never create one at the repository root.

## 2. Authentication

- **Moodle sign-in (apps):** the institution's SSO + 2FA runs in a real browser/WebView; the app
  captures the final `moodlemobile://token=…` redirect (Chrome `webRequest`, Capacitor
  InAppBrowser, Electron). The password never passes through a Moodle+ server.
- **MCP server (`server/`):** OAuth 2.1 (`@modelcontextprotocol/sdk` auth router). `/authorize`
  shows a password page checked against `CONNECTOR_PASSWORD` (constant-time compare, rate-limited
  per IP: 429 after repeated failures). Access tokens are HMAC-signed, stateless and time-limited.
  `/mcp` requires `Authorization: Bearer`.
- To revoke every connector token: change `CONNECTOR_PASSWORD` (or `AUTH_SECRET`) in Fly.io.

## 3. Sensitive data

- Moodle tokens (see above) — the most sensitive item.
- Course content, files, grades, announcements, messages of the signed-in student.
- The MCP server is read-only by design (`server/src/tools.js`) and keeps no database; data stays
  in memory for the duration of a request.

## 4. Exposed to the internet

| Surface | Address | Protection |
|---|---|---|
| MCP server (Express on Fly.io) | `https://moodle-plus-david.fly.dev`: `/`, `/healthz`, `/.well-known/*`, `/authorize`, `/token`, `/register`, `/oauth/login`, `/mcp` | OAuth + password; `/` and `/healthz` are public |
| Web app (GitHub Pages) | Built from the default branch by `web.yml` | Static; runs in users' browsers with their Moodle token |
| Releases | `releases/download/android/Moodle-Plus.apk`, `releases/download/extension/Moodle-Plus-Chrome.zip`, desktop builds on `v*` tags | Anyone can download; the code shipped is what users run with their Moodle token |
| Chrome extension permissions | `webRequest`, `cookies`, `scripting`, `downloads`, host `moodle.jct.ac.il`, optional `https://*/*` | Review any new permission before release |

Deployment: the MCP server is deployed **only by hand** (`deploy-server.yml`, workflow_dispatch).
APK, extension and web app are published **automatically on every push to the default branch**.

## 5. Critical dependencies (for triage)

A vulnerability in one of these is reported by the daily routine. Others (dev tooling, build-only
packages with no runtime effect) are not reported.

| Package / component | Critical point | Why |
|---|---|---|
| `express` (server) | Exposed, Authentication | HTTP stack of the internet-facing MCP server |
| `@modelcontextprotocol/sdk` (server) | Exposed, Authentication | OAuth router, bearer auth, MCP transport |
| `zod` (server) | Exposed | Validates every incoming tool call |
| `electron` | Secrets, Sensitive data | Desktop app holding the Moodle token (`safeStorage`) |
| `@capacitor/*`, `cordova-plugin-inappbrowser` | Authentication, Secrets | Android sign-in flow and token capture |
| `htm`, `qrcode` | Sensitive data | Run in the UI that displays Moodle data |
| `node:22-slim` (server/Dockerfile) | Exposed | Base image of the MCP server |
| GitHub Actions (`softprops/action-gh-release`, `actions/*`) | Secrets | Run with the signing key and `contents: write` |
| Android Gradle dependencies | Secrets | Build of the signed APK |

## 6. Daily security routine

A scheduled Claude task reads the Dependabot alerts of this repository and the advisories
published for its dependencies (`npm audit`), keeps only those matching section 5, and prepares a
fix PR. It never merges and never deploys.
