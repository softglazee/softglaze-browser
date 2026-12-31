import { useEffect, useRef, useState } from 'react';
import { softglazeApi } from '@/lib/softglazeApi.js';

const POLL_MS = 6000;

// The add-on payment flow, shared by every place that sells an add-on (the Add-ons page): the automated payment
// methods the licensing server has switched on, the checkout (opens the provider page) and the lease polling that
// follows until the new add-on shows in the signed licence. One purchase runs at a time.
// The purchase is saved on the SoftGlaze account: when the server asks for a sign-in first, `signIn` holds what to do after
// it, and signedIn() does it. move() is "Use it in both apps" for a purchase made before that.
// -> { methods, method, setMethod, buy(addonKey), busyKey, waiting, done, needsPlan, err, stopWaiting, dismiss,
//      canMove, move, moving, moved, signIn, signedIn, cancelSignIn }
export function useAddonPurchase({ canBuy, onChanged, errText }) {
  const [methods, setMethods] = useState([]);
  const [method, setMethod] = useState('');
  const [busyKey, setBusyKey] = useState(null);
  const [waiting, setWaiting] = useState(null); // { url, key } while the payment is open
  const [done, setDone] = useState(false);
  const [needsPlan, setNeedsPlan] = useState(false);
  const [err, setErr] = useState('');
  const [canMove, setCanMove] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState(false);
  const [signIn, setSignIn] = useState(null); // { key } to buy after the sign-in, { move: true } to move
  const poll = useRef(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; if (poll.current) clearInterval(poll.current); }, []);

  useEffect(() => {
    if (!canBuy) return;
    softglazeApi.social.addonMethods().then((r) => {
      if (!live.current) return;
      const list = (r && r.methods) || [];
      setMethods(list);
      setCanMove(Boolean(r && r.canMove));
      setMethod((m) => m || (list[0] ? list[0].id : ''));
    }).catch(() => {});
  }, [canBuy]);

  function stopWaiting() { if (poll.current) { clearInterval(poll.current); poll.current = null; } setWaiting(null); }
  function dismiss() { setDone(false); setErr(''); setNeedsPlan(false); setMoved(false); setSignIn(null); }

  async function buy(addonKey) {
    if (!addonKey || waiting) return;
    dismiss(); setBusyKey(addonKey);
    try {
      const c = await softglazeApi.social.addonBuy({ addonKey, provider: method });
      setWaiting({ url: c.url, key: addonKey });
      try { window.open(c.url, '_blank'); } catch (_) { /* the link in the banner works */ }
      if (poll.current) clearInterval(poll.current);
      poll.current = setInterval(async () => {
        try {
          const r = await softglazeApi.social.addonPoll({ before: c.before || null });
          if (r && r.paid && live.current) {
            clearInterval(poll.current); poll.current = null;
            setWaiting(null); setDone(true);
            onChanged();
          }
        } catch (_) { /* keep waiting */ }
      }, POLL_MS);
    } catch (e) {
      if (e && e.code === 'paid_plan_required') setNeedsPlan(true); else if (e && e.code === 'SOCIAL_SIGN_IN') setSignIn({ key: addonKey }); else setErr(errText(e));
    } finally { if (live.current) setBusyKey(null); }
  }

  async function move() {
    dismiss(); setMoving(true);
    try {
      await softglazeApi.social.addonMove();
      if (!live.current) return;
      setCanMove(false); setMoved(true); onChanged();
    } catch (e) {
      if (!live.current) return;
      if (e && e.code === 'SOCIAL_SIGN_IN') setSignIn({ move: true }); else { if (e && e.code === 'SOCIAL_UNAVAILABLE') setCanMove(false); setErr(errText(e)); }
    } finally { if (live.current) setMoving(false); }
  }
  function signedIn() { const next = signIn; setSignIn(null); if (next && next.move) move(); else if (next) buy(next.key); }

  return {
    methods, method, setMethod, buy, busyKey, waiting, done, needsPlan, err, stopWaiting, dismiss,
    canMove, move, moving, moved, signIn, signedIn, cancelSignIn: () => setSignIn(null)
  };
}
