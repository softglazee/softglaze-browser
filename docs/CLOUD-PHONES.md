# Cloud phones (phase 0)

The person's own phones at a phone provider, in the app: list, start, stop, screen, proxy, link to a profile. Off in every normal
build. Provider facts below were read in the official docs on 31 Dec 2026; none of it has been tried with a real account yet.

## Where things are

| Part | File |
|---|---|
| Switch (`CLOUD_PHONES_FOR_ALL = false`) | `src/main/cloudPhones/flag.js` |
| Rules, stored value, who may do what | `src/main/cloudPhones/service.js` |
| Requests: own host only, time limit, 60 a minute, no redirects | `src/main/cloudPhones/http.js` |
| Providers | `src/main/cloudPhones/providers/geelark.js`, `vmos.js`, `duoplus.js` |
| Screen window | `src/main/cloudPhones/screenWindow.js` |
| Channel `cloud-phones:call` `{ op, args }` | `src/main/cloudPhones/register.js` |
| Page and texts | `src/renderer/pages/CloudPhonesPage.jsx`, `i18n/locales/{en,es}/cloudPhones.json` |
| Tests with local copies of the APIs | `test/cloudPhones.test.js`, `test/cloudPhonesDuoplus.test.js` |

The page is called "Cloud phones" because "Phones" already means the paired companion phones (`src/main/mobile`).

- **Who sees it:** the certified owner (owner.cert) only. Main refuses every request from others while the switch is off.
- **Keys:** the customer's own, sealed by `secretStore` (no OS key, no saving), used in main only, never returned or logged.
- **Roles:** Owner and Admin (`settings.manage`) manage keys, links and proxies and see all phones. Others see and use only phones
  linked to a profile they can open.
- **Money:** no request creates, buys, renews or deletes a phone. Opening a screen never starts a phone that is off.
- **Screen:** sandboxed window, no node, no preload, no developer tools, session gone when it closes, provider hosts only, no
  pop-ups or downloads, no microphone, camera or location. Screen addresses stay in memory in main for at most 6 hours.
- **Texts:** no promise about detection or bans.

The page's texts exist in all 18 languages.

To turn it on for everybody: set the switch to true and decide on a "Visible features" switch for members.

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
- VMOS support (email from start@vmoscloud.com, 31 Dec 2026, not yet tried with a phone): in `userPadList`, `supplierType` "6" is a
  phone paid by the minute or hour (no `signExpirationTime`, padCode usually `ACN…`); monthly phones have `signExpirationTime`. Used:
  Start and Stop only for "6" (another value shows "Always on"); without the field, their refusal is read as before. They also
  support using the H5 SDK in our app for customers with their own keys.

### VMOS screen in our window: looked at on 31 Dec 2026, not built

Verdict: possible, but not small and not yet shown to be safe, so the page still opens their website.

What it takes:

1. Main asks `stsTokenByPadCode` (`padCode`) for a token that works for that one phone only (not `stsToken`, which their example
   uses and which is not limited to a phone). `clearStsToken` exists to revoke it when the window closes.
2. A local page of ours in the screen window with a small preload that hands it the token and padCode, running
   `ArmcloudEngine` from `armcloud-rtc` with `enableMicrophone: false`, `enableCamera: false` and a random `userId`.
3. A session rule that allows only the SDK's hosts, and a content security policy to match.

The package (npm `armcloud-rtc` 1.7.3, looked at, not installed):

- One file of 1.9 MB (about 500 KB zipped), minified, three builds. No README beyond a link, no licence file, one publisher account.
- `package.json` says ISC, but the file carries Volcengine's RTC engine (`@volcengine/rtc`, BSD-3 on npm) and Tencent's cloud gaming
  SDK (TCGSDK, no notice found). Their licence texts are not in the package: **ask VMOS in writing** for the licence of the whole file.
- Hosts found in it: `openapi.armcloud.net`, `*.volcvideo.com`, `*.volcvideos.com`, `*.bytedance.com`, `*.crtrcloud.com`,
  `cgproxy.cloud-gaming.myqcloud.com`. Several are reporting addresses (`web-log-report`, `metrics-cloud-gaming`), and media goes
  through STUN/TURN servers named at run time. Which of them are needed can only be seen with a real phone.
- It contains `getUserMedia` / `getDisplayMedia` calls; the window would keep refusing both.

Before building: the licence answer, one real VMOS phone (to learn the needed hosts), and the owner's yes to third-party code
that reports to ByteDance and Tencent addresses (or a test showing the reporting hosts can be blocked). Then about: the page and
preload, the token call, the host list, tests, and a note in the privacy text.

## DuoPlus

