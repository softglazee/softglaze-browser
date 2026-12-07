# Affiliate program: server API and rules

Code: `src/affiliate/` (engine), `src/routes/affiliatePublic.js` (public), `src/routes/accountApi.js` (signed-in customer),
`src/admin/routes/affiliates.js` (admin). Schema: eight models at the end of `prisma/schema.prisma`, migration
`20261209120000_affiliate_program` (plain SQL, runs on MySQL 8 and MariaDB 12; `test/migrations.test.js` guards it).
Settings: section `affiliate` (`GET/PATCH /v1/admin/settings`).

**Money is integer cents** everywhere (fields end in `Cents`; the one exception is `GET /v1/aff/program`, which also
gives dollar values for the website). Rates are basis points (2000 = 20%). All times are UTC ISO 8601.
Errors are `{ error, message, fields? }` like the rest of the API.

## Rules
- Attribution: last click within `cookieDays` (60). `ref` is `CODE` or `CODE.clickId` (the website cookie `sg_ref`).
  Only the account a sign-up creates is attributed (`Referral` is unique per customer and never changed); a customer
  who already paid, an unknown / pending / suspended code, a click older than `cookieDays` are ignored, and sign-up
  never fails because of a ref.
- Self-referral: the affiliate's own customer, the same email, or a computer the affiliate used (same install, same
  machine id or machine hash) is stored as a `blocked` referral with a `self_referral` flag (high) and never earns. The
  same non-free-mail email domain is flagged `same_email_domain` (medium): commissions wait while a flag is open.
- Commission: 20% (or the affiliate's `rateBps`), rounded down, of every paid payment of a referred customer for the
  customer's lifetime; US$500 flat for a source-licence sale (payment plan key in `affiliate.sourceLicencePlanKeys`, or
  `sourceLicence: true` on the admin manual payment, which tags the note `[source-licence]`). No commission for a
  trial, the Free plan, a zero payment, the Microsoft Store (decision D9 open), a non-USD payment (flagged
  `non_usd_payment` for the admin), a blocked referral, a not-approved affiliate. One commission per money event:
  `sourceKey` is `payment:<id>`, `stripe-invoice:<id>` or `safepay-invoice:<event id>`.
- Money events hooked: every gateway checkout payment (`licensing.claimPendingPayment`), admin manual payments, Stripe
  `invoice.paid` with `billing_reason = subscription_cycle` (renewals), Safepay subscription renewals. A cron
  reconcile creates any commission a hook missed (payments of the last 45 days).
- States: `pending` (hold, `approveAt = paidAt + holdDays`) -> `approved` (cron or admin) -> `paid` (payout marked
  paid); `reversed` when the payment is refunded or charged back before payout. A commission already paid out is taken
  back by a negative `adjustment` commission that nets off the next payout. Every change keeps who and when.
- Payouts: minimum `minPayoutCents` (5000) of approved commissions, one open payout (`requested` or `queued`) per
  affiliate, destination sealed with the master key and copied into the payout, shown masked. A payout method change
  holds payouts for 48 hours. Methods: `usdt_trc20`, `usdt_bep20`, `bybit_uid`, `binance_pay`, `payoneer`.

## Public (no auth, CORS `*`, per-IP limits)
| Call | Answer |
|---|---|
| `GET /v1/aff/program` | `{ enabled, rate, rateBps, sourceLicenceFlat, sourceLicenceFlatCents, cookieDays, holdDays, minPayout, minPayoutCents, payoutMethods, currency }` |
| `POST /v1/aff/click { code, page?, referrer? }` | `{ ok, clickId }`, `404 unknown_code` (unknown or not approved) |
| `POST /v1/aff/download { code, clickId? }` | `{ ok }`, `404 unknown_code` |

Limits: `AFF_CLICK_RATE_PER_MIN` (60, click and download together), `AFF_READ_RATE_PER_MIN` (120).

