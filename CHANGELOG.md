# Changelog

All notable changes to Pabbly Status Monitor will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.9.9] - 2026-12-23

### Fixed

- Saving settings no longer erases a stored Home Assistant token or SMTP password. The form posts every field back on every save, so a page opened before a credential existed carried an empty value in that field and wiped it on the next save of any unrelated setting - adding or removing an alarm device does exactly that. A stored credential is now replaced only when a real new value is entered.
- The "enter the credential again when the host changes" check now covers the same cases, so a blank credential field cannot be used to aim a stored credential at a different server.

**Migration:** none. `pm2 restart` is enough. Re-enter the Home Assistant token once: the stored one was lost before this fix.

---

## [1.9.8] - 2026-12-22

### Fixed

- A Google sign-in that fails verification answers 401 instead of 500, shows its message on the login page, and counts towards the refused-access alert. The submitted token is no longer written to the log.
- `install.sh`: uploaded files are served with a restrictive Content-Security-Policy.

**Migration:** none. Rebuild the frontend, then `pm2 restart`.

---

## [1.9.7] - 2026-12-22

### Security

- Incident responses return named fields only. Responder links are redacted in delivery logs, and stop working a day after the incident starts unless its alarm is still active.
- The server refuses to start when `JWT_SECRET` is missing or is an example value from this repository.
- Google sign-in requires a verified email and stays linked to the Google account first used. To re-link someone, remove and re-add them.
- Changing the Home Assistant or SMTP host requires entering its credential again. Credentials are not forwarded when a request is redirected to another host.
- Logos must be PNG or JPG. Existing SVG logos keep working.
- Page sizes and offsets are limited.
- Dependencies updated, including nodemailer 11.

### Added

- A Google Chat alert when there is a burst of refused sign-in or admin requests (20 in 15 minutes, at most one alert an hour).
- Alert channels that are switched on but could not deliver are reported at startup and when settings are saved.

### Changed

- `install.sh` sets up Google sign-in and an encryption key, no longer prints credentials, and creates secret files readable by root only.

**Migration:** none. Run `npm ci` in `backend`; run `npm ci && npm run build` in `frontend`; then `pm2 restart`.

---

## [1.9.6] - 2026-12-22

### Fixed

#### Removing an admin now takes effect immediately

`authenticateToken` verified the signature and expiry, then called `next()`. It never read the database, so the token was the only authority. The payload carries just `{id, email}` and lives for seven days by default, which meant **setting `is_active = false` or deleting the row did nothing** — the holder kept full access to every `/api/admin/*` route until the token expired on its own. `is_active` was consulted only at login.

`/api/auth/verify` had the same gap from the other direction: it read the row but omitted `is_active`, so a deactivated account still verified and the SPA had no signal to end the session.

Both now re-read the account. `loadActiveUser()` fetches the row on each authenticated request and returns null when it is missing or deactivated; the middleware answers 401, which is what the axios interceptor clears the session on. Identity is taken from the database row rather than the token's copy, so a changed email cannot persist in an old token.

`optionalAuth` performs the same check, so a deactivated admin stops seeing private services on the public status page. It skips the query entirely when no token is present, which is the usual case on those routes, so anonymous page loads cost nothing extra.

A database failure during the lookup answers **503**, not 401. An outage is not a bad token, and answering 401 would sign every admin out whenever the database hiccups.

This is a lookup by primary key on each authenticated request. Public traffic is unaffected.

**Not included:** a `token_version` column, which would also invalidate tokens on password or role change. That needs a schema change and is not required for the case this fixes — removing an admin.

**Files Changed:**
- `backend/src/middleware/auth.js` — `loadActiveUser()`; `authenticateToken` and `optionalAuth` are now async and re-read the row
- `backend/src/controllers/authController.js` — `verifyToken` selects and checks `is_active`
- `backend/package.json` → 1.9.6

**Migration:** none. `is_active` already exists (migration 006). No config change, no new dependency. `git pull` → `pm2 restart`.

**Test:** against a scratch database holding one active and one deactivated admin, with a third token naming a row that does not exist: the active token returns 200 on `/api/admin/apis` and `/api/auth/verify`, while the deactivated and deleted tokens both return 401 where they previously returned 200. Anonymous access to `/api/public/status` is unchanged.

---

## [1.9.5] - 2026-12-22

### Fixed

#### Outbound requests are now validated at the point of connection

Every outbound target in this product is an admin-supplied field: `apis.url`, and `webhook_url`, `google_chat_webhook_url` and `ha_base_url` in `system_settings`. `isInternalUrl()` checked `apis.url`, but only in `createAPI` and `updateAPI` — at save time. The request happens minutes to days later, so the check and the connection were never the same event, and the other three fields had no check at all.

Three consequences followed from that gap:

- **Redirects were not re-checked.** No call site set `redirect:`, so the default `follow` applied. A target that passed validation could redirect anywhere, and the hop was never examined.
- **DNS was never resolved.** The check compared hostname *strings*, so any name resolving to an internal address passed.
- **The deny list had holes.** Only the literal `127.0.0.1` was blocked, not the rest of `127.0.0.0/8`; bracketed IPv6 never matched the comparison at all; and the `catch` returned "not internal", so a parse failure allowed the request.

`backend/src/utils/safeFetch.js` replaces this with a check at the point of connection. `assertPublicTarget()` parses the URL, restricts the scheme to http/https, resolves the hostname, and rejects unless **every** returned address is publicly routable — covering loopback, private, carrier-grade NAT, link-local (including cloud metadata at `169.254.169.254`), unique-local, multicast, reserved and documentation ranges, in both address families. IPv4-mapped IPv6 is decoded and judged on the embedded address, in both the dotted (`::ffff:127.0.0.1`) and hex (`::ffff:7f00:1`) forms, since the URL parser rewrites the first into the second. It fails closed: a parse failure, a resolution failure or an unexpected error all reject.

`safeFetch()` wraps `fetch` with `redirect: 'manual'` and runs that same check on every hop, up to five. **Redirects are still followed** — they are re-validated rather than refused — so a monitor whose target legitimately redirects keeps working.

All seven outbound call sites now route through it: `monitorService`, `webhookService` (×2), `googleChatService` (×2), `criticalAlertService`, and the webhook test in `adminController`. The `criticalAlertService` one matters most, as it carries `Authorization: Bearer <ha_token>`.

