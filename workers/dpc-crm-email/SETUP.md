# Gmail → Sales CRM email sync (`dpc-crm-email`)

This worker is an always-on process. Every 10 minutes it reads **new** mail in `emery@dangerouspretzel.com` and `drew@dangerouspretzel.com` (sent and received), matches it to Sales CRM accounts, and either writes a review log (`LOG_ONLY`, default) or appends CRM rows.

It does **not** import historical mail on first start. The first successful run stores each mailbox `historyId` and then only processes messages that arrive after that cursor. An optional one-off backfill script is at the bottom.

Do not turn off log-only mode until a week of review looks right. Do not deploy from this PR until the steps below are done.

## Where things live

| Piece | Location |
| --- | --- |
| Sales CRM UI | `static/sales/index.html` in this repo |
| CRM data | `https://dpc-log.drew-f39.workers.dev/dangpretz/sales-crm` |
| Existing catering worker (pattern for wrangler + dpc-log writes) | `worker/` in this repo |
| **dpc-log worker source** | **Not in this repo.** It is not in `dangpretz/website`, `dangpretz/dpc-system`, or any other GitHub repo this setup could see. It is the deployed Cloudflare worker `dpc-log` on the `drew-f39` account. GET `/dangpretz/sales-crm` currently returns 200 with no credentials and `x-auth-via: no-credentials` / `x-auth-would-deny: 1` (read auth is in monitor mode). |
| This email worker | `workers/dpc-crm-email/` |

## What you need before starting

- Google Workspace admin for `dangerouspretzel.com`
- Google Cloud access to create a project
- Cloudflare access to the same account that hosts `dpc-log` (`account_id` `f399e3bcd5ea1501830d0ad1d35d9da3`)
- The existing dpc-log **write token** (`WRITE_TOKEN` / `DPC_LOG_WRITE_TOKEN`)
- Wrangler logged in: `npx wrangler login`

Preferred Gmail access is a **service account with domain-wide delegation** and the read-only scope `https://www.googleapis.com/auth/gmail.readonly`. A per-user OAuth refresh-token fallback is documented at the end.

---

## 1. Create the GCP project and service account

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Create a project, for example `dpc-crm-email`. Note the project ID.
3. Enable the Gmail API:
   - APIs & Services → Library → **Gmail API** → Enable.
4. Create a service account:
   - IAM & Admin → Service Accounts → Create service account.
   - Name: `dpc-crm-email`.
   - Skip granting GCP project roles. Gmail access comes from Workspace delegation, not from GCP IAM.
5. Open the service account → Keys → Add key → JSON. Download the file. Keep it off git and off chat.
6. On the service account details page, copy the **Unique ID** (numeric Client ID). You need this in Google Admin.
7. Optional but recommended: turn on domain-wide delegation on that service account (checkbox **Enable Google Workspace Domain-wide Delegation**). If the checkbox is missing, the Admin console step below still uses the Client ID.

## 2. Domain-wide delegation in Google Admin

