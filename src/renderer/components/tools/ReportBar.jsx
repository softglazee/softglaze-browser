import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Check, ClipboardCopy, Download } from 'lucide-react';
import { Panel, Check2, downloadText, useCopy } from '@/components/tools/ToolFrame.jsx';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { buildReport, toMarkdown, toText, toJson, aiPrompt, reportFileName } from '@/lib/toolReports.mjs';

let cachedVersion = null;
function useAppVersion() {
  const [v, setV] = useState(cachedVersion || 'dev');
  useEffect(() => {
    if (cachedVersion) return undefined;
    let live = true;
    softglazeApi.updater.versionInfo().then((i) => { if (i && i.version) { cachedVersion = String(i.version); if (live) setV(cachedVersion); } }).catch(() => {});
    return () => { live = false; };
  }, []);
  return v;
}

// "Share this result": Copy for AI (a prompt for this tool plus the report), Copy report, Download .md / .json / .txt.
// `prepare(revealIp)` returns the tool's redacted report input (lib/toolReports.mjs prepareX). Secrets are never in
// it; only IP addresses and proxy names follow the "Include full IPs" switch, and it starts off.
export default function ReportBar({ prepare, ipToggle = false, disabled = false }) {
  const { t, i18n } = useTranslation('tools');
  const version = useAppVersion();
  const [reveal, setReveal] = useState(false);
  const [aiDone, copyAi] = useCopy();
  const [repDone, copyRep] = useCopy();
  const make = () => buildReport(prepare(reveal), { version, date: new Date(), revealIp: reveal });
  let language = 'English';
  try { language = new Intl.DisplayNames(['en'], { type: 'language' }).of(i18n.language) || 'English'; } catch (e) { /* English */ }
  const save = (ext) => {
    const r = make();
    if (ext === 'md') downloadText(reportFileName(r, 'md'), toMarkdown(r), 'text/markdown');
    else if (ext === 'json') downloadText(reportFileName(r, 'json'), toJson(r), 'application/json');
    else downloadText(reportFileName(r, 'txt'), toText(r), 'text/plain');
  };
  return (
    <Panel className="mt-5" title={t('report.title')} hint={t('report.hint')}>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={disabled} onClick={() => copyAi(aiPrompt(make(), { language }))} aria-live="polite">
          {aiDone ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Bot className="h-3.5 w-3.5" aria-hidden="true" />}{aiDone ? t('common.copied') : t('report.copyAi')}
        </Button>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => copyRep(toMarkdown(make()))} aria-live="polite">
          {repDone ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />}{repDone ? t('common.copied') : t('report.copyReport')}
        </Button>
        <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
        <span className="text-xs text-muted-foreground">{t('report.download')}</span>
        {['md', 'json', 'txt'].map((ext) => (
          <Button key={ext} size="sm" variant="secondary" disabled={disabled} onClick={() => save(ext)} aria-label={t('report.downloadAs', { ext: `.${ext}` })}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />.{ext}
          </Button>
        ))}
      </div>
      {ipToggle && <div className="mt-4"><Check2 checked={reveal} onChange={setReveal}>{t('report.fullIps')}</Check2></div>}
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{t('report.redaction')}</p>
    </Panel>
  );
}