**Residual limitation, stated plainly:** the address is validated and then connected to a moment later, so a DNS record that changes in that window is still theoretically exploitable. Closing that needs a connector pinned to the validated IP. This removes every bypass that does not require winning that race.

**Files Changed:**
- `backend/src/utils/safeFetch.js` — new; no external dependencies
- `backend/src/services/monitorService.js`, `webhookService.js`, `googleChatService.js`, `criticalAlertService.js`, `backend/src/controllers/adminController.js` — call through `safeFetch`
- `backend/package.json` → 1.9.5

**Migration:** none. No schema change, no config change, no new dependency, so no `npm install` is required. `git pull` → `pm2 restart`.

**Compatibility check before release:** all 21 configured monitors and all four alert destinations resolve to public hostnames, so nothing in the current configuration is affected by the new check.

**Test:** 23 bypass forms are refused — loopback across `127.0.0.0/8`, decimal/octal/short IPv4 encodings, cloud metadata, private and CGNAT ranges, `::1`, unique-local, link-local, both IPv4-mapped spellings, and non-HTTP schemes — while ordinary public hosts still resolve. End to end against a scratch database, a public monitor succeeds while loopback, metadata and IPv4-mapped targets fail with the reason recorded; a public-to-public redirect is still followed to a 200.

---

## [1.9.4] - 2026-12-22

### Fixed

#### Public status endpoints now scope results to public services

Five endpoints under `/api/public` returned rows for any `api_id`, while their siblings on the same router filtered on `is_public`. A service marked private was therefore visible through them to anyone who could reach the status page, and `/public/response-times` with no `apiId` returned every service in a single response. `apis.id` is a serial, so nothing had to be guessed.

The asymmetry was accidental rather than intended: `getOverallStatus`, `getServices`, `getUptimeStats` and `getRecentIncidents` all carry the filter, and these five were simply added without it.

- `GET /public/ping-logs/:apiId` and `/drill-down` — these two also return `response_body` and `response_headers`, i.e. whatever the monitored endpoint replied with
- `GET /public/ping-logs/:apiId/aggregated`
- `GET /public/timeline`
- `GET /public/response-times`

Visibility is now resolved per caller rather than per route. A new `optionalAuth` middleware attaches `req.user` when a valid token is present and never rejects, so the routes stay open to visitors. `canViewApi()` guards the three `:apiId` handlers and `visibleApiFilter()` scopes the two aggregate queries. **A signed-in admin sees exactly what they saw before.** An unknown id and a non-public id both return the same 404, so the response does not indicate which of the two it was.

`getTimeline` previously returned private `api_id`s in its timeline array while filtering them out of its own name lookup, leaving ids with no matching name. Both halves now agree.

`ServiceDetailsModal` calls three of these endpoints with `fetch()` rather than the shared axios instance, so no token was attached and an admin opening a private service would have seen an empty chart. It now sends `Authorization` explicitly.

Also in `getAggregatedPingLogs`: the `period` whitelist used a plain property lookup, so inherited keys such as `constructor` passed the guard and produced a 500. It now uses `hasOwnProperty`.

**Files Changed:**
- `backend/src/middleware/auth.js` — added `optionalAuth`
- `backend/src/routes/public.js` — the five routes now mount `optionalAuth`
- `backend/src/controllers/publicController.js` — `canViewApi()`, `visibleApiFilter()`, three guards, two filtered queries, `hasOwnProperty` on the period whitelist
- `frontend/src/components/public/ServiceDetailsModal.jsx` — send `Authorization` on its three `fetch()` calls
- `backend/package.json` → 1.9.4, `frontend/package.json` → 1.3.2

**Migration:** none. No schema change, no config change, no new environment variable. `git pull` → `npm install --production` → `pm2 restart`, then rebuild the frontend.

**Test:** verified against a throwaway database holding one public and one private service. As an anonymous caller the three `:apiId` routes return 404 for the private id and the two aggregate routes omit it; with a valid token all five return it unchanged; the public id is unaffected in both cases. The same probes against the previous build return the private service's `response_body`, which is what makes the test meaningful.

---

## [1.9.3] - 2026-09-26

### Fixed

#### Critical routing was silently erased by any later edit

Ticking **Critical**, choosing phones and saving worked, but reopening the API showed Critical unticked with no phones selected — and saving again wrote those blanks back, quietly un-marking the API and erasing its routing. No error at any point; the alarm simply stopped existing.

Three read endpoints use explicit column lists that were never updated when `is_critical` and `alert_targets` were added in v1.9.0. The write path persisted them; the read path never returned them, so `AddAPIModal` fell back to `is_critical ?? false` and `alert_targets || ''` and sent those defaults on the next save.

- `getAllAPIs` — what the dashboard loads into the edit modal
- `getAPIById`
- APIs by group — also still missing `failure_threshold`, wrong since v1.8.0 and causing the same silent reset for that field

`SELECT *` callers (`monitorService`, the update-path existence check) were already correct.

**Impact:** any Critical API edited for an unrelated reason — a renamed title, a changed timeout — would have stopped alarming, with nothing to indicate it. Worth re-checking any API marked Critical before this release.

**Files Changed:**
- `backend/src/controllers/adminController.js` — added the missing columns to all three SELECTs.
- `backend/package.json` → 1.9.3

**Migration:** none. No schema or frontend change — `git pull` → `npm install --production` → `pm2 restart`.

**Test:** `readback-test` covers the round trip, including the data-loss case: hydrate a form from `getAllAPIs`, make an unrelated edit, save, and assert the API is still Critical with its routing intact. That assertion never existed, which is why this shipped.

---

## [1.9.2] - 2026-08-29

### Changed

#### A Critical API must now name at least one device

Previously, leaving every phone unticked meant "wake everyone". That contradicted the rule applied everywhere else in this feature: routing is explicit, so an outage never wakes a team it has nothing to do with. Silence and "everyone" are both wrong defaults, so neither is allowed — saving a Critical API without devices is now a validation error in both the API and the Add/Edit API dialog.

`resolveTargets` no longer falls back to the global list either. Blank now resolves to nobody, the incident records `no_targets`, and the alarm refuses to arm. Google Chat and email still fire, so the outage is never invisible. A startup check logs any Critical API found with no devices — only reachable by editing the database directly.

