import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe2, Wrench } from 'lucide-react';
import ToolFrame, { Panel, Field, fieldCls, CopyButton, Check2 } from '@/components/tools/ToolFrame.jsx';
import Combobox from '@/components/ui/Combobox.jsx';
import ProfilePicker, { useToolProfiles } from '@/components/tools/ProfilePicker.jsx';
import ConfirmDialog from '@/components/tools/ConfirmDialog.jsx';
import ReportBar from '@/components/tools/ReportBar.jsx';
import { prepareTimezone } from '@/lib/toolReports.mjs';
import Button from '@/components/ui/Button.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { countryName } from '@/lib/countries.mjs';
import { intlLocale } from '@/lib/intl.mjs';
import { savedMode } from '@/lib/profileTest.mjs';
import {
  lookupCountry, zoneInfo, countryLanguageTags, buildAcceptLanguage, keyboardHint, formatCoords, localeFormats, settingsJson
} from '../../../shared/tools/timezone-matcher.mjs';
import tzData from '../../../shared/tools/timezone-matcher.data.json';

function Row({ k, v }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="min-w-0 break-words font-mono text-foreground [overflow-wrap:anywhere]">{v || '-'}</dd>
    </div>
  );
}

function Card({ title, children, action }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-5 shadow-lg shadow-black/5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <h3 className="text-sm font-semibold text-card-foreground">{title}</h3>
        {action}
      </div>
      <dl className="grid grid-cols-[minmax(5.5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">{children}</dl>
    </section>
  );
}

