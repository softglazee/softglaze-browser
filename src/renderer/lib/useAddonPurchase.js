import { useEffect, useRef, useState } from 'react';
import { softglazeApi } from '@/lib/softglazeApi.js';

const POLL_MS = 6000;

// The add-on payment flow, shared by every place that sells an add-on (the Add-ons page): the automated payment
// methods the licensing server has switched on, the checkout (opens the provider page) and the lease polling that
// follows until the new add-on shows in the signed licence. One purchase runs at a time.
// -> { methods, method, setMethod, buy(addonKey), busyKey, waiting, done, needsPlan, err, stopWaiting, dismiss }
export function useAddonPurchase({ canBuy, onChanged, errText }) {
  const [methods, setMethods] = useState([]);
  const [method, setMethod] = useState('');
  const [busyKey, setBusyKey] = useState(null);
  const [waiting, setWaiting] = useState(null); // { url, key } while the payment is open
  const [done, setDone] = useState(false);
  const [needsPlan, setNeedsPlan] = useState(false);
  const [err, setErr] = useState('');
  const poll = useRef(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; if (poll.current) clearInterval(poll.current); }, []);

  useEffect(() => {
    if (!canBuy) return;
    softglazeApi.social.addonMethods().then((r) => {
      if (!live.current) return;
      const list = (r && r.methods) || [];
      setMethods(list);
      setMethod((m) => m || (list[0] ? list[0].id : ''));
    }).catch(() => {});
  }, [canBuy]);

  function stopWaiting() { if (poll.current) { clearInterval(poll.current); poll.current = null; } setWaiting(null); }
  function dismiss() { setDone(false); setErr(''); setNeedsPlan(false); }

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
      if (e && e.code === 'paid_plan_required') setNeedsPlan(true); else setErr(errText(e));
    } finally { if (live.current) setBusyKey(null); }
  }

  return { methods, method, setMethod, buy, busyKey, waiting, done, needsPlan, err, stopWaiting, dismiss };
}
