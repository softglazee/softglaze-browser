# Social Publisher connect relay (Instagram, TikTok, LinkedIn)

YouTube and X connect straight from the app. Instagram, TikTok and LinkedIn need an HTTPS redirect address and a client
secret that must not ship inside the app, so this server runs the OAuth leg and hands the result to the app once.

## Flow
1. The app starts a loopback listener on `127.0.0.1:<random port>` and calls `POST /v1/social/connect/start` with
   `{ tenantId, installId, installSecret, platform, variant?, codeChallenge, appState, appRedirect }`. The install must hold an
   active Social Publisher add-on (403 `addon_required`). If the platform has no keys here: 503 `platform_not_configured`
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

## Redirect URIs the owner must register
Replace the host with the real `PUBLIC_BASE_URL` (production: `https://api.softglaze.com`).

| Console | Where | Redirect URI |
|---|---|---|
| Meta app, Facebook Login for Business | Facebook Login > Settings > Valid OAuth Redirect URIs | `https://api.softglaze.com/v1/social/callback/instagram` |
| Meta app, Instagram API with Instagram Login | Instagram > API setup with Instagram login > Business login settings > OAuth redirect URIs | `https://api.softglaze.com/v1/social/callback/instagram-login` |
| TikTok for Developers, Login Kit | App > Login Kit > Redirect URI (https, no query or fragment) | `https://api.softglaze.com/v1/social/callback/tiktok` |
| LinkedIn Developer Portal | App > Auth > Authorized redirect URLs for your app | `https://api.softglaze.com/v1/social/callback/linkedin` |

## Environment (config/.env, read live)
| Variable | Purpose |
|---|---|
| `SOCIAL_FACEBOOK_APP_ID`, `SOCIAL_FACEBOOK_APP_SECRET` | Instagram via Facebook Login for Business (default type: Page token, direct upload from the PC) |
| `SOCIAL_INSTAGRAM_APP_ID`, `SOCIAL_INSTAGRAM_APP_SECRET` | Instagram via Instagram Login (the Instagram app id and secret of the Meta app, not the Facebook ones) |
| `SOCIAL_TIKTOK_CLIENT_KEY`, `SOCIAL_TIKTOK_CLIENT_SECRET` | TikTok Login Kit |
| `SOCIAL_LINKEDIN_CLIENT_ID`, `SOCIAL_LINKEDIN_CLIENT_SECRET` | LinkedIn app with "Share on LinkedIn" |
| `SOCIAL_LINKEDIN_ORGS=on` | also asks `w_organization_social r_organization_social r_organization_admin` and lists Company Pages (Community Management API must be approved) |
| `SOCIAL_META_GRAPH_VERSION` (default `v27.0`), `SOCIAL_LINKEDIN_VERSION` (default `202611`) | API versions |
| `PUBLIC_BASE_URL` | the https base of the redirect URIs |

They are separate from the sign-in keys (`FACEBOOK_APP_ID`, `LINKEDIN_CLIENT_ID`, ...); the same Meta app or LinkedIn app can be used by copying its values.

## Platform details (official docs, 15 Dec 2026)
- Instagram, Facebook Login for Business: scopes `instagram_basic, instagram_content_publish, pages_read_engagement, pages_show_list, business_management, instagram_manage_insights`. Code, then short to long-lived user token, then `GET /me/accounts?fields=id,name,access_token,instagram_business_account{...}`; each Page with a linked Instagram account becomes one account with the Page access token (does not expire). The `config_id` / business-integration-system-user token variant is not used.
- Instagram Login: scopes `instagram_business_basic, instagram_business_content_publish, instagram_business_manage_insights`; `api.instagram.com/oauth/access_token`, then `graph.instagram.com/access_token?grant_type=ig_exchange_token` (secret), 60-day token, app renews at 30 days left. Personal accounts are refused (`instagram_not_professional`).
- TikTok: scopes `user.info.basic, video.publish, video.list`; the web flow documents no PKCE, so none is sent (the hex SHA-256 challenge is only for the desktop flow). Access token 2 h, refresh token 180 days and it rotates: the app stores each new one. The username needs `user.info.profile`, which is not requested, so the display name is shown.
- LinkedIn: `openid profile w_member_social`; 60-day access token; refresh tokens exist only for approved partners, otherwise the account shows "Needs reconnect" at expiry.