1. Open [Google Admin](https://admin.google.com/) as a Workspace super admin.
2. Security → Access and data control → API controls → **Manage Domain Wide Delegation**.
3. Add new:
   - **Client ID**: the service account Unique ID from step 1.6.
   - **OAuth scopes** (exactly this one scope):

     ```
     https://www.googleapis.com/auth/gmail.readonly
     ```

4. Save. Delegation can take a few minutes to apply.
5. Confirm both mailboxes exist and can receive mail: `emery@dangerouspretzel.com`, `drew@dangerouspretzel.com`.

The worker impersonates each mailbox (`sub` = that address) and only reads. It never sends, deletes, or labels mail.

## 3. Create the Cloudflare KV namespace

From `workers/dpc-crm-email/`:

```bash
cd workers/dpc-crm-email
npm install
npx wrangler kv namespace create CRM_EMAIL_STATE
```

Copy the `id` into `wrangler.toml` in place of `REPLACE_WITH_KV_NAMESPACE_ID`.

KV stores:

- per-mailbox Gmail `historyId` cursor
- seen Gmail / RFC message ids (dedupe)
- log-only review rows
- last health result

## 4. Add Wrangler secrets

Still in `workers/dpc-crm-email/`. Paste values when prompted. Do not put them in `wrangler.toml`.

```bash
# Full JSON key file contents, as a single secret.
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON

# Same write token the catering worker uses as DPC_LOG_WRITE_TOKEN.
npx wrangler secret put DPC_LOG_WRITE_TOKEN

# Protects POST /sync and GET /review.
npx wrangler secret put ADMIN_TOKEN

# Optional. Needed after sales-crm GET requires a staff session, if the
# write token is not accepted for reads. A long-lived staff token is not
# ideal; prefer teaching dpc-log to accept the write token on GET.
# npx wrangler secret put DPC_LOG_STAFF_TOKEN

# Optional. POSTed when /health is stale or a sync throws.
# npx wrangler secret put ALERT_WEBHOOK_URL
```

`LOG_ONLY` stays `"true"` and `CRM_WRITES_ENABLED` stays `"false"` in `wrangler.toml`. Leave them that way for the first week.

## 5. Deploy the worker (still log-only)

```bash
npx wrangler deploy
```

Then:

```bash
# First cron (or this manual kick) stores history cursors and imports nothing.
curl -X POST "https://dpc-crm-email.drew-f39.workers.dev/sync" \
  -H "Authorization: Bearer $ADMIN_TOKEN"

curl "https://dpc-crm-email.drew-f39.workers.dev/health"
```

The workers.dev hostname may differ; use the URL Wrangler prints.

After the first success, `/health` should return `ok: true` and `logOnly: true`. Send a test email to Emery or Drew, wait up to 10 minutes (or POST `/sync` again), then:

```bash
curl "https://dpc-crm-email.drew-f39.workers.dev/review" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

You should see proposed `log_comm` (and maybe `create_account` / tasks) and **no** new rows on `/dangpretz/sales-crm`.

Watch Cloudflare logs (`npx wrangler tail`) for `sync_ok`, `history_resync`, or `health_alert`.

## 6. Lock down sales-crm GET (dpc-log change, owner)

This PR updates the CRM UI so `fetchLog('/dangpretz/sales-crm')` sends `X-Staff-Token` from the hub session. The live CRM already did that after login. Commissions also reads this log through the same `fetchLog` helper after its own login.

The actual GET lock lives in the **dpc-log** worker, whose source is not in this repo. On that worker:

1. Deploy the CRM UI first (merge this PR) so browsers keep sending the staff token.
2. For **GET** `/dangpretz/sales-crm` only, require either:
   - a valid `X-Staff-Token`, or
   - the write token (`Authorization: Bearer …`, or the existing `X-Log-Token` / `X-Sheet-Logger-Token` headers).
3. Leave **POST** write auth as it is today (monitor mode with `WRITE_TOKEN` or `X-Staff-Token`) so existing writers keep working.
4. Leave other log paths unchanged unless you intend to lock those too.
5. After enforce, `curl https://dpc-log.drew-f39.workers.dev/dangpretz/sales-crm` with no credentials must return 401. The logged-in CRM must still load.

Until that dpc-log change is deployed, sales-crm GET stays publicly readable.

The email worker already sends `Authorization: Bearer $DPC_LOG_WRITE_TOKEN` on GET and POST.

## 7. One week of log-only comparison

Keep `LOG_ONLY=true` and `CRM_WRITES_ENABLED=false`. Compare `/review` with what Emery would have logged by hand. Tune skip lists in `wrangler.toml` `[vars]` if needed:

- `SKIP_FREEMAIL_DOMAINS`
- `SKIP_SHARED_DOMAINS`
- `SKIP_VENDOR_DOMAINS`
- `SKIP_VENDOR_NAMES`
- `CUSTOMER_ORDER_KEYWORDS`

Redeploy after changing vars.

## 8. Turn on live CRM writes (later, not part of this PR)

Only after the review week:

1. In `wrangler.toml`, set `LOG_ONLY = "false"` and `CRM_WRITES_ENABLED = "true"`.
2. `npx wrangler deploy`.
3. Confirm new `log_comm` rows appear with `auto=true`, `direction`, `subject`, `snippet`, `gmailMessageId`, `gmailThreadId`, and `mailbox`. Full bodies are never stored.

To go back to dry-run, set `LOG_ONLY = "true"` and redeploy.

## Reply intent

Inbound mail is classified with keywords in `src/intent.js`. First match wins: unsubscribe/stop, out-of-office, not interested, referral, not now, samples, pricing, interested. Dates such as “check back in March” or “away until January 5” become `suggestedFollowUpDate`. A referral like “talk to Jane, jane@x.com” stores `referralName` and `referralEmail`.

Those values are written on the `log_comm` row (`intent`, `suggestedStage`, `scoreBump`, and the date/referral fields). The worker does not change the account stage. The CRM shows a one-click accept chip once Sales CRM v1.14 is live. `LOG_ONLY` and `CRM_WRITES_ENABLED` still decide whether the row is only reviewed or appended.

Out-of-office replies are logged so the return date can be suggested. Other auto-replies stay skipped.

## Ongoing behavior

- Cron: every 10 minutes.
- Incremental: Gmail `users.history.list` from the stored `historyId`.
- If Gmail returns 404 / expired history, the worker resyncs at most `RESYNC_DAYS` (default 7) and then stores a fresh `historyId`. Dedupe by Gmail message id and RFC `Message-ID` keeps that safe.
- `/health` returns 503 if the last success is older than 30 minutes. Optional `ALERT_WEBHOOK_URL` is POSTed in that case.
- Caps: 40 new messages per mailbox per run; leftovers stay unseen until the next cron because the cursor does not advance while a batch is capped.

## Optional backfill (secondary)

Not required for go-forward sync. Dry-run by default:

```bash
cd workers/dpc-crm-email
# export the same secrets the worker uses
export GOOGLE_SERVICE_ACCOUNT_JSON="$(cat /path/to/key.json)"
export DPC_LOG_WRITE_TOKEN="…"
node scripts/backfill.mjs --since 2026-12-01 --mailbox emery@dangerouspretzel.com --limit 200
```

Live backfill writes only if `LOG_ONLY=false` and `CRM_WRITES_ENABLED=true`. Prefer leaving those off and reading the printed actions.

## Alternative: per-user OAuth refresh tokens

Use this only if domain-wide delegation is blocked.

1. In the same GCP project, configure the OAuth consent screen (Internal).
2. Create an OAuth client of type **Desktop** or **Web**. Note client ID and secret.
3. For **each** mailbox, complete an installed-app / offline consent flow with scope `https://www.googleapis.com/auth/gmail.readonly` and `access_type=offline`, `prompt=consent`. Save the refresh token.
4. Do **not** set `GOOGLE_SERVICE_ACCOUNT_JSON`. Instead:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GMAIL_REFRESH_TOKEN_EMERY
npx wrangler secret put GMAIL_REFRESH_TOKEN_DREW
```

Refresh tokens can be revoked if the user changes password or an admin resets the grant. Domain-wide delegation avoids that.

## CRM UI

After merge, Sales CRM v1.11 shows auto-logged email with an **auto** badge, Inbound/Outbound, subject, snippet, and an **Open in Gmail** link. Older comms that only have `summary` still render as before.
