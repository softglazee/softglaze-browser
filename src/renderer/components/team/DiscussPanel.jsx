import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { MessagesSquare, X, Pencil, Check, Lock } from 'lucide-react';
import Button from '@/components/ui/Button.jsx';
import { teamCall, useTeamEvents, useTeamSummary, useThreadCounts } from '@/lib/useTeam.js';
import { teamErrorText } from '@/lib/teamUi.mjs';
import { useCurrentMember } from '@/lib/usePermissions.js';
import { featureVisible } from '@/lib/memberPermissions.mjs';
import Composer from './Composer.jsx';
import { MessageList } from './parts.jsx';
import { NewTask, TaskRow } from './TaskParts.jsx';

// The Discuss panel for one profile, proxy, group or macro: the pinned note (a profile's notes field),
// tasks on it, and its thread. Opens from a row button or from the item's editor.
export function DiscussPanel({ type, id, open, onOpenChange }) {
  const { t } = useTranslation('team');
  const [data, setData] = useState(null);
  const [people, setPeople] = useState([]);
  const [err, setErr] = useState('');
  const [noteDraft, setNoteDraft] = useState(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const sum = useTeamSummary(open);
  const me = useCurrentMember();

  const load = useCallback(async () => {
    try {
      const [d, p] = await Promise.all([teamCall('thread', { subjectType: type, subjectId: id }), teamCall('directory', {})]);
      setData(d); setPeople(p); setErr('');
    } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); }
  }, [type, id, t]);
  useEffect(() => { if (open) { setData(null); setErr(''); load(); } }, [open, load]);
  useTeamEvents(useCallback(() => { if (open) load(); }, [open, load]));

  const actions = {
    edit: async (mid, body) => { await teamCall('edit', { id: mid, body }); await load(); },
    remove: async (mid) => { await teamCall('delete', { id: mid }); await load(); },
    hide: async (mid, hidden) => { await teamCall('hide', { id: mid, hidden }); await load(); },
    refresh: load
  };
  const meRow = people.find((p) => p.me) || null;
  async function saveNote() {
    setNoteBusy(true);
    try { await teamCall('note-set', { subjectId: id, text: noteDraft, secrets: 'mask' }); setNoteDraft(null); await load(); } catch (e) { setErr(teamErrorText(e, (k, o) => t(k, o))); } finally { setNoteBusy(false); }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]" />
        <DialogPrimitive.Content aria-describedby={undefined} className="fixed inset-y-0 inset-e-0 z-50 flex w-full max-w-[34rem] flex-col border-s border-border bg-card shadow-2xl focus:outline-none">
          <header className="flex items-start gap-3 border-b border-border p-4">
            <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary"><MessagesSquare className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="text-base font-semibold text-foreground">{t('thread.title')}</DialogPrimitive.Title>
              <p className="truncate text-[12.5px] text-muted-foreground">{data ? `${t(`thread.types.${type}`)}: ${data.subject.title}` : t('thread.about', { type: t(`thread.types.${type}`) })}</p>
            </div>
            <DialogPrimitive.Close className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label={t('common.close')}><X className="h-4 w-4" /></DialogPrimitive.Close>
          </header>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            {err && <p role="alert" className="flex items-start gap-2 rounded-lg border border-border bg-secondary/60 px-3 py-2.5 text-[13px] text-foreground"><Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />{err}</p>}
            {!err && !data && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}
            {data && (
              <>
                {data.pinnedNote && (
                  <section className="rounded-lg border border-border bg-secondary/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('thread.pinnedNote')}</h3>
                      {data.pinnedNote.canEdit && noteDraft === null && <button type="button" onClick={() => setNoteDraft(data.pinnedNote.text)} className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"><Pencil className="h-3 w-3" aria-hidden="true" />{t('thread.editNote')}</button>}
                    </div>
                    {noteDraft === null
                      ? <p className="mt-1 whitespace-pre-wrap text-[13.5px] text-foreground [overflow-wrap:anywhere]">{data.pinnedNote.text || <span className="text-muted-foreground">{t('thread.emptyNote')}</span>}</p>
                      : <div className="mt-1 space-y-2"><textarea value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} rows={4} className="w-full rounded-md border border-border bg-input-background px-3 py-2 text-[13.5px] focus:border-primary focus:outline-none" />
                        <div className="flex gap-2"><Button size="sm" isLoading={noteBusy} onClick={saveNote}><Check className="h-3.5 w-3.5" />{t('thread.saveNote')}</Button><Button size="sm" variant="ghost" onClick={() => setNoteDraft(null)}>{t('common.cancel')}</Button></div></div>}
                    <p className="mt-1 text-[11px] text-muted-foreground">{t('thread.pinnedNoteHint')}</p>
                  </section>
                )}
                <section>
                  <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('thread.openTasks')}</h3>
                  <ul className="mb-2 space-y-1.5">{data.tasks.map((k) => <TaskRow key={k.id} task={k} showSubject={false} onChange={load} canDelete={Boolean(sum && sum.canModerate) || (meRow && k.createdBy && k.createdBy.id === meRow.id)} />)}</ul>
                  <NewTask subject={{ subjectType: type, subjectId: id }} people={people} me={meRow} canAssign={Boolean(sum && sum.canAssign)} onCreated={load} />
                </section>
                <section>
                  <MessageList messages={data.messages} actions={actions} moderator={Boolean(sum && sum.canModerate)} empty={t('thread.empty')} hasMore={data.hasMore} scrollKey={id} onLoadOlder={async () => {
                    const first = data.messages[0]; if (!first || !data.conversation) return;
                    const older = await teamCall('messages', { conversationId: data.conversation.id, beforeId: first.id });
                    setData({ ...data, messages: [...older.messages, ...data.messages], hasMore: older.hasMore });
                  }} />
                </section>
              </>
            )}
          </div>
          {data && me !== undefined && (
            <footer className="border-t border-border p-3">
              <Composer target={{ subjectType: type, subjectId: id }} people={people} placeholder={t('composer.placeholderThread', { type: t(`thread.types.${type}`) })} onSent={load} />
            </footer>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// The row button: opens the Discuss panel and shows how many comments the item has. Hidden when Team Hub
// is off for this member, on a one-seat plan, or while it cannot be used.
export default function DiscussButton({ type, id, className = '', variant = 'icon' }) {
  const { t } = useTranslation('team');
  const me = useCurrentMember();
  const on = me !== undefined && featureVisible(me, 'team');
  const sum = useTeamSummary(on);
  const ready = on && sum && sum.state === 'ok';
  const counts = useThreadCounts(type, Boolean(ready));
  const [open, setOpen] = useState(false);
  if (!ready) return null;
  const c = counts[id] || { comments: 0, openTasks: 0 };
  const label = c.comments ? t('thread.buttonCount', { count: c.comments }) : t('thread.button');
  return (
    <>
      <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(true); }} title={label} aria-label={label} className={`relative inline-flex items-center gap-1.5 rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground ${variant === 'icon' ? 'p-1.5' : 'px-3 py-2 text-sm border border-border'} ${className}`}>
        <MessagesSquare className="h-4 w-4" aria-hidden="true" />
        {variant !== 'icon' && <span>{t('thread.button')}</span>}
        {c.comments > 0 && <span className="min-w-[1.1rem] rounded-full bg-primary px-1 text-center text-[10px] font-bold leading-[1.1rem] text-primary-foreground">{c.comments > 99 ? '99+' : c.comments}</span>}
      </button>
      {open && <DiscussPanel type={type} id={id} open={open} onOpenChange={setOpen} />}
    </>
  );
}