Partial updates are covered: flipping `is_critical` on without supplying devices is rejected, and so is clearing the devices of an API that is already Critical — a request that never mentions `is_critical` at all.

Safe to change with no data migration because nothing had been marked Critical yet.

#### iOS alarm sound is now a custom 29-second alarm

`alarm.caf` didn't help, and Apple's other system sounds are UI blips of 1–3 seconds — none of them read as an alarm. `IOS_ALARM_SOUND` is now `biohazard-alarm.wav`, a 29 second file (iOS caps notification sounds at 30s) that each recipient imports once in the Home Assistant app.

A device without the file falls back to the iOS default rather than going silent, so a missed import degrades the sound but never the alarm. Android is unaffected throughout — it plays the device's own alarm tone via the `alarm_stream_max` channel and ignores the iOS sound field entirely.

### Added

#### Setup documentation

`docs/CRITICAL-ALARM-SETUP.md` — split into steps for team members (install, sign in, allow **Critical Alerts** on iPhone, import the sound) and a separate admin guide (creating logins, finding device names, routing APIs, removing people).

The two steps people skip are called out deliberately: the **Critical Alerts** prompt on iPhone, without which the alarm is silent under Do Not Disturb, and closing/reopening the app after importing the sound.

**Files Changed:**
- `backend/src/services/criticalAlertService.js` — no "everyone" fallback; startup check; sound constant.
- `backend/src/controllers/adminController.js` — `validateCriticalRouting` on create and update, evaluated against the API's *resulting* state.
- `frontend/src/components/admin/AddAPIModal.jsx` — blocks saving a Critical API with no devices.
- `docs/CRITICAL-ALARM-SETUP.md` — new.
- `backend/package.json` → 1.9.2, `frontend/package.json` → 1.3.1

**Migration:** none. Deploy is `git pull` → `npm install` → `npm run build` (frontend) → `pm2 restart`.

**Known issue (still unfixed):** `backend/src/config/migrate.js` compares `import.meta.url` against `process.argv[1]`, which never match on Windows, so `npm run migrate` is a silent no-op there. This had left the local dev database without migrations 007 and 009; both have now been applied by hand. Linux servers are unaffected.

---

## [1.9.1] - 2026-08-27

### Fixed

#### Send Test Alarm broke as soon as a device had a label

`testCriticalAlert` split `ha_notify_targets` on commas without handling the optional `:Label` suffix, so a labelled entry was POSTed as a literal target — `/api/services/notify/mobile_app_ravi:Ravi (Pixel)` — and Home Assistant returned HTTP 400. It now uses the same `parseTargetSpec` helper as the rest of the service. Covered by a test asserting no `:` ever reaches a notify URL.

**Impact:** anyone who added a friendly label would have hit this the first time they pressed Send Test Alarm.

### Changed

#### iOS alarm sound fixed to `alarm.caf`

The payload previously sent `sound: "default"` — iOS's tri-tone, roughly one second, which reads as a message rather than an alarm. Now hardcoded to Apple's system alarm sound.

Briefly built as a configurable setting, then deliberately removed: it applies to iPhones only, and a knob that silently does nothing on Android reads as a bug. Android is unaffected either way — it plays the device's own alarm tone via the `alarm_stream_max` channel.

Recipients must import iOS system sounds once in the Home Assistant app (Settings → Companion App → Notifications → Sounds) and restart the phone. **A device without the file falls back to the iOS default rather than going silent**, so a missed import degrades the sound but never the alarm.

#### Devices are managed in a list, not a comma-separated text field

The Phone Alarm tab now shows each phone as a row with its display name, notify service, and its own **Test** and **Remove** buttons. **+ Add Device** opens a modal with **Save** and **Save & Test**.

**Test rings one phone only.** Previously the single Send Test Alarm button woke every configured device, so adding a colleague meant disturbing everyone else just to check their phone worked. `testCriticalAlert(target)` now accepts an optional device, validated against the configured list — an unknown target is refused outright rather than silently ringing nobody.

Adding and removing a device saves immediately rather than waiting for **Update Alarm Settings**. That is deliberate: Test rings whatever the *server* has stored, so the on-screen list and the saved list must never diverge. A device that isn't saved yet has its Test button disabled.

**Files Changed:**
- `backend/src/services/criticalAlertService.js` — `parseTargetSpec` in `testCriticalAlert` (the fix); optional single-device target; `IOS_ALARM_SOUND` constant.
- `backend/src/controllers/adminController.js` — test endpoint accepts an optional `target`.
- `frontend/src/pages/Settings.jsx` — devices list, Add Device modal, per-device Test.
- `frontend/src/services/adminService.js` — `testCriticalAlert(target)`.
- `database/schema.sql` — removed the short-lived `critical_alert_sound` column.
- `backend/package.json` → 1.9.1, `frontend/package.json` → 1.3.0

**Migration:** none. No schema change — deploy is `git pull` → `npm install` → `npm run build` → `pm2 restart`.

---

## [1.9.0] - 2026-08-22

### Added

#### Critical Phone Alarm (Home Assistant push gateway)

Google Chat is enough for routine downtime but not for a critical system failing at 3am. This adds an opt-in per-API **Critical** flag: when such an API goes down, a loud alarm is pushed to the on-call phones and repeated until each person silences it, the service recovers, or a maximum window elapses.

Delivery runs through a self-hosted **Home Assistant** instance used purely as a push gateway. It is the only free, self-hostable option whose mobile app holds Apple's Critical Alerts entitlement — which is what lets an iPhone ring at full volume through the silent switch and Focus/Do Not Disturb. Android rings on `alarm_stream_max`, i.e. max alarm volume even on silent/vibrate.

**Why it repeats rather than loops:** neither mobile OS can loop a sound from a push notification (iOS caps notification sound at ~30s, played once). "Continuous until silenced" is therefore achieved by re-sending on a fixed interval, every repeat reusing the same `tag` so it replaces the previous notification instead of stacking.

**Per-API routing.** Each critical API can name the exact phones it should wake, so one project's outage never wakes another project's team. There is deliberately **no fallback to alerting everyone**: if an API's routed devices are all gone it alarms nobody, logs an error, and the incident records `no_targets`. Google Chat and email still fire, so the outage is never invisible, and `updateSettings` warns before an admin can reach that state. Devices can carry a friendly label (`mobile_app_pixel_8:Ravi (Pixel)`) shown when picking who an API wakes.

