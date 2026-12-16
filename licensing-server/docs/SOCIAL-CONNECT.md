# Social Publisher connect relay (Instagram, Facebook Pages, TikTok, LinkedIn)

YouTube and X connect straight from the app. Instagram, Facebook Pages, TikTok and LinkedIn need an HTTPS redirect address and a client
secret that must not ship inside the app, so this server runs the OAuth leg and hands the result to the app once.

## Flow
1. The app starts a loopback listener on `127.0.0.1:<random port>` and calls `POST /v1/social/connect/start` with
   `{ tenantId, installId, installSecret, platform, variant?, codeChallenge, appState, appRedirect }`. The install must hold an
   active Social Publisher add-on that unlocks the platform (403 `addon_required` when none, 403 `platform_not_bought` when it
   is another platform's add-on; the all-in-one bundle unlocks all; see ADMIN-API.md "Add-ons in the licence lease"). If the platform has no keys here: 503 `platform_not_configured`
   (the app shows "Not set up yet"). Answer: `{ authUrl, state, variant }`.
2. The app opens `authUrl` inside the person's SoftGlaze profile; the person allows access on the platform's own page.
3. The platform redirects to `PUBLIC_BASE_URL/v1/social/callback/<route>`. The server checks the state, exchanges the code with
   the client secret, seals the result (AES-256-GCM, `MASTER_KEY`) in one `SocialConnect` row and answers a 302 to
   `http://127.0.0.1:<port>/callback?code=<handoff>&state=<app state>` (or `?error=<code>&state=...`).
4. The app calls `POST /v1/social/connect/claim { handoff, codeVerifier, ... }`. The handoff is single use, bound to the install
   and to the app's PKCE challenge, and the row is deleted on claim. Unclaimed rows expire 5 minutes after the callback
   (10 minutes while the person is still on the platform page) and are purged on the next connect. Tokens are not kept anywhere else.
5. Refresh: `POST /v1/social/refresh { platform: tiktok | linkedin, refreshToken }` for the platforms whose refresh needs the
   secret. Instagram renews from the app (`graph.instagram.com/refresh_access_token`, no secret).

Errors the app maps: `access_denied`, `no_instagram_account`, `instagram_not_professional`, `platform_refused`,
`platform_unreachable`, `platform_not_configured`, `invalid_handoff`.

## Owner access (Super Admin)
The source owner's build has no tenant config (so no server address, tenant id or registered install) and needs no add-on.
For the owner the app (src/main/social/relayClient.js) sends, in place of `tenantId, installId, installSecret`:
`{ ownerCert, machineHash }` on `POST /v1/social/connect/start`, `/connect/claim` and `/refresh`. `ownerCert` is the JSON of the
app's `owner.cert` (`{ v: 1, machineId, issuedAt, note, sig }`, Ed25519). The server (src/social/owner.js):
1. verifies `sig` with `OWNER_CERT_PUBLIC_KEY` (default: the same public key as `OWNER_PUBLIC_KEY_PEM` in the app's src/main/ownerCert.js);
2. requires `cert.machineId === machineHash` (`403 owner_cert_invalid` otherwise; a bad certificate never falls back to install credentials);
3. treats the request as the install `owner:<machineHash>` of the **owner tenant** (`OWNER_TENANT_ID`, else `ACCOUNT_TENANT_ID`, else
   the only active tenant; `503 owner_tenant_not_configured` when none can be decided) and skips only the add-on check.
State, the PKCE verifier and the single-use, install-bound handoff are enforced as for any install, and the requests share the
`/v1/social` per-IP rate limit. `GET /v1/social/platforms` with no `tenantId` answers the same booleans (no secrets).

Strength of the proof: `machineHash` is supplied by the client, so the server cannot tell the real machine from a program that knows
the hash. Anyone holding a copy of `owner.cert` together with that machine's hash could use the relay as the owner (the app's own
Super Admin licence exemption has the same limit). Keep `owner.cert` private; if it leaks, set a new `OWNER_CERT_PUBLIC_KEY` and re-sign.

To give the add-on free to staff, testers or partners instead, use the admin grants (`POST /v1/admin/addons/grants`, ADMIN-API.md).

## Redirect URIs the owner must register
Replace the host with the real `PUBLIC_BASE_URL` (production: `https://api.softglaze.com`).

| Console | Where | Redirect URI |
|---|---|---|
| Meta app, Facebook Login for Business | Facebook Login > Settings > Valid OAuth Redirect URIs | `https://api.softglaze.com/v1/social/callback/instagram` |
| Meta app, Facebook Login for Business (Pages) | same screen, a second URI | `https://api.softglaze.com/v1/social/callback/facebook` |
| Meta app, Instagram API with Instagram Login | Instagram > API setup with Instagram login > Business login settings > OAuth redirect URIs | `https://api.softglaze.com/v1/social/callback/instagram-login` |
| TikTok for Developers, Login Kit | App > Login Kit > Redirect URI (https, no query or fragment) | `https://api.softglaze.com/v1/social/callback/tiktok` |
| LinkedIn Developer Portal | App > Auth > Authorized redirect URLs for your app | `https://api.softglaze.com/v1/social/callback/linkedin` |

## Environment (config/.env, read live)
| Variable | Purpose |
|---|---|
| `SOCIAL_FACEBOOK_APP_ID`, `SOCIAL_FACEBOOK_APP_SECRET` | Instagram via Facebook Login for Business (default type: Page token, direct upload from the PC) and Facebook Pages (the same Meta app) |
| `SOCIAL_FACEBOOK_CONFIG_ID` (optional), `SOCIAL_FACEBOOK_PAGES_CONFIG_ID` (optional) | Newer Meta apps only offer "Unified login" (Facebook Login for Business). Make a configuration in the App Dashboard (User access token, Instagram accounts and Pages, the publishing permissions) and set its id: the login dialog then sends `config_id` instead of `scope`. The Pages id defaults to the first one. Not secret. Either token type works for Instagram: a User access token configuration reads the Instagram accounts linked to the person's Pages; a System-user access token configuration (the "Instagram API with Unified Login" template) is recognised by `client_business_id` on `/me` and reads `/me/assigned_instagram_accounts`, and that token publishes (no Page needed). Facebook Pages need a User access token configuration with `pages_show_list`, `pages_manage_posts`, `pages_read_engagement` and `read_insights`. |
| `SOCIAL_INSTAGRAM_APP_ID`, `SOCIAL_INSTAGRAM_APP_SECRET` | Instagram via Instagram Login (the Instagram app id and secret of the Meta app, not the Facebook ones) |
| `SOCIAL_TIKTOK_CLIENT_KEY`, `SOCIAL_TIKTOK_CLIENT_SECRET` | TikTok Login Kit |
| `SOCIAL_LINKEDIN_CLIENT_ID`, `SOCIAL_LINKEDIN_CLIENT_SECRET` | LinkedIn app with "Share on LinkedIn" |
| `SOCIAL_LINKEDIN_ORGS=on` | also asks `w_organization_social r_organization_social r_organization_admin` and lists Company Pages (Community Management API must be approved) |
| `SOCIAL_META_GRAPH_VERSION` (default `v27.0`), `SOCIAL_LINKEDIN_VERSION` (default `202611`) | API versions |
| `PUBLIC_BASE_URL` | the https base of the redirect URIs |

They are separate from the sign-in keys (`FACEBOOK_APP_ID`, `LINKEDIN_CLIENT_ID`, ...); the same Meta app or LinkedIn app can be used by copying its values.

## Platform details (official docs, 15 Dec 2026)
- Facebook Pages (`platform: facebook`, route `/callback/facebook`): scopes `pages_show_list, pages_manage_posts, pages_read_engagement, read_insights` (the documented set for `POST /{page-id}/videos`; `publish_video` is the legacy profile permission and is not asked). Same token exchange as Instagram, then `GET /me/accounts?fields=id,name,username,access_token,tasks,picture`; every Page where the person has the `CREATE_CONTENT` task becomes one account with its Page access token (does not expire). A person without that task on any Page gets `facebook_page_no_rights`, no Page at all `no_facebook_page`. Personal Facebook profiles cannot be posted to through Meta's API and are never read.
- Instagram, Facebook Login for Business: scopes `instagram_basic, instagram_content_publish, pages_read_engagement, pages_show_list, business_management, instagram_manage_insights`. Code, then short to long-lived user token, then `GET /me/accounts?fields=id,name,access_token,instagram_business_account{...}`; each Page with a linked Instagram account becomes one account with the Page access token (does not expire). The `config_id` / business-integration-system-user token variant is not used.
- Instagram Login: scopes `instagram_business_basic, instagram_business_content_publish, instagram_business_manage_insights`; `api.instagram.com/oauth/access_token`, then `graph.instagram.com/access_token?grant_type=ig_exchange_token` (secret), 60-day token, app renews at 30 days left. Personal accounts are refused (`instagram_not_professional`).
- TikTok: scopes `user.info.basic, video.publish, video.list`; the web flow documents no PKCE, so none is sent (the hex SHA-256 challenge is only for the desktop flow). Access token 2 h, refresh token 180 days and it rotates: the app stores each new one. The username needs `user.info.profile`, which is not requested, so the display name is shown.
- LinkedIn: `openid profile w_member_social`; 60-day access token; refresh tokens exist only for approved partners, otherwise the account shows "Needs reconnect" at expiry.

## Temporary video hosting (Instagram Login)
Instagram's publishing API with Instagram Login (graph.instagram.com) only accepts a public `video_url`. The app uploads the file
here, publishes with the returned URL, then deletes it. Code: `src/social/media.js`, routes in `src/routes/social.js`.

| Call | Auth | Result |
|---|---|---|
| `POST /v1/social/media` raw video body (`Content-Type: video/mp4`, `Content-Length` required) | headers `X-SG-Tenant`, `X-SG-Install`, `X-SG-Secret` (an install with an active add-on), or `X-SG-Owner-Cert` (base64url JSON of owner.cert) + `X-SG-Machine` (the owner path, no add-on) | `201 { id, url, size, expiresAt }`; `400/401/403` as the other routes, `403 addon_required`, `411 length_required`, `413 too_large`, `415 unsupported_media`, `429 too_many_files` |
| `GET /v1/social/media/:id` | none: the 128-bit random id is the secret | the file as `video/mp4`, `Range` supported (`206`), `404` once deleted or expired |
| `DELETE /v1/social/media/:id` | same headers as the upload; only the install that uploaded it | `{ deleted }` |

Only MP4/MOV is kept (the `ftyp` box is checked). Files are stored on disk under `SOCIAL_MEDIA_DIR` (default `<tmp>/softglaze-social-media`),
deleted after 24 hours (sweep on every upload and every 15 minutes) and on `DELETE`; abandoned partial uploads go after an hour.

| Variable | Default |
|---|---|
| `SOCIAL_MEDIA_DIR` | `<os tmp>/softglaze-social-media` |
| `SOCIAL_MEDIA_MAX_MB` | `512` |
| `SOCIAL_MEDIA_MAX_FILES` | `5` videos held at once per install |
