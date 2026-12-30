import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2 } from 'lucide-react';
import { PlatformIcon, PLATFORM_NAMES } from '@/components/SocialIcons.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { dangerStyle, hintCls, issueText, primaryBtn, secondaryBtn } from './ui.js';

function fmt(iso, lang) {
  if (!iso) return '';
  try { return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); } catch (_) { return iso; }
}

// Excel or CSV plan: pick the file, see every row with its problems, then create the posts of the rows that are fine.
export default function PlanImport({ onDone }) {
  const { t, i18n } = useTranslation('socialPosts');
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  async function load() {
    setBusy(true); setError(''); setResult(null);
    try { const r = await softglazeApi.social.previewPlan(); if (!r.canceled) setPlan(r); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function template() {
    setError('');
    try { await softglazeApi.social.savePlanTemplate(); } catch (e) { setError(e.message); }
  }
  async function commit() {
    setBusy(true); setError('');
    try {
      const inputs = plan.rows.filter((r) => r.ok).map((r) => r.input);
      const r = await softglazeApi.social.commitPlan({ inputs });
      setResult(r); setPlan(null);
      if (onDone) onDone();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const okRows = plan ? plan.rows.filter((r) => r.ok).length : 0;

  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-4" aria-labelledby="plan-h">
      <div>
        <h3 id="plan-h" className="text-[15px] font-semibold text-foreground">{t('plan.title')}</h3>
        <p className={`${hintCls} mt-1 leading-relaxed max-w-3xl`}>{t('plan.intro')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryBtn} disabled={busy} onClick={load}>{busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />}{t('plan.choose')}</button>
        <button type="button" className={secondaryBtn} onClick={template}><Download className="w-4 h-4" aria-hidden="true" />{t('plan.template')}</button>
      </div>
      {error && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{error}</p>}
      {result && <p role="status" className="text-[13px] text-foreground">{t('plan.created', { n: result.created, total: result.results.length })}</p>}
      {plan && (
        <div className="space-y-3">
          <p className="text-[13px] text-foreground [overflow-wrap:anywhere]">{t('plan.file', { name: plan.fileName, ok: okRows, total: plan.rows.length })}</p>
          {plan.missingColumns.length > 0 && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{t('plan.missingColumns', { list: plan.missingColumns.join(', ') })}</p>}
          {plan.unknownColumns.length > 0 && <p className={hintCls}>{t('plan.unknownColumns', { list: plan.unknownColumns.join(', ') })}</p>}
          {plan.tooMany && <p role="alert" className="text-[12.5px]" style={dangerStyle}>{t('plan.tooMany')}</p>}
          <div className="relative overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-[12.5px] min-w-[44rem]">
              <caption className="sr-only">{t('plan.tableCaption')}</caption>
              <thead className="bg-secondary/60 text-start"><tr>
                {['row', 'person', 'when', 'platforms', 'title', 'problems'].map((c) => <th key={c} scope="col" className="text-start font-semibold text-foreground px-3 py-2">{t(`plan.col.${c}`)}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-border">
                {plan.rows.map((r) => (
                  <tr key={r.rowNumber} className="align-top">
                    <td className="px-3 py-2 text-muted-foreground tabular-nums">{r.rowNumber}</td>
                    <td className="px-3 py-2 [overflow-wrap:anywhere]">{r.person}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmt(r.when, i18n.language)}</td>
                    <td className="px-3 py-2"><span className="inline-flex gap-1.5">{r.platforms.map((p) => <span key={p} title={PLATFORM_NAMES[p]}><PlatformIcon platform={p} className="w-4 h-4 text-muted-foreground" /><span className="sr-only">{PLATFORM_NAMES[p]}</span></span>)}</span></td>
                    <td className="px-3 py-2 [overflow-wrap:anywhere]">{r.title}</td>
                    <td className="px-3 py-2">
                      {r.ok && r.issues.length === 0 ? <span className="inline-flex items-center gap-1.5 text-foreground"><CheckCircle2 className="w-4 h-4" style={{ color: 'var(--success)' }} aria-hidden="true" />{t('plan.ready')}</span> : (
                        <ul className="space-y-1">{r.issues.map((i, n) => <li key={`${i.code}${n}`} className="flex items-start gap-1.5" style={r.ok ? undefined : dangerStyle}><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />{i.platform ? `${PLATFORM_NAMES[i.platform]}: ` : ''}{issueText(t, i)}</li>)}</ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={primaryBtn} disabled={busy || okRows === 0} onClick={commit}>{busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}{t('plan.create', { n: okRows })}</button>
            {okRows < plan.rows.length && <span className={hintCls}>{t('plan.skipNote')}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