**Per-device silencing.** Tapping the notification opens a page with a single action — *Silence my phone* — which clears that device only and leaves everyone else ringing, so someone muting their pocket can never mute the person who would actually fix the problem. Recovery auto-silences every phone with no action needed.

**Files Changed:**
- `backend/src/services/criticalAlertService.js` — **New.** Push, repeat, per-device silence, clear, recovery all-clear, and test. Fire-and-forget like `googleChatService`; logs to the shared `webhook_logs` ledger.
- `backend/src/services/incidentService.js` — Arms the alarm on incident creation and stands it down on auto-resolve (8 lines at the existing fan-out).
- `backend/src/routes/ack.js` + `backend/src/controllers/publicController.js` — **New.** Token-authenticated responder page. The GET only renders a choice and never silences anything; the action is a POST, so link previewers and security scanners cannot silence a live alarm.
- `backend/src/server.js` — Starts the repeater; mounts the responder route ahead of the shared public rate limiter with its own budget, so responder traffic and status-page traffic cannot starve each other.
- `backend/src/controllers/adminController.js` — `is_critical` / `alert_targets` on create+update with device validation; HA gateway settings; masks `ha_token` in responses; warns when a settings change would strand a critical API.
- `frontend/src/pages/Settings.jsx` — New **Phone Alarm** tab with a Test Alarm button.
- `frontend/src/components/admin/AddAPIModal.jsx` — **Critical** toggle plus a checkbox list of which phones to wake (a list, not free text — a typo would mean nobody gets woken).
- `database/schema.sql` + `database/migrations/010_add_critical_phone_alarm.sql` — 16 columns and 2 indexes, idempotent.
- `install.sh`, `docs/DEPLOYMENT.md`, `docs/AUTOMATED-DEPLOYMENT.md` — **Added the missing `npm run migrate` step** (see Fixed).
- `backend/package.json` → 1.9.0, `frontend/package.json` → 1.2.0

**Behaviour:** `is_critical` and `critical_alert_enabled` both default to `FALSE`, so nothing rings until an API is explicitly opted in and the gateway is configured. Google Chat, email, webhooks and the monitoring loop are unchanged.

**State lives in Postgres, not memory** — unlike `apiLastStatus`, a pm2 restart cannot silently kill a live alarm, which is the exact failure this feature exists to prevent. The repeater polls for due rows and self-heals across restarts with no rehydration step.

### Fixed

#### `npm run migrate` missing from every deploy path

`install.sh` applied `database/schema.sql` only, and the documented update commands went straight from `git pull` to `pm2 restart`. Any release that added a column would leave production unmigrated — verified against a pre-change database, that breaks adding an API and saving any setting, while monitoring keeps running (so it would look healthy). The step is now in the installer and both deployment docs.

**Known issue (unfixed):** `backend/src/config/migrate.js` compares `import.meta.url` against `process.argv[1]`, which never match on Windows (`file:///D:/...` vs `D:\...`), so `npm run migrate` is a silent no-op on Windows dev machines. Linux servers are unaffected.

### Notes

**Migration:** `010_add_critical_phone_alarm.sql` is idempotent (`ADD COLUMN IF NOT EXISTS`) and was verified against throwaway databases to produce a schema identical to a fresh `schema.sql` install.

**Deploy order:** `git pull` → `npm install --production` → **`npm run migrate`** → `npm run build` (frontend) → `pm2 restart`. The frontend must be rebuilt or the Phone Alarm tab will not appear.

**Before enabling:** set `ENCRYPTION_KEY` *before* saving the HA token or it is stored in plaintext (as `smtp_pass` is today); `FRONTEND_URL` must be the public HTTPS URL because the silence link is built from it; keep pm2 at a single instance, as the repeater runs in-process.

**Not yet verified on real hardware:** the test suite runs against a mock Home Assistant. Complete the HA setup and use **Send Test Alarm** to confirm the alarm is genuinely loud through Do Not Disturb before relying on it.

---

## [1.8.0] - 2026-07-21

### Added

#### Per-API Failure Threshold (editable)

Re-introduced a single per-API setting — **Failure Threshold** — editable from the Add/Edit API form. It controls how many consecutive failed checks are required before an API is marked DOWN and an incident/alert is raised. This is a focused subset of the removed v1.6.0 feature: **retry count and retry delay are intentionally NOT re-added** (retry stays fixed at the built-in single retry).

**Files Changed:**
- `backend/src/services/monitorService.js` — `handleStatusChange` now reads `api.failure_threshold ?? FAILURE_THRESHOLD`.
- `backend/src/controllers/adminController.js` — Accept/validate (1–10)/persist `failure_threshold` on create + update; added to the read SELECTs.
- `frontend/src/components/admin/AddAPIModal.jsx` — Added the "Failure Threshold" field (below Timeout).
- `database/schema.sql` + `database/migrations/009_add_failure_threshold.sql` — `failure_threshold` column (default 2, idempotent).
- `backend/package.json` — Version bump to 1.8.0

**Behaviour:** default 2 preserves existing behaviour for all endpoints. The retry mechanism is unchanged (fixed single retry).

**Migration:** `009_add_failure_threshold.sql` is idempotent (`ADD COLUMN IF NOT EXISTS`); the column already exists in the current production DB from the earlier v1.6.0 work, so this is a no-op there.

---

## [1.7.0] - 2026-07-21

### Removed

#### Per-API Retry / Backoff / Failure-Threshold Configuration (v1.6.0 feature)

Removed the per-API retry configuration introduced in v1.6.0. It was added to tolerate transient packet loss on the directly-exposed Highinbox PMTA endpoint, but that problem is now solved at the network layer — Highinbox is monitored through a Cloudflare-proxied subdomain (`highinbox-status.pabbly.com`), so the monitor reaches a nearby Cloudflare edge instead of the lossy Germany→India path. The extra Admin form fields were no longer needed and added confusion.

**Reverted to the original hardcoded behavior:** `FAILURE_THRESHOLD = 2`, `CONNECTION_RETRY_COUNT = 1`, `CONNECTION_RETRY_DELAY_MS = 1000` (single retry on connection-level failure). All endpoints behave as they did before v1.6.0.

