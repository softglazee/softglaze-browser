import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { BookOpen, Check, Copy, ExternalLink, X } from 'lucide-react';

import Button from '@/components/ui/Button.jsx';
import { cn } from '@/lib/utils.js';
import { DECISION_QUESTIONS, GUIDE_SECTIONS, GUIDE_URL, decideType, providerRequestText } from '@/lib/customProviderGuide.mjs';

// The "How this works" guide: a side drawer (Radix Dialog, so Esc closes it and focus stays inside) that
// opens at the section matching the step of the builder. Plain words only; the text lives in the
// customProvider namespace under "guide". The same text is mirrored on the website.

const codeCls = 'rounded-lg border border-border bg-background/60 px-3 py-2 font-mono text-[12.5px] text-foreground whitespace-pre-wrap break-words';

// One block of a section: { p } | { h } | { ul: [] } | { code } | { dl: [[term, text]] }.
function Block({ block }) {
  if (block.p) return <p className="text-[13.5px] leading-relaxed text-foreground/90">{block.p}</p>;
  if (block.h) return <h4 className="pt-1 text-[13px] font-semibold text-foreground">{block.h}</h4>;
  if (block.code) return <pre className={codeCls} dir="ltr">{block.code}</pre>;
  if (block.ul) return <ul className="list-disc space-y-1 ps-5 text-[13.5px] leading-relaxed text-foreground/90 marker:text-muted-foreground">{block.ul.map((li) => <li key={li}>{li}</li>)}</ul>;
  if (block.dl) {
    return (
      <dl className="space-y-2.5">
        {block.dl.map(([term, text]) => (
          <div key={term} className="rounded-lg border border-border bg-card/40 px-3 py-2">
            <dt className="font-mono text-[12.5px] font-semibold text-foreground" dir="auto">{term}</dt>
            <dd className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{text}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return null;
}

// The 3-question helper. Each question is a Yes / No radio pair; the first Yes picks the type.
function TypeHelper({ onUseType, currentType }) {
  const { t } = useTranslation('customProvider');
  const [answers, setAnswers] = useState({});
  const result = decideType(answers);
  // Show a question once the ones before it are answered No.
  const visible = [];
  for (const q of DECISION_QUESTIONS) {
    visible.push(q);
    if (answers[q] !== 'no') break;
  }
  return (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3">
      <h3 className="text-[14px] font-semibold text-foreground">{t('guide.helper.title')}</h3>
      <p className="text-[12.5px] text-muted-foreground">{t('guide.helper.intro')}</p>
      {visible.map((q, i) => (
        <fieldset key={q} className="space-y-1.5">
          <legend className="text-[13px] font-medium text-foreground"><span className="text-muted-foreground">{i + 1}. </span>{t(`guide.helper.q.${q}`)}</legend>
          <p className="text-[12px] leading-relaxed text-muted-foreground">{t(`guide.helper.examples.${q}`)}</p>
          <div className="flex gap-2 pt-0.5">
            {['yes', 'no'].map((v) => (
              <label key={v} className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium focus-within:ring-2 focus-within:ring-primary', answers[q] === v ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground')}>
                <input type="radio" className="sr-only" name={`guide-q-${q}`} value={v} checked={answers[q] === v} onChange={() => setAnswers((a) => ({ ...Object.fromEntries(DECISION_QUESTIONS.slice(0, i).map((k) => [k, a[k]])), [q]: v }))} />
                {t(`guide.helper.${v}`)}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {result && (
        <div role="status" className="space-y-2 rounded-lg border border-border bg-background/60 px-3 py-2.5">
          <p className="text-[13px] font-semibold text-foreground">{t(`guide.helper.result.${result}`)}</p>
          {result !== 'none' && onUseType && currentType !== result && (
            <Button type="button" size="sm" onClick={() => onUseType(result)}>{t('guide.useType', { type: t(`guide.typeNames.${result}`) })}</Button>
          )}
        </div>
      )}
      {(result || Object.keys(answers).length > 0) && (
        <button type="button" onClick={() => setAnswers({})} className="text-[12px] font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">{t('guide.helper.reset')}</button>
      )}
    </div>
  );
}

// The copyable message for provider support.
function AskTemplates() {
  const { t } = useTranslation('customProvider');
  const [copied, setCopied] = useState('');
  const labels = { greeting: t('guide.sections.ask.greeting'), thanks: t('guide.sections.ask.thanks'), gateway: t('guide.sections.ask.gateway'), api: t('guide.sections.ask.api'), list: t('guide.sections.ask.list') };
  async function copy(kind, text) {
    try { await navigator.clipboard.writeText(text); setCopied(kind); setTimeout(() => setCopied(''), 2000); } catch { setCopied(''); }
  }
  return (
    <div className="space-y-3">
      {['gateway', 'api', 'list'].map((kind) => {
        const text = providerRequestText(labels, kind);
        return (
          <div key={kind} className="rounded-lg border border-border bg-card/40 p-3 space-y-2">
            <p className="text-[12.5px] font-semibold text-foreground">{t(`guide.sections.ask.kinds.${kind}`)}</p>
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground/90 select-text">{text}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => copy(kind, text)}>
              {copied === kind ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
              {copied === kind ? t('guide.copied') : t('guide.copy')}
            </Button>
            <span role="status" className="sr-only">{copied === kind ? t('guide.copied') : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function CustomProviderGuide({ open, onOpenChange, section = 'which', template, onUseType }) {
  const { t } = useTranslation('customProvider');
  const bodyRef = useRef(null);
  const refs = useRef({});

  // Go to the requested section each time the drawer opens or the request changes.
  useEffect(() => {
    if (!open) return undefined;
    const id = requestAnimationFrame(() => {
      const el = refs.current[section];
      if (el && bodyRef.current) {
        bodyRef.current.scrollTop = Math.max(0, el.offsetTop - 8);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [open, section]);

  const jump = (id) => {
    const el = refs.current[id];
    if (!el) return;
    el.scrollIntoView({ block: 'start' });
    el.focus({ preventScroll: true });
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          aria-describedby="cp-guide-desc"
          onOpenAutoFocus={(e) => { e.preventDefault(); const el = refs.current[section]; if (el) el.focus({ preventScroll: true }); }}
          className="fixed inset-y-0 inset-e-0 z-50 flex w-[min(620px,100vw)] flex-col border-s border-border bg-popover text-popover-foreground shadow-2xl shadow-black/40 focus:outline-none"
        >
          <header className="flex items-start gap-3 border-b border-border px-5 py-4">
            <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="font-display text-[16px] font-semibold text-foreground">{t('guide.title')}</DialogPrimitive.Title>
              <DialogPrimitive.Description id="cp-guide-desc" className="mt-0.5 text-[12.5px] text-muted-foreground">{t('guide.subtitle')}</DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close className="rounded-md p-1.5 text-muted-foreground transition hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" aria-label={t('guide.close')}>
              <X className="h-4 w-4" aria-hidden="true" />
            </DialogPrimitive.Close>
          </header>

          <nav aria-label={t('guide.contents')} className="border-b border-border px-5 py-3">
            <ul className="flex flex-wrap gap-1.5">
              {GUIDE_SECTIONS.map((id) => (
                <li key={id}>
                  <button type="button" onClick={() => jump(id)} aria-label={`${t('guide.jump')}: ${t(`guide.sections.${id}.title`)}`} className={cn('rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', id === section ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground')}>
                    {t(`guide.sections.${id}.title`)}
                  </button>
                </li>
              ))}
            </ul>
          </nav>

          <div ref={bodyRef} className="relative flex-1 space-y-8 overflow-y-auto px-5 py-5">
            {GUIDE_SECTIONS.map((id) => {
              const body = t(`guide.sections.${id}.body`, { returnObjects: true });
              return (
                <section key={id} aria-labelledby={`cp-guide-${id}`} className="space-y-3">
                  <h3 id={`cp-guide-${id}`} ref={(el) => { refs.current[id] = el; }} tabIndex={-1} className="font-display text-[15px] font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary rounded">{t(`guide.sections.${id}.title`)}</h3>
                  {id === 'which' && <TypeHelper onUseType={onUseType} currentType={template} />}
                  {Array.isArray(body) && body.map((b, i) => <Block key={i} block={b} />)}
                  {id === 'ask' && <AskTemplates />}
                </section>
              );
            })}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
            <a href={GUIDE_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded text-[13px] font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              {t('guide.website')}<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /><span className="sr-only">{t('guide.websiteNote')}</span>
            </a>
            <DialogPrimitive.Close asChild><Button type="button" variant="secondary" size="sm">{t('guide.close')}</Button></DialogPrimitive.Close>
          </footer>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
