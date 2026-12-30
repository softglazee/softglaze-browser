# Cloud phones (phase 0)

The person's own phones at a phone provider, in the app: list, start, stop, screen, proxy, link to a profile. Off in every normal
build. Provider facts below were read in the official docs on 31 Dec 2026; none of it has been tried with a real account yet.

## Where things are

| Part | File |
|---|---|
| Switch (`CLOUD_PHONES_FOR_ALL = false`) | `src/main/cloudPhones/flag.js` |
| Rules, stored value, who may do what | `src/main/cloudPhones/service.js` |
| Requests: own host only, time limit, 60 a minute, no redirects | `src/main/cloudPhones/http.js` |
| Providers | `src/main/cloudPhones/providers/geelark.js`, `vmos.js` |
| Screen window | `src/main/cloudPhones/screenWindow.js` |
| Channel `cloud-phones:call` `{ op, args }` | `src/main/cloudPhones/register.js` |
| Page and texts | `src/renderer/pages/CloudPhonesPage.jsx`, `i18n/locales/{en,es}/cloudPhones.json` |
| Tests with local copies of both APIs | `test/cloudPhones.test.js` |

The page is called "Cloud phones" because "Phones" already means the paired companion phones (`src/main/mobile`).

- **Who sees it:** the certified owner (owner.cert) only. Main refuses every request from others while the switch is off.
- **Keys:** the customer's own, sealed by `secretStore` (no OS key, no saving), used in main only, never returned or logged.
- **Roles:** Owner and Admin (`settings.manage`) manage keys, links and proxies and see all phones. Others see and use only phones
  linked to a profile they can open.
- **Money:** no request creates, buys, renews or deletes a phone. Opening a screen never starts a phone that is off.
- **Screen:** sandboxed window, no node, no preload, session gone when it closes, provider hosts only, no pop-ups or downloads, no
  microphone, camera or location. Screen addresses stay in memory in main for at most 6 hours.
- **Texts:** no promise about detection or bans.

To turn it on for everybody: set the switch to true, translate the other 16 languages, and decide on a "Visible features" switch for members.

## GeeLark OpenAPI

Source: github.com/GeeLark/geelark-openapi (`docs/en`), geelark.com/terms-of-service.

- `https://openapi.geelark.com`, POST + JSON. Token mode: `Authorization: Bearer <token>` and `traceId` (new UUID v4 each time). The
  token is in the GeeLark app: GeeHub > API. Paid plans only (40011).
- Answer `{ traceId, code, msg, data }`, 0 = fine, 40006 = part of a batch failed (`failDetails`).
- Limits: 200 a minute, 24,000 an hour; past the hourly limit the API is locked for 2 hours (40014).
- List `/open/v1/phone/list` (`page`, `pageSize` up to 100). Status 0 started, 1 starting, 2 off, 3 expired. `chargeMode` 0 minute, 1 month.
- Start `/open/v1/phone/start` (`ids`). **It answers a screen address**: `successDetails[].url`, "can be opened and visit cloud phone
  via Browser directly", on `*.geelark.com`. We ask again for a running phone when we have no address: the docs do not say what that does.
- Stop `/open/v1/phone/stop`. Proxy `/open/v1/phone/detail/update` with `proxyConfig` (typeId 1 socks5, 2 http, 3 https, -1 none);
  not while the phone is starting.
- Terms: customers may use the API with their own tools. 5.4.2 forbids selling, reselling, sublicensing or making the service available
  **without GeeLark's prior written consent** (matters for phase 1, not for a customer's own key).

## VMOS Cloud OpenAPI

Source: cloud.vmoscloud.com/vmoscloud/doc/en.

- `https://api.vmoscloud.com/vcpcloud/api/padApi/...`, POST + JSON, `code` 200 = fine.
- Signature V2: `X-Access-Key`, `X-Timestamp` (unix seconds, 5 minutes play), `X-Sign` = sha256 hex of secret key + timestamp + path + body.
  Keys: Developer > API; an IP allow list there gives 1116.
- List `userPadList` (`rows` up to 500). `cvmStatus` 100 = normal.
- Power: only "timing" phones (paid by the minute), `timingPadOn` / `timingPadOff` (`isBackUp: 1` keeps the data; 0 deletes it for good).
  Phones rented by the day or month are always on. The list does not say which kind a phone is, and no error code is named for the wrong
  kind: we read 1001 and 120007 as "always on". **To check with a real account.**
- Proxy `setProxy` (`proxyName` socks5 or http-relay).
- Screen: no address. It needs their web SDK (`armcloud-rtc`) with a token from `stsTokenByPadCode`. Not built: the page opens their website.

## DuoPlus

Its public API reference lists the categories; the sign-in part was not clear without an account. Not built.

## Not in the code, notes only

Buying phones inside SoftGlaze needs a reseller agreement and a server that holds our key. See
`I:/reports/cloud-phones-2026-12-15/PHASE-1-RESELLING.md`.