**Files Changed:**
- `backend/src/services/monitorService.js` — Restored hardcoded constants and the original single-retry `pingAPI`; reverted `handleStatusChange` to the hardcoded threshold. **The overlap guard (skip re-pinging an in-flight check) was intentionally kept.**
- `backend/src/controllers/adminController.js` — Removed the 3 retry fields from create/update validation, persistence, and the read SELECTs.
- `frontend/src/components/admin/AddAPIModal.jsx` — Removed the Retry Count / Retry Delay / Failure Threshold form fields.
- `database/schema.sql` — Removed the 3 columns from the base schema; deleted migration `008_add_monitoring_retry_config.sql`.
- `backend/package.json` — Version bump to 1.7.0

**Note:** The `retry_count`, `retry_delay_ms`, and `failure_threshold` columns are left in the existing production database (now unused/harmless); no destructive drop-migration was run.

---

## [1.6.1] - 2026-07-18

### Fixed

#### Rate Limiter Trust Proxy Configuration

Fixed `express-rate-limit` throwing `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` on every proxied request. The backend runs behind a local nginx reverse proxy (which sets `X-Forwarded-For`), but Express `trust proxy` was left at its default (`false`), so the limiter could not derive the real client IP.

**Files Changed:**
- `backend/src/server.js` — Added `app.set('trust proxy', 'loopback')`
- `backend/package.json` — Version bump to 1.6.1

**Why `'loopback'`:** nginx is the only proxy and connects from localhost. Trusting only loopback (rather than a hop count like `1`) means a direct connection to the app port carrying a spoofed `X-Forwarded-For` is ignored, so the rate limiter keys on the true client IP and cannot be bypassed.

---

## [1.6.0] - 2026-07-17

### Added

#### Per-API Retry, Backoff & Failure Threshold Configuration

Made the monitor tolerant of transient network packet loss by adding per-API, admin-configurable retry, backoff, and failure-threshold settings. Previously these were global hardcoded constants (`FAILURE_THRESHOLD`, `CONNECTION_RETRY_COUNT`, `CONNECTION_RETRY_DELAY_MS`) in `monitorService.js`; they are now stored per-API in the database and editable directly from the Add/Edit API form.

This fixes intermittent false "down" alerts for directly-exposed endpoints (e.g. Highinbox PMTA Server) that sit on lossy network paths. Packet capture proved these failures were caused by dropped TCP SYN packets on the network route — the connection never established even though the target server was healthy — rather than by the server itself. Endpoints behind Cloudflare were unaffected.

**New Files:**
- `database/migrations/008_add_monitoring_retry_config.sql` — Migration adding `retry_count`, `retry_delay_ms`, and `failure_threshold` columns to the `apis` table

**Modified Files:**
- `backend/src/services/monitorService.js` — Removed the hardcoded constants; reads all three values per-API from the row; rewrote `pingAPI()` with a real retry loop and exponential backoff; per-API failure threshold in `handleStatusChange()`; added an in-memory overlap guard that skips APIs whose previous check is still in flight
- `backend/src/controllers/adminController.js` — Validate and persist the 3 new fields on create/update; added them to the `getAllAPIs` and `getAPIById` SELECTs so the Edit form loads current values
- `frontend/src/components/admin/AddAPIModal.jsx` — Added "Retry Count", "Retry Delay (ms)", and "Failure Threshold" fields to the Add/Edit API form
- `database/schema.sql` — Added the 3 columns to the base `apis` table for fresh installs
- `backend/package.json` — Version bump to 1.6.0

**How it works:**
- Retries **only** on connection-level failures (DNS/TCP/TLS/timeout — no HTTP response). HTTP status mismatches (500/502/wrong code) surface immediately with no retry, since those are real application problems.
- Exponential backoff between retries: `retry_delay_ms`, then ×2, ×4, … before each subsequent attempt.
- The check reports `success` if **any** attempt succeeds, and `failure` only if the initial attempt plus all retries fail.
- Per-API `failure_threshold` — N consecutive failed checks before an incident is raised. Transient loss now recovers on retry → success → counter resets → no false alert. A genuine outage still fails all retries for `failure_threshold` consecutive checks → incident raised.
- Overlap guard prevents duplicate pings / duplicate `ping_logs` when a check runs longer than the monitoring interval.

**Configuration (per-API, in the Admin UI):**
| Field | Range | Default | Meaning |
|-------|-------|---------|---------|
| Retry Count | 0–5 | 1 | Additional retries on connection failure |
| Retry Delay (ms) | 100–30000 | 1000 | Base backoff delay, doubles each retry |
| Failure Threshold | 1–10 | 2 | Consecutive fails before marking DOWN |

**Backward Compatibility:** The defaults (`retry_count=1`, `retry_delay_ms=1000`, `failure_threshold=2`) exactly match the previous hardcoded constants, so all existing endpoints behave identically until individually tuned.

**Note:** Keep `(retry_count × timeout_duration + sum of backoffs)` below the API's interval so a check does not overlap the next monitoring cycle. The failure counter and overlap guard are in-memory and reset on server restart.

**Migration Required:**
```bash
docker exec -i postgres psql -U postgres -d status_monitor < database/migrations/008_add_monitoring_retry_config.sql
```

---

## [1.5.2] - 2026-04-04

### Security

#### Fix Sensitive Data Exposure in API Endpoints

Fixed multiple security vulnerabilities where API endpoints were leaking sensitive configuration data including SMTP credentials, webhook URLs, and internal email addresses.

**Vulnerabilities Fixed:**

1. **Public Status API Leaking All Settings (Critical)** — `GET /api/public/status` returned the full `system_settings` row via `SELECT *`, exposing SMTP password, webhook URLs, notification emails, and other secrets to unauthenticated users.

2. **Admin Settings API Leaking SMTP Password (Critical)** — `GET /api/admin/settings` returned `smtp_pass` in plaintext. Now masked with `••••••••••••••••` (matching the existing `getEmailSettings` behavior).

3. **Dashboard Stats API Leaking All Settings (Critical)** — `GET /api/admin/dashboard-stats` also used `SELECT *` on `system_settings`, exposing the same sensitive data.

4. **`SELECT *` Replaced with Explicit Columns (High)** — All `SELECT *` queries across admin endpoints replaced with explicit column lists to prevent future data leaks if new sensitive columns are added.

5. **SVG Upload XSS (Medium)** — Uploaded SVG files are now sanitized to strip `<script>` tags, `on*` event handlers, and `javascript:` hrefs.

