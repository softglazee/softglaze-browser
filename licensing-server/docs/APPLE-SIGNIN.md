# Apple sign-in ("Continue with Apple")

Works like the other buttons: every app (desktop on Windows, Mac and Linux, phone, web) sends the browser to this server, the
server sends it to Apple, Apple answers to **one** callback on this server, and the app gets a one-time code only it can trade.
Without the four values of section 3 no app shows the button and nothing else changes.

Code: `src/auth/providers/apple.js`. Tests: `test/appleSignIn.test.js`. The owner's steps: section 2 to 5.

## 1. What the server does (Apple's pages checked 31 December 2026)

| Step | Call |
|---|---|
| Authorize | `https://appleid.apple.com/auth/authorize?response_type=code&response_mode=form_post&client_id&redirect_uri&state&scope=name%20email&nonce` |
| Callback | `POST https://api.softglaze.com/auth/callback/apple` (form: `code`, `state`, the first time also `user`; or `error=user_cancelled_authorize`) |
| Token | `POST https://appleid.apple.com/auth/token` with a client secret made for each call (ES256 JWT, 5 minutes) |
| ID token | signature against `https://appleid.apple.com/auth/keys`; `iss`, `aud`, `exp`, `iat`, and our nonce, which must be there |

* **PKCE:** not in Apple's documentation, so not sent. The code is protected by the client secret, the one-time state, the nonce
  and the browser cookie. The app's own PKCE with this server is unchanged.
* **The callback is a POST from Apple's site.** Browsers leave `SameSite=Lax` cookies out of such a POST, so this provider's
  nonce cookie is `SameSite=None; Secure` (all others stay Lax). A forged post is still refused: the cookie for a state exists
  only in the browser that started that sign-in, and its value is compared with the stored hash before Apple is asked.
  The other way, a 303 to a GET, would put the code in an address and need a place to keep the name before anything is checked.
* **Name:** Apple gives it only the first time, through the browser and not signed. It is cleaned and used as the display name of
  an account that has none. If that first sign-in does not finish, the name is lost; the account works without it.
* **Email:** only from the signed ID token and only when Apple says it is verified. The hidden addresses (`privaterelay.appleid.com`,
  new ones `private.icloud.com`) are normal addresses here. Someone who hides the address while already having a SoftGlaze
  account with the real one gets a second account, because nothing links the two.
* **Stored:** an `Identity` with Apple's stable id and the email. Apple's tokens are used once and dropped.
* **Free trial:** one per PC, one per email address, two per network in 30 days. A hidden address is a new address, but the PC and
  the network still refuse a second trial (tested).
* **Not built:** Apple's server-to-server notifications (address switched off, consent withdrawn, Apple Account deleted) and token
  revocation. Apple asks for them for apps in the App Store that let people create an account. Needed before such a release.

## 2. In Apple's developer site (the owner, about 15 minutes)

https://developer.apple.com/account > Certificates, Identifiers & Profiles. Role needed: Account Holder or Admin.

**A. The App ID**
1. Identifiers. Look for `com.softglaze.browser`. Not there? Press **+**, App IDs, Continue, App, Continue. Description:
   `SoftGlaze Browser`. Bundle ID: Explicit, `com.softglaze.browser`.
2. Tick **Sign in with Apple**. Press Edit: "Enable as a primary App ID". Leave the notification address empty.
3. Continue, then Register (or Save).

