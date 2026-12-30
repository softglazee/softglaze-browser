import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, Search } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { PLATFORM_ORDER } from '@/lib/socialUi.mjs';
import MemberAccess from './MemberAccess.jsx';
import PlatformBadge from './PlatformBadge.jsx';
import { dangerStyle, fieldCls, hintCls, labelCls, primaryBtn, secondaryBtn } from './ui.js';

const all = (p) => Object.values(p.byPlatform).flat();

function NameEditor({ info, onDone, t }) {
  const [name, setName] = useState(info.named ? info.title : '');
  const [err, setErr] = useState('');
  async function save(e) { e.preventDefault(); try { await softglazeApi.social.renamePerson({ profileId: info.id, name }); onDone(true); } catch (x) { setErr(x.message); } }
  return (
    <form onSubmit={save} className="rounded-xl border border-border bg-card p-4 space-y-2">
      <label className={labelCls} htmlFor="person-name">{t('people.name')}</label>
      <div className="flex flex-wrap gap-2">
        <input id="person-name" autoFocus maxLength={60} className={`${fieldCls} flex-1 basis-48`} value={name} placeholder={info.profileTitle} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className={primaryBtn}>{t('people.save')}</button><button type="button" className={secondaryBtn} onClick={() => onDone(false)}>{t('people.cancel')}</button>
      </div>
      <p className={hintCls}>{t('people.nameHint')}</p>
      {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
    </form>
  );
}

// Names on one side, the chosen person's accounts on the other. people: groupByProfile(); infos: Map id -> social.listPeople() row;
// members: the team members this person may hand a profile to ([] = no team controls); renderCard(person) draws the accounts.
export default function PeopleView({ people, infos, members, me, canChangeRole = false, canRename, onChanged, renderCard, selectedId, onSelect }) {
  const { t } = useTranslation('socialDash');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState('');
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return !s ? people : people.filter((p) => [p.title, (infos.get(p.profileId) || {}).profileTitle, (infos.get(p.profileId) || {}).memberName, ...all(p).flatMap((a) => [a.handle, a.displayName])].some((v) => String(v || '').toLowerCase().includes(s)));
  }, [people, infos, q]);
  const person = people.find((p) => p.profileId === selectedId) || people[0];
  useEffect(() => { setEditing(false); setErr(''); }, [person && person.profileId]);
  const info = person ? infos.get(person.profileId) : null;

  async function assign(memberId) {
    setErr('');
    try { await softglazeApi.team.reassignProfiles({ profileIds: [person.profileId], memberId: memberId === '' ? null : Number(memberId) }); onChanged(); } catch (e) { setErr(e.message); }
  }

  const detail = person && (
    <div className="space-y-4 min-w-0">
      {info && (canRename || members.length > 0) && (editing ? <NameEditor info={info} t={t} onDone={(ok) => { setEditing(false); if (ok) onChanged(); }} /> : (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          {members.length > 0 && (
            <div className="flex-1 basis-72">
              <label className={labelCls} htmlFor="person-member">{t('people.belongs')}</label>
              <select id="person-member" className={`${fieldCls} sm:max-w-72`} value={info.memberId ?? ''} onChange={(e) => assign(e.target.value)}>
                <option value="">{t('people.nobody')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <p className={`${hintCls} mt-1`}>{t('people.belongsHint')}</p>
            </div>
          )}
          {canRename && info.canEdit && <button type="button" className={`${secondaryBtn} ms-auto`} onClick={() => setEditing(true)}><Pencil className="w-4 h-4" aria-hidden="true" />{t('people.rename')}</button>}
        </div>
      ))}
      {err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
      {renderCard(person)}
      {info && info.memberId != null && <MemberAccess key={info.memberId} member={members.find((m) => m.id === info.memberId)} members={members} me={me} canChangeRole={canChangeRole} onChanged={onChanged} />}
      {info && info.named && <p className={hintCls}>{t('people.profile', { name: info.profileTitle })}</p>}
    </div>
  );
  if (people.length <= 1) return detail || null;
  return (
    <div className="grid gap-5 grid-cols-1 lg:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)] items-start">
      <section className="rounded-xl border border-border bg-card overflow-hidden" aria-labelledby="social-people">
        <div className="p-3 border-b border-border space-y-2">
          <h2 id="social-people" className="px-1 text-[15px] font-semibold text-foreground">{t('people.title')}</h2>
          <label className="relative block"><span className="sr-only">{t('people.search')}</span><Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
            <input type="search" className={`${fieldCls} ps-9`} placeholder={t('people.search')} value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
        <ul className="max-h-64 lg:max-h-[34rem] overflow-y-auto p-1.5">
          {shown.map((p) => {
            const on = p.profileId === person.profileId; const i = infos.get(p.profileId) || {}; const broken = all(p).some((a) => a.status !== 'connected');
            return (
              <li key={p.profileId}>
                <button type="button" aria-current={on ? 'true' : undefined} onClick={() => onSelect(p.profileId)} className={`w-full min-h-12 text-start flex items-center gap-2 rounded-lg px-2.5 py-1.5 ${on ? 'bg-primary/10' : 'hover:bg-secondary/60'}`}>
                  <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-semibold text-foreground" title={p.title}>{p.title}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">{broken ? t('people.fix') : t('people.accounts', { n: p.count })}{members.length > 0 && i.memberName ? ` · ${i.memberName}` : ''}</span></span>
                  {broken && <span className="h-2 w-2 rounded-full shrink-0" style={{ background: 'var(--warning)' }} aria-hidden="true" />}
                  <span className="flex gap-1 shrink-0">{PLATFORM_ORDER.filter((x) => p.byPlatform[x]).map((x) => <PlatformBadge key={x} platform={x} size="xs" />)}</span>
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="p-3 text-[13px] text-muted-foreground">{t('people.none')}</li>}
        </ul>
      </section>
      {detail}
    </div>
  );
}