6. **SSRF via API URL (Low)** — API URL validation now blocks internal/private network addresses (`localhost`, `127.0.0.1`, `10.x.x.x`, `172.16-31.x.x`, `192.168.x.x`, `169.254.x.x`).

**Files Changed:**
- `backend/src/controllers/publicController.js` — `getOverallStatus()` now selects only branding fields from settings
- `backend/src/controllers/adminController.js` — Masked `smtp_pass` in `getSettings()`, replaced all `SELECT *` with explicit columns, added `isInternalUrl()` validation for API URLs, added SVG sanitization on logo upload
- `backend/src/config/upload.js` — Added `sanitizeSVG()` function to strip dangerous SVG content
- `backend/package.json` — Version bump to 1.5.2

---

## [1.5.1] - 2026-03-03

### Fixed

#### Hourly Aggregation Stats Mismatch with Drill-Down View

Fixed a timezone handling bug where the 7-day ping history hourly bars showed incorrect success/failure counts (e.g., "Failed: 0") while the minute-level drill-down for the same hour showed the correct stats (e.g., "Failed: 5").

**Root Cause:**
The `AT TIME ZONE` conversion on the `TIMESTAMP` column (`pinged_at`) was incorrect. Using a single `AT TIME ZONE` declared the UTC timestamp as the user's local timezone instead of converting it. Additionally, `DATE_TRUNC('hour')` operated on UTC timestamptz values, splitting non-whole-hour offset timezones (like IST UTC+5:30) at the :30 minute mark instead of aligning with local hour boundaries.

**Files Changed:**
- `backend/src/config/database.js` — Added explicit `SET timezone = 'UTC'` on all pool connections for consistent TIMESTAMP handling
- `backend/src/controllers/publicController.js` — Fixed `getAggregatedPingLogs()` to use double `AT TIME ZONE` pattern for correct local hour/day bucketing; fixed `getDrillDownPingLogs()` to explicitly convert timestamps to UTC for comparison

**Fix Details:**
- Changed `DATE_TRUNC($1, pinged_at AT TIME ZONE $3)` → `DATE_TRUNC($1, (pinged_at AT TIME ZONE 'UTC') AT TIME ZONE $3)` ensuring hour/day boundaries align with the user's local clock
- Changed drill-down comparison from `pinged_at >= $2::timestamptz` → `pinged_at >= ($2::timestamptz AT TIME ZONE 'UTC')` ensuring the drill-down fetches the exact same pings the aggregation counted
- Aggregated stats and drill-down stats now always match for the same time period

---

## [1.5.0] - 2026-02-27

### Added

#### Google SSO Authentication

Replaced password-based login with Google SSO for secure, passwordless authentication.

**New Files:**
- `database/migrations/006_google_sso.sql` — Migration adding Google SSO columns, domain restrictions, and user tracking

**Modified Files:**
- `backend/src/controllers/authController.js` — Google SSO login, domain validation, user management with `added_by` tracking
- `backend/src/routes/auth.js` — Updated auth routes for Google SSO
- `backend/src/server.js` — Auto-seed first admin from `ADMIN_EMAIL` env var on startup
- `backend/.env.example` — Added `GOOGLE_CLIENT_ID` and `ADMIN_EMAIL` config
- `frontend/src/pages/Login.jsx` — Google Sign-In button replacing email/password form
- `frontend/src/pages/Settings.jsx` — Domain management UI, user tracking ("Added By" column)
- `frontend/src/services/authService.js` — Google login integration
- `frontend/.env.example` — Added `VITE_GOOGLE_CLIENT_ID`
- `database/schema.sql` — Added `google_id`, `profile_picture`, `is_active`, `added_by`, `allowed_domains` columns

**Features:**
- Google OAuth2 token verification via `google-auth-library`
- Domain-based access control (restrict login to specific email domains)
- Tag-based domain input with validation in Settings UI
- User pre-registration (admin adds user email, user logs in via Google SSO)
- "Added By" tracking — shows who added each user in the users table
- Auto-seed default admin from `ADMIN_EMAIL` env var (runs only on first setup when no users exist)
- `is_active` flag for disabling users without deletion

**First-Time Setup:**
1. Set `ADMIN_EMAIL` and `GOOGLE_CLIENT_ID` in `backend/.env`
2. Set `VITE_GOOGLE_CLIENT_ID` in `frontend/.env`
3. Run schema.sql — the backend auto-creates the admin user on first startup

**Migration Required (existing databases):**
```bash
psql -U postgres -d status_monitor < database/migrations/006_google_sso.sql
```

---

## [1.4.0] - 2026-02-19

### Added

#### Direct Google Chat Webhook Notifications

Added direct Google Chat webhook integration for incident notifications. Sends alerts directly to a Google Chat space as an independent notification channel.

**New Files:**
- `backend/src/services/googleChatService.js` — Google Chat webhook delivery service
- `database/migrations/004_add_google_chat_webhook.sql` — Migration for existing databases

**Modified Files:**
- `backend/src/services/incidentService.js` — Integrated Google Chat notifications on incident create/resolve
- `backend/src/controllers/adminController.js` — Google Chat settings management and test endpoint
- `backend/src/routes/admin.js` — Added `/admin/google-chat-test` route
- `frontend/src/pages/Settings.jsx` — Added Google Chat configuration tab
- `frontend/src/services/adminService.js` — Added `testGoogleChat` API function
- `database/schema.sql` — Added `google_chat_webhook_url` and `google_chat_webhook_enabled` columns

**Features:**
- Fire-and-forget async delivery (does not block incident processing)
- 30-second timeout with AbortController
- Delivery logging to `webhook_logs` table with `gchat_` prefixed event types
- Test notification button in Settings to verify webhook configuration

**Migration Required:**
```bash
docker exec -i postgres psql -U postgres -d status_monitor < database/migrations/004_add_google_chat_webhook.sql
```

---

#### Admin Timezone Support

Added configurable timezone for admin notifications (Google Chat, email, webhook) and dashboard display. The public status page continues to use the visitor's browser timezone.

**New Files:**
- `backend/src/utils/timezone.js` — Backend timezone formatting utility
- `database/migrations/005_add_admin_timezone.sql` — Migration for existing databases

