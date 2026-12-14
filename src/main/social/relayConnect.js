'use strict';
// One connect through the SoftGlaze connect service: the PKCE verifier and state stay in the app, the platform's own
// Allow page opens inside the person's profile, the server does the code exchange with its secret and the app claims
// the result once through its loopback listener (RFC 8252). Returns the claimed accounts; service.js saves them.
const { returnError } = require('./relayClient');

// deps: relay (relayClient), startLoopback, newPkce, newState, openAuthUrl, setCancel(fn) so the caller can cancel.
async function runRelayConnect({ relay, startLoopback, newPkce, newState, openAuthUrl, setCancel, platform, variant = null, profileId = null }) {
  const { verifier, challenge } = newPkce();
  const appState = newState();
  let loop = null;
  try {
    loop = await startLoopback({ expectState: appState, port: 0, path: '/callback' });
    setCancel(() => loop.close());
    const started = await relay.start({ platform, variant, codeChallenge: challenge, appState, appRedirect: loop.redirectUri });
    await openAuthUrl({ url: started.authUrl, profileId: profileId == null ? null : Number(profileId) });
    const answer = await loop.result;
    if (answer.error) throw returnError(answer.error);
    const claimed = await relay.claim({ handoff: answer.code, codeVerifier: verifier });
    if (!claimed || !Array.isArray(claimed.accounts) || claimed.accounts.length === 0) throw Object.assign(new Error('The platform did not return an account.'), { code: 'SOCIAL_PLATFORM_REFUSED' });
    return { variant: claimed.variant || started.variant || variant, accounts: claimed.accounts };
  } finally {
    if (loop) loop.close();
  }
}

module.exports = { runRelayConnect };