Source: help.duoplus.net/docs (Introduction, cloud-phone-list, cloud-phone-status, batch-power-on, batch-power-off, proxy-list,
Batch-Add-Proxies, Modify-Proxy, Batch-Modify-Parameters, Enable-or-Disable-Cloud-Phone-Proxy, share, Change-sharing-password,
proxy-init, what-is-temporary-startup-and-subscription-startup), read 31 Dec 2026. First real key 31 Dec 2026: the list, the
status, adding a proxy and giving it to a phone work. Not run yet: a started phone, the screen, stop.

Seen with the real API and not in their docs: a wrong key is HTTP 200 with `code` 160000 (160005 = no key); `fail_reason` says why
("Insufficient balance.", "The cloud phone is not turned on yet"); `proxySwitch` only works while the phone is on;
`proxy/update` sets up the phones that use the proxy again, and until that is done they refuse `cloudPhone/update`; `expired_at` is
Unix seconds; `area` is the country, `region` their data centre. A free phone has 0 startup minutes: Start needs balance.

- `https://openapi.duoplus.net`, POST + JSON, `DuoPlus-API-Key` and `Lang: en`, `code` 200 = fine, 401 = key not accepted. Console:
  Automation > API. **One request a second for each interface**: calls to one interface queue, 1.1 s after the end of the one before.
- List `/api/v1/cloudPhone/list` (`page`, `pagesize` up to 100, filters `image_id`, `share_status`). Status 0 not configured, 1 on,
  2 off, 3 expired, 4 renewal overdue, 10 powering on, 11 configuring, 12 configuration failed.
- Power `cloudPhone/powerOn` / `powerOff` (`image_ids`), answers `success` and `fail` without a reason, so `cloudPhone/status` is
  asked to say why. Stop all sends 20 ids a request.
- Money: "temporary startup" is charged while the phone is on ($0.035 per 5 minutes, $1.19 a day at most, or a plan); "subscription
  startup" has no startup fee. The list does not say which a phone uses (only a list filter does, and "prioritize subscription" can
  still end up temporary), so no billing word is shown per phone. We never call `setStartPhoneMode`.
- Proxy: the phone takes a proxy from DuoPlus's own list. `proxy/list`, then `proxy/update` (an entry named `SoftGlaze …`), or use
  the person's entry with the same host, port and user untouched, or `proxy/add`; then `cloudPhone/update` (`images[].proxy.id`)
  and `proxySwitch` 1. "Set no proxy" is `proxySwitch` 0. Kinds socks5, http, https.
- First set-up: a phone "not configured" (0) or "configuration failed" (12) is not started or changed from here; the page says to
  set it up on their website. `cloudPhone/initProxy` could do it (it needs the Android version and an IP checker): not built.

### Screen: the share link

`cloudPhone/share` answers a link per phone; anybody with link and password can operate the phone. We use it only like this:

- Only on the person's click (with a question first), and only for a phone that is on.
- `share_status` 1, a new random password of 20 letters and digits, `share_auth: []` (no reset, factory reset, parameter edit,
  cloud drive or command line). `password_autofill` is **not** sent: sending it changes the team's own default.
- A phone the person already shares (list filter `share_status: [1]`) is refused, not overwritten.
- `share_status` 2 when the window closes, at Stop, Stop all, Disconnect and at quit (4 s limit). Each share is noted in the settings
  value (`shares`) before the request, so after a crash the next start (or Refresh) switches it off. While that fails, the page says so.
- Link and password stay in main: not sent to the page, not stored, not logged.

What stays open (a real phone must show it):

1. The host of the link (the example hides it). Allowed: `*.duoplus.net`, `*.duoplus.cn`. Another host is refused, sharing goes off
   and the log names the host only.
2. Whether their link already carries `#password=`. Their example does. If not, we add it the same way and the window title shows the
   password, in case their page asks.
3. Whether switching sharing off also ends a session that is already open, or only stops new ones.
4. Whether sharing over the API needs a startup mode (`share_phone_type`, not sent; their default is "prioritize subscription"), and
   whether their page offers Power on to a link holder.
5. Whether a crash or a lost connection leaves sharing on until our next start: yes, by design of their API (no time limit on a share
   is documented).
6. Whether `cloudPhone/update` with a proxy works while the phone is on, and whether `proxy/update` without a changed address is accepted.
7. What they answer when the one-a-second limit is passed, and the time zone of `expired_at`.
8. `Change-sharing-password` (`updateSharePassword`) exists; not needed, a new share sets a new password.

## Not in the code, notes only

Buying phones inside SoftGlaze needs a reseller agreement and a server that holds our key. See
`I:/reports/cloud-phones-2026-12-15/PHASE-1-RESELLING.md`.