**Modified Files:**
- `backend/src/services/emailService.js` — Uses admin timezone for email timestamps
- `backend/src/services/webhookService.js` — Uses admin timezone for webhook timestamps
- `backend/src/services/googleChatService.js` — Uses admin timezone for Google Chat timestamps
- `frontend/src/contexts/TimezoneContext.jsx` — Enhanced with `initialTimezone` prop
- `frontend/src/pages/AdminDashboard.jsx` — Timezone-aware display
- `frontend/src/pages/Settings.jsx` — Added Timezone configuration tab with search
- `frontend/src/utils/timezone.js` — Enhanced timezone abbreviation handling
- `database/schema.sql` — Added `admin_timezone` column

**Migration Required:**
```bash
docker exec -i postgres psql -U postgres -d status_monitor < database/migrations/005_add_admin_timezone.sql
```

---

## [1.3.4] - 2026-02-17

### Fixed

#### Timeout Handling & Connection Retry

Optimized timeout handling and added connection retry mechanism to further reduce false downtime alerts.

**Files Changed:**
- `backend/src/services/monitorService.js` - Relaxed undici timeouts, added `attemptPing()` with retry logic
- `backend/package.json` - Version bump to 1.3.4

**Changes:**

1. Optimized timeout handling to let dashboard-configured API timeout settings take precedence, preventing premature request termination by the underlying HTTP client.

2. Added automatic retry mechanism for transient connection failures (DNS, TCP, TLS), reducing false downtime alerts caused by temporary network disruptions.

---

## [1.3.3] - 2026-02-13

### Added

#### Consecutive Failure Threshold

Added a consecutive failure threshold to prevent false downtime alerts from single network blips.

**Files Changed:**
- `backend/src/services/monitorService.js` - Added `FAILURE_THRESHOLD` constant and rewrote `handleStatusChange()` with consecutive failure counting
- `backend/package.json` - Version bump to 1.3.3

**How it works:**
- Requires 2 consecutive failures before marking an API as down and triggering incidents/alerts/webhooks
- A single network blip (fetch failed, timeout) no longer creates a false alert
- Counter resets to 0 on any successful ping
- All ping results are still recorded in `ping_logs` regardless of threshold

**Note:** The failure counter is stored in memory and resets on server restart. Worst case after restart: 2 minutes to detect a truly down service.

---

## [1.3.2] - 2026-02-13

### Fixed

#### Intermittent "fetch failed" Errors

Fixed random "fetch failed" errors (Status Code: N/A) caused by undici connection pooling issues.

**Files Changed:**
- `backend/src/services/monitorService.js` - Replaced shared Agent with fresh-per-cycle Agent, added missing timeouts, enhanced error logging
- `backend/package.json` - Version bump to 1.3.2

**Root Cause:**
The shared undici Agent with `keepAliveTimeout: 1` (1ms) was too aggressive, causing race conditions. Additionally, critical timeout parameters (`headersTimeout`, `bodyTimeout`) were missing, leading to intermittent connection failures.

**Solution:**
- Create a fresh Agent per monitoring cycle (destroyed after each cycle)
- Added `headersTimeout` (30s) and `bodyTimeout` (30s) configuration
- Reduced `connections` from 10 to 1 with `pipelining: 0` for minimal pooling
- Enhanced error logging to capture error codes (`ECONNRESET`, `ETIMEDOUT`, etc.) for better debugging

---

## [1.3.1] - 2025-01-15

### Fixed

#### Cloudflare 520/525 Connection Errors

Fixed intermittent 520 and 525 errors when monitoring APIs behind Cloudflare by disabling HTTP connection reuse.

**Files Changed:**
- `backend/src/services/monitorService.js` - Added custom undici Agent with connection reuse disabled
- `backend/package.json` - Added `undici` dependency

**Root Cause:**
Node.js native `fetch()` reuses TCP connections by default (HTTP keep-alive). When monitoring APIs behind Cloudflare:
- Stale connections caused **520 errors** (Cloudflare closed the connection, but client tried to reuse it)
- Expired SSL sessions caused **525 errors** (SSL handshake failed on reused connection)

**Solution:**
```javascript
import { Agent } from 'undici';

const httpAgent = new Agent({
  keepAliveTimeout: 1,
  keepAliveMaxTimeout: 1,
  connections: 10,
  pipelining: 1,
});

// Use dispatcher option in fetch
fetch(url, { dispatcher: httpAgent });
```

**Benefits:**
- Eliminates random 520/525 errors for Cloudflare-proxied endpoints
- Each monitoring request uses a fresh TCP connection
- Minimal latency impact (~50-100ms) which is negligible for 1-minute intervals

---

## [1.3.0] - 2025-01-14

### Added

#### HTTP Status Code in Webhook Notifications

Added `status_code` field to webhook payloads and incident tracking.

**Files Changed:**
- `database/schema.sql` - Added `status_code` column to incidents table
- `database/migrations/003_add_incident_status_code.sql` - Migration for existing databases
- `backend/src/services/monitorService.js` - Pass status code to incident handlers
- `backend/src/services/incidentService.js` - Store and pass status code
- `backend/src/services/webhookService.js` - Include status code in webhook payload

**Before:**
```json
{
  "event_type": "api_down",
  "incident": {
    "id": 1,
    "title": "My API is down",
    "status": "ongoing"
  }
}
```

**After:**
```json
{
  "event_type": "api_down",
  "incident": {
    "id": 1,
    "title": "My API is down",
    "status": "ongoing",
    "status_code": 503
  }
}
```

**Behavior:**
| Event | `status_code` Value |
|-------|---------------------|
| `api_down` | The error code that caused the failure (e.g., 500, 503, 404) |
| `api_up` | The recovery code (e.g., 200) confirming the API is healthy |

**Benefits:**
- Webhook consumers can now identify the exact HTTP error that caused the incident
- Recovery webhooks confirm the API is returning the expected status code
- Better integration with automation tools and alerting systems
- Improved incident reporting and debugging capabilities

**Migration Required:**
```bash
docker exec -i postgres psql -U postgres -d status_monitor < database/migrations/003_add_incident_status_code.sql
```

---

#### Enhanced Email Notification Templates

Redesigned email notifications with improved formatting, status code information, and professional layout optimized for email clients.

**Files Changed:**
- `backend/src/services/emailService.js` - Completely redesigned both downtime and recovery email templates
- `backend/src/services/incidentService.js` - Pass status code to email functions

