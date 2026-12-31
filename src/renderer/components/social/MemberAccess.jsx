import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { ACTION_MIN_RANK, rankOf } from '@/lib/memberPermissions.mjs';
import { dangerStyle, fieldCls, hintCls, labelCls } from './ui.js';

const ROLES = ['ADMIN', 'MANAGER', 'OPERATOR'];

// Only what was switched off for this member is stored; everything else keeps following their role.
export function actionPatch(member, action, on) {
  const now = (member.permissions && member.permissions.actions) || {};
  const actions = {};
  for (const [k, v] of Object.entries(now)) if (v === false && rankOf(member.role) >= (ACTION_MIN_RANK[k] || 0)) actions[k] = false;
  if (on) delete actions[action]; else actions[action] = false;
  return { ...member.permissions, actions };
}

// "What Emily can do": role, team and the two Social Publisher switches of the member a person is given to. Main checks every change.
export default function MemberAccess({ member, members, me, canChangeRole, onChanged }) {
  const { t } = useTranslation('socialDash');
  const tm = useTranslation('members').t;
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!member || member.role === 'OWNER' || member.role === 'SUPER_ADMIN' || !me || member.id === me.id) return null;
  async function save(fn) { setBusy(true); setErr(''); setMsg(''); try { await fn(); setMsg(t('people.saved')); onChanged(); } catch (e) { setErr(e.message); } finally { setBusy(false); } }
  const teams = members.filter((m) => m.id !== member.id && rankOf(m.role) > rankOf(member.role));
  const actions = (member.permissions && member.permissions.actions) || {};
  const flip = (action, label) => (
    <label className="flex items-center gap-2.5 min-h-10 text-[13px] text-foreground cursor-pointer"><input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--primary)]" disabled={busy} checked={actions[action] !== false}
      onChange={(e) => save(() => softglazeApi.members.updatePermissions(member.id, actionPatch(member, action, e.target.checked)))} />{label}</label>
  );
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="member-access">
      <h3 id="member-access" className="text-[15px] font-semibold text-foreground">{t('people.can', { name: member.name })}</h3>
      {canChangeRole && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div><label className={labelCls} htmlFor="member-role">{t('people.role')}</label>
            <select id="member-role" className={fieldCls} disabled={busy} value={member.role} onChange={(e) => save(() => softglazeApi.members.update({ id: member.id, role: e.target.value }))}>{ROLES.map((r) => <option key={r} value={r}>{tm(`roles.${r}`)}</option>)}</select></div>
          <div><label className={labelCls} htmlFor="member-team">{t('people.team')}</label>
            <select id="member-team" className={fieldCls} disabled={busy} value={member.parentMemberId ?? ''} onChange={(e) => save(() => softglazeApi.members.update({ id: member.id, parentMemberId: e.target.value === '' ? null : Number(e.target.value) }))}>
              {(me.role === 'SUPER_ADMIN' || member.parentMemberId == null) && <option value="">{t('people.noTeam')}</option>}{teams.map((m) => <option key={m.id} value={m.id}>{m.name} ({tm(`roles.${m.role}`)})</option>)}</select></div>
        </div>
      )}
      <div className="mt-2">{flip('social.connect', t('people.canConnect'))}{flip('social.post', t('people.canPost'))}</div>
      {msg && <p role="status" className={hintCls}>{msg}</p>}{err && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{err}</p>}
    </section>
  );
}
