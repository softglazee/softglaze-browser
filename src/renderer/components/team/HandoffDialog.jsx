import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from '@/components/ui/Dialog.jsx';
import Button from '@/components/ui/Button.jsx';
import { teamCall, refreshTeamSummary, useTeamSummary } from '@/lib/useTeam.js';
import { useCurrentMember } from '@/lib/usePermissions.js';
import { featureVisible } from '@/lib/memberPermissions.mjs';
import Composer from './Composer.jsx';
import { MessageItem, PersonName } from './parts.jsx';

// At sign-out: "Leave a handoff note". `onDone` signs out (with or without a note).
export function HandoffCompose({ open, onDone, onCancel }) {
  const { t } = useTranslation('team');
  const [people, setPeople] = useState([]);
  useEffect(() => { if (open) teamCall('directory', {}).then(setPeople).catch(() => {}); }, [open]);
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onCancel(); }}>
      <DialogContent title={t('handoff.leaveTitle')}>
        <DialogHeader><DialogTitle>{t('handoff.leaveTitle')}</DialogTitle><DialogDescription>{t('handoff.leaveBody')}</DialogDescription></DialogHeader>
        <DialogBody>
          <Composer target={{}} kind="handoff" people={people} autoFocus placeholder={t('handoff.placeholder')} submitLabel={t('handoff.send')} onSent={onDone} />
        </DialogBody>
        <DialogFooter><Button variant="ghost" onClick={onDone}>{t('handoff.skip')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// At sign-in: the unread handoff notes left by the people who worked before.
export function HandoffInbound() {
  const { t } = useTranslation('team');
  const me = useCurrentMember();
  const on = me !== undefined && featureVisible(me, 'team');
  const sum = useTeamSummary(on);
  const [notes, setNotes] = useState(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (shown || !sum || sum.state !== 'ok' || !sum.handoff.length) return;
    setShown(true);
    teamCall('handoffs', {}).then((all) => setNotes(all.filter((n) => n.unread))).catch(() => {});
  }, [sum, shown]);
  if (!notes || !notes.length) return null;
  const actions = { edit: async () => {}, remove: async () => {}, hide: async () => {}, refresh: () => {} };
  const close = async () => { const ids = notes.map((n) => n.id); setNotes(null); try { const inbox = await teamCall('inbox', { kind: 'handoff', unreadOnly: true }); await teamCall('inbox-read', { ids: inbox.filter((i) => ids.includes(i.message && i.message.id)).map((i) => i.id) }); } catch (e) { /* the badge stays */ } refreshTeamSummary(); };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent title={t('handoff.readTitle')}>
        <DialogHeader><DialogTitle>{t('handoff.readTitle')}</DialogTitle><DialogDescription>{t('handoff.readBody')}</DialogDescription></DialogHeader>
        <DialogBody className="max-h-[60vh] space-y-3 overflow-y-auto">
          {notes.map((n) => <div key={n.id} className="rounded-lg border border-border bg-secondary/40 p-2"><p className="px-2 pt-1 text-[11.5px] text-muted-foreground">{t('handoff.from', { name: n.author.former ? t('common.former') : n.author.name })}</p><ul><MessageItem m={n} actions={actions} /></ul></div>)}
        </DialogBody>
        <DialogFooter><Button onClick={close}>{t('handoff.gotIt')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
