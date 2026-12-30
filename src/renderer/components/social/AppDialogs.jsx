import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import PlatformBadge from './PlatformBadge.jsx';
import { dangerStyle, fieldCls, labelCls, primaryBtn, secondaryBtn } from './ui.js';

// Two windows of the separate app. A person there is a name; the row behind it is the same as a profile of the browser.
export function AddPersonDialog({ onClose, onAdded }) {
  const { t } = useTranslation('socialDash');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function add(e) { e.preventDefault(); if (!name.trim()) return; setBusy(true); setErr(''); try { onAdded((await softglazeApi.profiles.create({ title: name.trim() })).id); } catch (x) { setErr(x.message); setBusy(false); } }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={t('app.addPerson')} className="max-w-md">
        <form onSubmit={add}><DialogHeader><DialogTitle>{t('app.addPerson')}</DialogTitle></DialogHeader>
          <DialogBody><label className={labelCls} htmlFor="new-person">{t('app.personName')}</label><input id="new-person" autoFocus required maxLength={60} className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} />{err && <p role="alert" className="mt-2 text-[12.5px]" style={dangerStyle}>{err}</p>}</DialogBody>
          <DialogFooter><button type="button" className={secondaryBtn} disabled={busy} onClick={onClose}>{t('people.cancel')}</button><button type="submit" className={primaryBtn} disabled={busy || !name.trim()}>{t('app.addPerson')}</button></DialogFooter></form>
      </DialogContent>
    </Dialog>
  );
}

// The normal web browser may be signed in to another account than the person meant, so the name is shown before moving on.
export function RightAccountDialog({ account, name, onKeep, onWrong }) {
  const { t } = useTranslation('socialDash');
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onKeep(); }}>
      <DialogContent title={t('app.rightTitle')} className="max-w-md">
        <DialogHeader><DialogTitle>{t('app.rightTitle')}</DialogTitle><DialogDescription>{t('app.rightBody', { account: account.handle || account.displayName || PLATFORM_NAMES[account.platform], name })}</DialogDescription></DialogHeader>
        <DialogBody><p className="flex items-center gap-3 text-[15px] font-semibold text-foreground"><PlatformBadge platform={account.platform} size="md" /><span className="[overflow-wrap:anywhere]">{account.handle || account.displayName}</span></p></DialogBody>
        <DialogFooter><button type="button" className={secondaryBtn} onClick={onWrong}>{t('app.wrong')}</button><button type="button" className={primaryBtn} onClick={onKeep}>{t('app.keep')}</button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
