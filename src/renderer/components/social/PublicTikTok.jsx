import { useEffect, useState } from 'react';
import { Loader2, Globe } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';

const fieldCls = 'w-full min-h-10 px-3 rounded-lg border border-border bg-background text-[13px] text-foreground placeholder:text-muted-foreground';
const btn = 'min-h-10 px-3 rounded-lg text-[13px] font-semibold border border-border text-foreground hover:bg-secondary disabled:opacity-50 inline-flex items-center justify-center gap-2';

// Owner build only, like the rest of the owner's own tools: English, not translated. Customers never see it.
export default function PublicTikTok({ accounts, errText }) {
  const [view, setView] = useState(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const run = async (name, payload) => {
    setBusy(name); setErr('');
    try { setView(await softglazeApi.social.publicTikTok(payload)); setKey(''); } catch (e) { setErr(errText(e)); } finally { setBusy(''); }
  };
  useEffect(() => { run('load', { action: 'get' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tiktok = accounts.filter((a) => a.platform === 'tiktok');
  const linked = new Set(((view && view.links) || []).map((l) => l.accountId));
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-4" aria-labelledby="public-tiktok">
      <div className="flex items-start gap-3">
        <Globe className="w-4 h-4 mt-1 text-primary shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id="public-tiktok" className="text-[15px] font-semibold text-foreground">Public TikTok videos</h2>
          <p className="mt-1 text-[12.5px] text-muted-foreground leading-relaxed">Until TikTok approves SoftGlaze, public videos go out through Zernio, a posting service TikTok has approved. The video and its caption are sent to Zernio. Only you see this box.</p>
        </div>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); run('key', { action: 'key', key }); }}>
        <label className="block flex-1 basis-56"><span className="text-[12px] font-semibold text-foreground">Zernio API key</span>
          <input className={fieldCls} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={view && view.hasKey ? 'Saved. Paste a new key to change it.' : ''} /></label>
        <button type="submit" className={btn} disabled={Boolean(busy) || !key.trim()}>{busy === 'key' && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Save key</button>
        {view && view.hasKey && <button type="button" className={btn} disabled={Boolean(busy)} onClick={() => run('remove', { action: 'key', key: '' })}>Remove key</button>}
      </form>
      {view && view.hasKey && (tiktok.length === 0 ? <p className="text-[13px] text-muted-foreground">Connect a TikTok account first.</p> : (
        <ul className="divide-y divide-border">
          {tiktok.map((a) => {
            const name = a.handle || a.displayName || `TikTok ${a.id}`;
            const on = linked.has(a.id);
            const mine = busy === `link${a.id}`;
            return (
              <li key={a.id} className="py-3 flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 basis-40"><span className="block text-[13px] font-semibold text-foreground truncate">{name}</span>
                  <span className="block text-[12px] text-muted-foreground">{mine ? 'Press Allow on the TikTok page in the profile.' : on ? 'Public videos are on' : 'Private videos only'}</span></span>
                {mine ? <button type="button" className={btn} onClick={() => softglazeApi.social.publicTikTok({ action: 'cancel' }).catch(() => {})}><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />Cancel</button>
                  : <button type="button" className={btn} disabled={Boolean(busy)} aria-label={`${on ? 'Turn off' : 'Turn on'} public videos for ${name}`} onClick={() => run(on ? 'off' : `link${a.id}`, { action: on ? 'unlink' : 'link', accountId: a.id })}>{on ? 'Turn off' : 'Turn on'}</button>}
              </li>
            );
          })}
        </ul>
      ))}
      {err && <p role="alert" className="text-[12.5px]" style={{ color: 'var(--destructive)' }}>{err}</p>}
    </section>
  );
}