## Account (Bearer web or phone session; CORS = `WEB_APP_ORIGINS`)
| Call | Answer |
|---|---|
| `GET /v1/account/affiliate` | `{ status: none\|pending\|approved\|rejected\|suspended, code, link, rate, stats: { clicks, downloads, signups, paidReferrals }, balances: { pending, approved, inPayout, paid }, payoutMethod: { type, masked } \| null, nextPayoutDate, decisionNote }`; `none` adds `program` |
| `POST /v1/account/affiliate/apply { code?, website?, channels?, audience?, howPromote, agreeTerms: true }` | `201 { ok, status: 'pending', code }`; `400 validation_failed`, `409 code_taken \| already_applied \| application_rejected \| application_suspended`, `403 program_closed` (limit `AFF_APPLY_RATE_PER_HOUR`, 10) |
| `GET .../referrals?page=` | `{ items: [{ email (masked), plan, status: signed_up\|trial\|paid\|refunded\|not_eligible, firstPaidAt, signedUpAt }], total, page, pageSize }` |
| `GET .../commissions?page=` | `{ items: [{ id, kind, state, amountCents, currency, createdAt, approveAt, approvedAt, reversedAt, paid }], ... }` |
| `GET .../payouts` | `{ items: [{ id, status, method, destination (masked), amountCents, urgent, batchKey, requestedAt, paidAt, reference, createdAt }] }` |
| `PUT .../payout-method { type, details }` | `{ payoutMethod: { type, masked } }`; `400 validation_failed` |
| `POST .../payout-request { urgent? }` | `201 { payout }`; `409 below_minimum \| no_payout_method \| method_recently_changed \| open_payout` |
| `GET .../statement.csv?from=&to=` | CSV (needs the Bearer header, so fetch it from script) |

## Sign-up paths that take `ref`
- Desktop app: `POST /auth/exchange { ..., ref }`, `POST /auth/email/verify { ..., ref }`, `POST /v1/account/verify/check { ..., ref }`.
- Browser sign-in (web and phone clients): `GET /v1/web/auth/authorize?...&ref=CODE` (also `/v1/mobile/auth/authorize`,
  `GET /auth/start`): kept on the AuthState and applied at `POST /v1/web/auth/token`. `POST /v1/web/auth/email/verify { ..., ref }`
  and `POST /v1/web/auth/token { ..., ref }` also accept it (the body wins).

## Admin (`/v1/admin/affiliates`, key scope `admin`, every change audited)
`GET /overview`, `GET /` (`status`, `q`), `GET /:id`, `POST /:id/approve {rateBps?}`, `/reject {reason}`, `/suspend {reason}`,
`/reinstate`, `PATCH /:id {code?, rateBps?, adminNote?, force?}` (the code can be edited once, then `force: true`),
`GET /referrals`, `POST /referrals/:id/block {reason}` / `/unblock`,
`GET /commissions`, `POST /commissions/:id/approve`, `/commissions/:id/reverse {reason}`, `POST /commissions/adjust {affiliateId, amountCents, note, kind?, approveNow?}`,
`GET /payouts`, `POST /payouts/batch {dryRun?}`, `GET /payouts/export.csv` (real destinations, audited), `GET /payouts/:id`,
`GET /payouts/:id/destination` (audited), `POST /payouts/:id/mark-paid {reference, note?}`, `POST /payouts/:id/cancel {reason?}`,
`GET /flags`, `POST /flags {affiliateId, note}`, `POST /flags/:id/resolve {status: dismissed\|actioned, note?}`,
`GET /exports/affiliates.csv | referrals.csv | commissions.csv | payouts.csv`.
Manual payments (`POST /v1/admin/payments`) take `sourceLicence: true` and answer `affiliateCommission` when one was made.

## Emails (templates `affiliate_*`, English and Spanish, other languages fall back to English; editable in the admin)
`affiliate_received`, `affiliate_approved`, `affiliate_rejected`, `affiliate_new_referral`, `affiliate_commission_approved`,
`affiliate_payout_sent`. The team gets a plain note at `settings.email.supportEmail` for each application.

## Deploy
1. Back up the database, then `prisma migrate deploy` (one new migration, additive). The old build keeps running on it.
2. Env: `WEB_APP_ORIGINS` must include `https://browser.softglaze.com` (account endpoints and the web sign-in redirect
   `https://browser.softglaze.com/auth/callback`); optional `AFFILIATE_LINK_BASE` (default `https://browser.softglaze.com/`),
   `AFFILIATE_PORTAL_URL` (default `https://browser.softglaze.com/affiliate`), `ACCOUNT_TENANT_ID` if there is more than one active tenant.
3. The existing 15 minute cron job (`scripts/run-cron.js`) now also creates missed commissions and approves them after the hold.
4. Pay payouts by hand from `GET /payouts/export.csv`, then `mark-paid` with the transaction hash or Payoneer reference.