export default function TimezoneMatcherPage() {
  const { t, i18n } = useTranslation('tools');
  const denyEdit = usePermissions().deny('profiles.edit');
  const [{ loading, profiles, running }] = useToolProfiles();
  const lang = i18n.language;
  const [cc, setCc] = useState('');
  const [zoneIdx, setZoneIdx] = useState(0);
  const [english, setEnglish] = useState(true);
  const [profileId, setProfileId] = useState('');
  const [applyTz, setApplyTz] = useState(true);
  const [applyLang, setApplyLang] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');

  const countries = useMemo(() => {
    const collator = new Intl.Collator(intlLocale(lang));
    return Object.keys(tzData.c).map((code) => ({ code, name: countryName(code, lang) })).sort((a, b) => collator.compare(a.name, b.name));
  }, [lang]);

  const country = cc ? lookupCountry(tzData, cc) : null;
  const zone = country ? country.zones[Math.min(zoneIdx, country.zones.length - 1)] : null;
  const info = zone ? zoneInfo(zone.tz) : null;
  const tags = country ? countryLanguageTags(country, { addEnglish: english }) : [];
  const header = buildAcceptLanguage(tags);
  const locale = country && tags[0] ? tags[0] : 'en';
  const fmt = country ? localeFormats(locale, { tz: zone.tz, currency: country.currency }) : null;
  const profile = profiles.find((p) => String(p.id) === String(profileId)) || null;
  const langName = (code) => { try { return new Intl.DisplayNames([lang, 'en'], { type: 'language' }).of(code) || code; } catch (e) { return code; } };
  const dstText = info ? (info.observesDst ? t('timezone.dstYes', { on: info.dstOn ? t('timezone.dstOn') : t('timezone.dstOff'), standard: info.standardText, summer: info.summerText }) : t('timezone.dstNo')) : '';

  const apply = async () => {
    setApplying(true); setError('');
    try {
      const payload = { id: Number(profileId) };
      if (applyTz) payload.timezone = zone.tz;
      if (applyLang) payload.languages = header;
      const r = await softglazeApi.tools.applyProfileLocale(payload);
      setDone({ restartNeeded: Boolean(r && r.restartNeeded), profile: profile ? profile.title : '' });
      setConfirm(false);
    } catch (e) { setError((e && e.message) || t('common.failed')); setConfirm(false); }
    finally { setApplying(false); }
  };

  const modeLine = (field) => {
    if (!profile) return '';
    const cur = savedMode(profile, field);
    return cur.mode === 'custom' ? cur.value : t(`profileTest.mode.${cur.mode}`);
  };

  return (
    <ToolFrame title={t('timezone.title')} description={t('timezone.description')}>
      <Panel title={t('timezone.pickTitle')} hint={t('timezone.pickHint')}>
        <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_auto] md:items-start">
          <Field label={t('timezone.country')}>
            <Combobox value={cc} onChange={(v) => { setCc(v); setZoneIdx(0); setDone(null); }} placeholder={t('timezone.chooseCountry')} label={t('timezone.country')} options={countries.map((c) => ({ value: c.code, label: `${c.name} (${c.code})` }))} />
          </Field>
          <Field label={t('timezone.zone')} hint={country && country.zones.length > 1 ? t('timezone.zoneHint', { count: country.zones.length }) : undefined}>
            <select className={fieldCls} value={zoneIdx} disabled={!country || country.zones.length < 2} onChange={(e) => setZoneIdx(Number(e.target.value))}>
              {country ? country.zones.map((z, i) => <option key={z.tz} value={i}>{z.tz}</option>) : <option>-</option>}
            </select>
          </Field>
          <div className="md:pt-[1.7rem]"><Check2 checked={english} onChange={setEnglish}>{t('timezone.addEnglish')}</Check2></div>
        </div>
      </Panel>

      {!country ? (
        <div className="mt-5 flex items-center gap-3 rounded-xl border border-dashed border-border px-5 py-8 text-sm text-muted-foreground">
          <Globe2 className="h-5 w-5 shrink-0" aria-hidden="true" />
          <p>{t('timezone.empty')}</p>
        </div>
      ) : (
        <div className="mt-5 grid gap-5 md:grid-cols-2">
          <Card title={t('timezone.cards.zone')} action={<CopyButton text={zone.tz} />}>
            <Row k={t('timezone.rows.zone')} v={zone.tz} />
            <Row k={t('timezone.rows.offset')} v={`UTC${info.offsetText}`} />
            <Row k={t('timezone.rows.dst')} v={dstText} />
            <Row k={t('timezone.rows.coords')} v={formatCoords(zone.lat, zone.lon)} />
          </Card>
          <Card title={t('timezone.cards.language')} action={<CopyButton text={header} />}>
            <Row k={t('timezone.rows.header')} v={header} />
            <Row k={t('timezone.rows.main')} v={country.languages.map((l) => `${langName(l)} (${l})`).join(', ')} />
            <Row k={t('timezone.rows.keyboard')} v={keyboardHint(country.cc) || t('timezone.noHint')} />
          </Card>
          <Card title={t('timezone.cards.formats')}>
            <Row k={t('timezone.rows.date')} v={fmt.date} />
            <Row k={t('timezone.rows.time')} v={`${fmt.time}${fmt.hour12 === undefined ? '' : ` · ${fmt.hour12 ? t('timezone.h12') : t('timezone.h24')}`}`} />
            <Row k={t('timezone.rows.number')} v={fmt.number} />
            <Row k={t('timezone.rows.currency')} v={fmt.currency ? `${fmt.currency} (${country.currency})` : country.currency} />
            <Row k={t('timezone.rows.week')} v={fmt.weekStart ? t(`timezone.days.${fmt.firstDay}`) : ''} />
          </Card>
          <Card title={t('timezone.cards.automation')} action={<CopyButton text={settingsJson({ tz: zone.tz, locale, acceptLanguage: header, lat: zone.lat, lon: zone.lon })} />}>
            <div className="col-span-2 text-xs leading-relaxed text-muted-foreground">{t('timezone.automationNote')}</div>
          </Card>
        </div>
      )}

      <Panel className="mt-5" title={t('timezone.applyTitle')} hint={t('timezone.applyHint')}>
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            {loading ? <p className="text-xs text-muted-foreground">{t('common.loading')}</p>
              : <ProfilePicker value={profileId} onChange={(v) => { setProfileId(v); setDone(null); setError(''); }} profiles={profiles} running={running} />}
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <Check2 checked={applyTz} onChange={setApplyTz}>{t('timezone.applyZone')}</Check2>
              <Check2 checked={applyLang} onChange={setApplyLang}>{t('timezone.applyLanguages')}</Check2>
            </div>
            <Button size="sm" disabled={!country || !profileId || (!applyTz && !applyLang) || Boolean(denyEdit)} title={denyEdit || undefined} onClick={() => setConfirm(true)}>
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />{t('timezone.applyButton')}
            </Button>
          </div>
          <div className="space-y-3 text-xs leading-relaxed text-muted-foreground">
            <p>{t('timezone.applyNote')}</p>
            {done && <p role="status" className="rounded-md border border-success/30 bg-success/10 px-3 py-2 text-success">{done.restartNeeded ? t('profileTest.appliedRestart') : t('profileTest.applied')}</p>}
            {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
          </div>
        </div>
      </Panel>

      <ReportBar
        disabled={!country}
        prepare={() => prepareTimezone({
          title: 'SoftGlaze timezone and language match',
          summary: country ? `${countryName(country.cc, 'en')} (${country.cc}): ${zone.tz}` : '',
          country: country ? countryName(country.cc, 'en') : '', zone: zone && zone.tz, header, tags,
          rows: country ? [
            ['Offset', `UTC${info.offsetText}`], ['Daylight saving', info.observesDst ? `observed (standard ${info.standardText}, summer ${info.summerText})` : 'not observed'],
            ['Coordinates', formatCoords(zone.lat, zone.lon)], ['Main languages', country.languages.join(', ')], ['Keyboard', keyboardHint(country.cc) || ''],
            ['Date', fmt.date], ['Time', fmt.time], ['Numbers', fmt.number], ['Currency', fmt.currency || country.currency]
          ] : []
        })}
      />

      <ConfirmDialog
        open={confirm}
        title={t('timezone.confirmTitle')}
        description={t('profileTest.confirm.description')}
        confirmLabel={t('profileTest.confirm.apply')}
        busy={applying}
        onConfirm={apply}
        onCancel={() => setConfirm(false)}
      >
        {profile && country && (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
              <dt className="text-muted-foreground">{t('profileTest.confirm.profile')}</dt><dd className="break-words font-medium text-foreground">{profile.title}</dd>
              {applyTz && <><dt className="text-muted-foreground">{t('timezone.rows.zone')}</dt><dd className="break-words font-mono text-foreground">{modeLine('timezone')} → {zone.tz}</dd></>}
              {applyLang && <><dt className="text-muted-foreground">{t('timezone.cards.language')}</dt><dd className="break-words font-mono text-foreground">{modeLine('language')} → {header}</dd></>}
            </dl>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('profileTest.confirm.note')}</p>
          </>
        )}
      </ConfirmDialog>
    </ToolFrame>
  );
}