**B. The Services ID**
1. Identifiers, **+**, Services IDs, Continue.
2. Description: `SoftGlaze` (people see this name on Apple's page). Identifier: `com.softglaze.signin`. Continue, Register.
3. Open it again, tick **Sign in with Apple**, press **Configure**.
4. Primary App ID: `SoftGlaze Browser`. Domains and Subdomains: `api.softglaze.com`.
   Return URLs: `https://api.softglaze.com/auth/callback/apple`
5. Next, Done, Continue, Save.

**C. The key**
1. Keys, **+**. Key Name: `SoftGlaze sign in`. Tick **Sign in with Apple**, press Configure, choose `SoftGlaze Browser`, Save.
2. Continue, Register, **Download**. Apple lets you download the `.p8` file only once. Keep it safe, never send it to anyone.
3. Note the **Key ID** (10 characters). The Team ID is at the top right, or under Membership details.
   This is a new key. The keys for signing and notarising the Mac app cannot be used here.

**D. Emails to hidden addresses**
1. Services, "Sign in with Apple for Email Communication", Configure, **+**.
2. Domains: `softglaze.com`. Email addresses: `no-reply@softglaze.com`, `support@softglaze.com`. Next, Register.
3. The table must show that the SPF check passed. Without this step our codes, receipts and offers never reach people who hide their
   address. The server sends from the address in `SMTP_FROM`; if that is not on `softglaze.com`, add its domain too.

### Must an app be in the App Store first?
Apple's pages do not agree. "Configuring your environment for Sign in with Apple" says: "For users to authenticate with your web
service, you must have an existing app in the App Store that uses Sign in with Apple." The account help page "Configure Sign in with
Apple for the web" asks only for "an existing primary iOS, macOS, tvOS, or watchOS App ID enabled for Sign in with Apple", which
step A makes. So it may work at once. If Apple's page shows an error at the first try, the button must wait until an app
with Sign in with Apple is in the App Store: take the values out again (section 5).

## 3. On the server
Copy the key file, then add four lines to `config/.env`. Typed by the owner, never in a chat. They work without a restart.

```bash
D=~/domains/softglaze.com/api/hbuilds/config; ENVF=$D/.env
# first upload the .p8 file as $D/apple-signin.p8 (SFTP), then:
chmod 600 "$D/apple-signin.p8"
cp -p "$ENVF" "$ENVF.bak-$(date -u +%Y%m%dT%H%M%SZ)"
sed -i '/^APPLE_/d' "$ENVF"
read -r -p 'Team ID: ' TID; read -r -p 'Key ID: ' KID
printf '\nAPPLE_SERVICES_ID=com.softglaze.signin\nAPPLE_TEAM_ID=%s\nAPPLE_KEY_ID=%s\nAPPLE_PRIVATE_KEY_FILE=%s\n' "$TID" "$KID" "$D/apple-signin.p8" >> "$ENVF"
chmod 600 "$ENVF"; grep -c '^APPLE_' "$ENVF"   # must print 4
```

| Name | Value |
|---|---|
| `APPLE_SERVICES_ID` | `com.softglaze.signin` (the Services ID, not the App ID) |
| `APPLE_TEAM_ID` | 10 characters |
| `APPLE_KEY_ID` | 10 characters, of the new key |
| `APPLE_PRIVATE_KEY_FILE` | full path of the `.p8` file (or `APPLE_PRIVATE_KEY`: its text on one line, `\n` for the line breaks) |

## 4. Check
1. `https://api.softglaze.com/v1/web/auth/providers` lists `apple`. Not listed: a value is missing, or the log says
   "apple: the private key cannot be read".
2. Sign in once with a real Apple Account in each app that shows the button. A wrong key or Services ID shows only here.
3. Sign in once with "Hide My Email" and ask for an email code to that address: it must arrive.

Released apps that do not know this button (desktop up to 1.0.45, the present web app) do not show it.

## 5. Undo
`sed -i '/^APPLE_/d' "$ENVF"`. The button disappears at once. People who signed up with Apple still get in with "Continue with email"
and the address of their account. Then revoke the key in Apple's site (Keys, the key, Revoke) and delete the `.p8` file.

## 6. Website texts to add before the button goes live
* **Privacy, sign-in part:** Apple in the list of sign-in companies. We receive the name (if the person shares it), the email
  address or Apple's hidden address, and an id from Apple. We store the id and the address, never Apple's password or tokens.
  Link to https://www.apple.com/legal/privacy/.
* **Privacy, emails:** when someone hides their address, our emails go through Apple's relay.
* **Privacy, deleting:** how to delete the SoftGlaze account, and that access can be ended in the Apple Account settings under Sign in
  with Apple.
* **Terms:** Apple where the other sign-in companies are named, if they are.
* **Buttons:** Apple's own logo and wording ("Continue with Apple"), as large as the other buttons (Apple's design guidelines).