**Before (Downtime Alert):**
```
Subject: 🔴 ALERT: Pabbly Chatflow is DOWN

API Downtime Alert
An API endpoint you're monitoring has gone down:
API Name: Pabbly Chatflow
URL: https://chatflow.pabbly.com/api/status
...
```

**After (Downtime Alert):**
```
Subject: 🔴 ALERT: Pabbly Chatflow is Down

┌────────────────────────────────────────┐
│  🔴 API DOWNTIME ALERT                 │
│  (Light red header with border)        │
└────────────────────────────────────────┘

Service:           Pabbly Chatflow
Status:            [Ongoing]
Incident ID:       #3
Started:           1/13/2025, 4:55:00 PM

─────────────────────────────────────────

ENDPOINT DETAILS
URL:               https://chatflow.pabbly.com/api/status
Status Code:       502
Error:             Unexpected status code: 502 (expected 200)

┌────────────────────────────────────────┐
│ ACTION REQUIRED:                       │
│ Investigate the issue immediately.     │
│ Check server logs, upstream services,  │
│ and infrastructure status.             │
└────────────────────────────────────────┘

[View Status Page]
```

**Before (Recovery Notification):**
```
Subject: 🟢 RESOLVED: Pabbly Chatflow is back online

Good news! The API endpoint has recovered...
```

**After (Recovery Notification):**
```
Subject: 🟢 RESOLVED: Pabbly Chatflow is Back Online

┌────────────────────────────────────────┐
│  🟢 SERVICE RECOVERED                  │
│  (Light green header with border)      │
└────────────────────────────────────────┘

Service:           Pabbly Chatflow
Incident ID:       #3
Started:           1/13/2025, 4:55:00 PM
Resolved:          1/13/2025, 5:00:00 PM
Downtime:          [5 minute(s)]

─────────────────────────────────────────

ENDPOINT DETAILS
URL:               https://chatflow.pabbly.com/api/status
Original Error:    HTTP 502
Current Status:    HTTP 200 (Healthy)

[View Status Page]
```

**Key Improvements:**
- **Email-optimized layout:** Uses HTML tables instead of flexbox for cross-client compatibility
- **Professional subject lines:**
  - Downtime: `🔴 ALERT: [Service Name] is Down`
  - Recovery: `🟢 RESOLVED: [Service Name] is Back Online`
- **Compact headers:** Reduced padding (16px) with lighter background colors for better aesthetics
- **Status code tracking:** Displays both error codes (500, 503, etc.) and recovery codes (200)
- **Clean information hierarchy:** Removed redundant "Status: Resolved" badge in recovery emails
- **Inline styles:** All CSS is inline for maximum email client compatibility
- **Responsive design:** Works on both desktop and mobile email clients
- **Action buttons:** Clear "View Status Page" CTA linking to frontend
- **Visual indicators:** Color-coded headers (red for alerts, green for recovery)

**Email Client Compatibility:**
- Gmail (Web & Mobile)
- Outlook (Desktop & Web)
- Apple Mail
- Yahoo Mail
- Thunderbird
- All major email clients

**Benefits:**
- Clear, grammatically correct subject lines without incident numbers
- Emoji indicators (🔴/🟢) at the start of subject for quick visual recognition
- HTTP status codes included for both downtime and recovery events
- Structured table-based layout that renders consistently across email clients
- Professional appearance with appropriate spacing and color scheme
- Quick access to status page via button link
- Downtime duration prominently displayed in recovery emails

---

### Changed

#### Reduced Console Logging for Better Performance

Removed verbose logging to improve performance and reduce log storage.

**Files Changed:**
- `backend/src/config/database.js` - Removed query execution logs
- `backend/src/server.js` - Removed HTTP request logging middleware

**Before:**
```
Executed query { text: 'SELECT * FROM apis...', duration: 5, rows: 10 }
2026-01-13T11:59:19.515Z - GET /api/admin/dashboard-stats
2026-01-13T11:59:19.524Z - GET /api/public/status
✅ Connected to PostgreSQL database
✅ Connected to PostgreSQL database
✅ Connected to PostgreSQL database
```

**After:**
```
(clean console - only important logs like API UP/DOWN events)
```

**What Was Removed:**
| Log Type | Reason for Removal |
|----------|-------------------|
| `Executed query {...}` | Logged every database query - extremely verbose |
| `GET /api/...` request logs | Logged every HTTP request - noisy |
| `✅ Connected to PostgreSQL` | Logged on every pool connection - repetitive |

**What Was Kept:**
| Log Type | Reason for Keeping |
|----------|-------------------|
| `🔴 API DOWN: ...` | Critical - alerts when API goes down |
| `🟢 API UP: ...` | Critical - confirms API recovery |
| `📋 Created incident #...` | Important - tracks incident creation |
| `❌ Database pool error` | Critical - prevents silent failures |

**Benefits:**
- Reduced log storage consumption
- Easier to find important events in logs
- Minimal performance improvement (reduced I/O operations)
- Cleaner development console output

---

### Fixed

- Service recovery email was not getting sent
- Layout for Public and Private services toggle enhanced
- Font size improved for Group header on mobile devices
- Mobile layout for Groups improved

---

## [1.2.0] - 2025-01-01

### Added

#### API Groups Feature
Organize monitored services into collapsible categories for better organization.

- Create custom groups to categorize APIs
- Drag-and-drop APIs between groups
- Collapsible group sections on status page
- Default "Ungrouped" category for uncategorized APIs
- Group display order customization

**Files Changed:**
- `database/schema.sql` - Added `api_groups` table
- `database/migrations/002_add_api_groups.sql` - Migration for existing databases
- `backend/src/routes/admin.js` - Group CRUD endpoints
- `frontend/src/components/` - Group management UI components

---

## [1.1.0] - 2024-12-30

### Added

- SMTP email notifications for downtime alerts and recovery
- Webhook notifications for status changes
- Test webhook functionality
- Public/Private API visibility toggle
- 90-day uptime tracking with calendar drill-down
- Mobile-optimized admin dashboard
- Custom logo upload
- Settings page with SMTP configuration

---

## [1.0.0] - 2024-12-15

### Added

- Real-time API monitoring with configurable intervals
- Public status page
- Admin dashboard with authentication
- Incident management and tracking
- Uptime statistics and response time charts
- PostgreSQL database backend
- JWT-based authentication
