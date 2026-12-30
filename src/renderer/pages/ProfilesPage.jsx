import Select from '@/components/ui/Select.jsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import MoveGroupModal from '@/components/MoveGroupModal.jsx';
import WindowModeModal from '@/components/WindowModeModal.jsx';
import TagManagerModal from '@/components/TagManagerModal.jsx';
import { colorsFromSummary, matchesTagFilter, presetTags, tagColorOf, textOnColor, visibleTagChips } from '@/lib/profileTags.mjs';
import { templateCsv } from '@/lib/profileImportTemplate.mjs';
import { RefreshCcw, Search, Plus, Trash2, ArrowLeft, ShieldCheck, Settings2, Monitor, Apple, Smartphone, Terminal, ChevronDown, Check, Tag, Link2, Zap, FileSpreadsheet, Cookie, Copy, Dices, Shuffle, Fingerprint, LayoutTemplate, History, Play, Pause, Square, Activity, Loader2, Download, KeyRound, Combine, Lock, AlertTriangle, RotateCw, Upload, FolderInput, AppWindow } from 'lucide-react';
import EmptyState from '@/components/EmptyState.jsx';
import PageHeader from '@/components/PageHeader.jsx';
import FirstSteps from '@/components/guide/FirstSteps.jsx';
import { GUEST_PROFILES, guestAsk, isGuest } from '@/lib/guest.mjs';
import Button from '@/components/ui/Button.jsx';
import { Card, CardContent } from '@/components/ui/Card.jsx';
import LeakCheckModal from '@/components/LeakCheckModal.jsx';
import CaptchaScoreModal, { CaptchaBadge, fixAllActions } from '@/components/CaptchaScore.jsx';
import PreLaunchCheckModal from '@/components/PreLaunchCheck.jsx';
import ProfileAgeBadge from '@/components/ProfileAgeBadge.jsx';
import CookieManagerModal from '@/components/CookieManagerModal.jsx';
import BrowserManagerModal from '@/components/BrowserManagerModal.jsx';
import BrowserVersionSelect from '@/components/BrowserVersionSelect.jsx';
import BrowserBrandSelect, { BrandMark, BROWSER_BRANDS, normalizeBrandId } from '@/components/BrowserBrandSelect.jsx';
import ProxyRotationModal from '@/components/ProxyRotationModal.jsx';
import EnvironmentOverviewModal from '@/components/EnvironmentOverviewModal.jsx';
import DeleteProfileModal from '@/components/DeleteProfileModal.jsx';
import TemplatesModal from '@/components/TemplatesModal.jsx';
import ActivityModal from '@/components/ActivityModal.jsx';
import QuickGenerateModal from '@/components/QuickGenerateModal.jsx';
import Pager from '@/components/ui/Pager.jsx';
import CompareProfilesModal from '@/components/CompareProfilesModal.jsx';
import ShareProfileModal from '@/components/ShareProfileModal.jsx';
import DiscussButton from '@/components/team/DiscussPanel.jsx';
import GuardedButton from '@/components/ui/GuardedButton.jsx';
import { usePermissions } from '@/lib/usePermissions.js';
import { optionLabel, osVersionLabel } from '@/lib/profileOptionLabels.mjs';
import { X, Pencil, GitCompare, Bookmark, Share2, Eye, EyeOff } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { useDialog } from '@/lib/useDialog.js';
import NameDialog from '@/components/NameDialog.jsx';
import { intersectSelection, socks4LeaksDns } from '@/lib/uiGuards.mjs';
import { quickGenProxyFields } from '@/lib/freeProxies.mjs';
import { doNotTrackChoice } from '@/lib/doNotTrack.mjs';
import { SHOW_UNAPPLIED_SETTINGS } from '@/lib/unappliedSettings.mjs';
import { parseTagInput, tagsToInput, proxyCheckView, rotationPoolIds, checkEditorCookies } from '@/lib/profileEditor.mjs';
import { webrtcMode as webrtcModeOf, hardwareAccelerationChoice, chromeVersionPin, geolocationPermission, normalizeLocaleTag, parseMediaCounts, MEDIA_COUNT_MAX, parseFontList, fontOsKey, deviceNameError, macAddressError, userAgentWarning, webgpuInfoFromWebgl, webglSpoofed, webgpuChoice } from '@/lib/profileOptions.mjs';
import { formatDate, formatDateTime } from '@/lib/utils.js';
import { PlanCounters, usePlanUsage } from '@/components/FreePlan.jsx';
import i18n from '@/i18n/index.js';

// Compact relative time; the cell's title keeps the absolute timestamp on hover.
function relTime(iso) {
  const tr = (k, opts) => i18n.t(k, { ns: 'profiles', ...opts });
  try {
    const d = new Date(iso).getTime();
    if (!d) return tr('relTime.never');
    const s = Math.max(0, Math.floor((Date.now() - d) / 1000));
    if (s < 45) return tr('relTime.justNow');
    const m = Math.floor(s / 60); if (m < 60) return tr('relTime.minutes', { count: m });
    const h = Math.floor(m / 60); if (h < 24) return tr('relTime.hours', { count: h });
    const dys = Math.floor(h / 24); if (dys < 7) return tr('relTime.days', { count: dys });
    const w = Math.floor(dys / 7); if (w < 5) return tr('relTime.weeks', { count: w });
    const mo = Math.floor(dys / 30); if (mo < 12) return tr('relTime.months', { count: mo });
    return tr('relTime.years', { count: Math.floor(dys / 365) });
  } catch (e) { return tr('relTime.never'); }
}

const CustomSelect = ({ value, onChange, className = '', children, disabled, ariaLabel }) => (
  <div className={`relative flex items-center ${className}`}>
    <Select
      value={value}
      onChange={onChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className="w-full appearance-none bg-background border border-border rounded ps-3 pe-9 py-2 text-foreground text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary transition disabled:opacity-50 text-ellipsis overflow-hidden whitespace-nowrap cursor-pointer hover:border-muted-dark"
    >
      {children}
    </Select>
  </div>
);

// Option values stay English (saved profiles and main read them); the buttons show their labels.
const ButtonTabs = ({ value, onChange, options, labels, className = '' }) => {
  const { t } = useTranslation('profiles');
  return (
  <div className={`flex flex-wrap bg-background border border-border rounded w-max overflow-hidden ${className}`}>
    {options.map(opt => (
      <button
        key={opt}
        type="button"
        onClick={() => onChange(opt)}
        aria-pressed={value === opt}
        className={`px-3 py-1.5 text-xs transition border-e border-border last:border-0 ${value === opt ? 'bg-muted-dark text-foreground font-medium' : 'text-muted hover:text-foreground hover:bg-surface'}`}
      >
        {labels && labels[opt] ? labels[opt] : optionLabel(t, opt)}
      </button>
    ))}
  </div>
  );
};

const ToggleSwitch = ({ checked, onChange, labelledBy, describedBy }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-labelledby={labelledBy}
    aria-describedby={describedBy}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${checked ? 'bg-primary' : 'bg-muted-dark'}`}
  >
    <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${checked ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-0'}`} />
  </button>
);

// A real (visually hidden) checkbox drives the box, so a click, Space and screen readers all work.
// It used to be a label around a div with no input, so onChange never fired and the box could not
// be ticked (e.g. "Load SoftGlaze extensions" on the Advanced tab).
const CustomCheckbox = ({ checked, onChange, label }) => (
  <label className="flex items-center gap-2 cursor-pointer group">
    <input type="checkbox" className="sr-only peer" checked={Boolean(checked)} onChange={(e) => onChange && onChange(e.target.checked)} />
    <div aria-hidden="true" className={`w-4 h-4 rounded border flex items-center justify-center transition peer-focus-visible:ring-2 peer-focus-visible:ring-primary ${checked ? 'bg-primary border-primary' : 'bg-background border-border group-hover:border-muted'}`}>
      {checked && <Check className="w-3 h-3 text-white" />}
    </div>
    <span className="text-muted-foreground text-sm">{label}</span>
  </label>
);

// Result of "Check network". Green only when main reports success; a dead proxy shows its error.
// Values the check did not return read "unknown" instead of made-up defaults.
function ProxyCheckResult({ result }) {
  const { t } = useTranslation('profiles');
  const view = proxyCheckView(result);
  if (!view) return null;
  if (!view.ok) {
    return (
      <div role="alert" className="text-sm bg-red-500/10 border border-red-500/30 text-red-400 p-4 rounded w-full max-w-xl">
        <div className="font-semibold flex items-center gap-2 mb-1"><AlertTriangle className="w-4 h-4" aria-hidden="true" /> {t('proxy.connectionFailed')}</div>
        <p className="text-xs break-words">{view.error || t('proxy.connectionFailedNoReason')}</p>
      </div>
    );
  }
  const unknown = t('proxy.unknown');
  const place = [view.city, view.country].filter(Boolean).join(', ');
  return (
    <div role="status" className="text-sm bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 p-4 rounded w-full max-w-xl">
      <div className="font-semibold flex items-center gap-2 mb-3"><Check className="w-4 h-4" aria-hidden="true" /> {t('proxy.connectionOk')}</div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div><span className="text-emerald-500/70 block text-xs mb-1 uppercase tracking-wider">{t('proxy.ip')}</span> <span className="break-all">{view.ip || unknown}</span></div>
        <div><span className="text-emerald-500/70 block text-xs mb-1 uppercase tracking-wider">{t('proxy.country')}</span> {place || unknown}</div>
        <div><span className="text-emerald-500/70 block text-xs mb-1 uppercase tracking-wider">{t('proxy.latency')}</span> {view.latencyMs != null ? t('proxy.latencyMs', { ms: view.latencyMs }) : unknown}</div>
      </div>
    </div>
  );
}

const FpRow = ({ label, description, children }) => (
  <div className="grid grid-cols-1 lg:grid-cols-[200px_1fr] items-start gap-2 lg:gap-6 border-b border-border pb-5 mb-5 last:border-0 last:pb-0 last:mb-0">
    <div className="mt-1">
      <label className="text-foreground font-medium text-sm block">{label}</label>
      {description && <p className="text-muted text-xs mt-1.5 leading-relaxed pe-4">{description}</p>}
    </div>
    <div className="w-full space-y-3">
      {children}
    </div>
  </div>
);

// ---- Generators ----
// Plausible core/RAM pairings, randomized per profile. HOST_CORES (the real core count) is excluded
// so a profile never spoofs the creating machine's exact value, which would read as a leak.
let HOST_CORES = null;
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];
const generateCpuCores = () => {
  const pool = ['4', '6', '8', '8', '12', '16'].filter((c) => String(c) !== String(HOST_CORES));
  return pickOne(pool.length ? pool : ['4', '6', '8']);
};
const generateRamGb = (cores) => (Number(cores) >= 12 ? pickOne(['16', '32']) : pickOne(['8', '16']));

// iOS is not offered: every real iOS browser is WebKit and this engine is Blink, so it cannot pass.
// Android is the mobile option; saved iOS profiles map to Android at launch (osTokens, browserEngine).
const OS_PLATFORMS = [
  { id: 'Windows', icon: Monitor, versions: ['All Windows', '11', '10', '8', '7'], logo: '/logos/windows.png' },
  { id: 'macOS', icon: Apple, versions: ['All macOS', '26', '15', '14', '13', '12', '11', '10'], logo: '/logos/macos.png' },
  { id: 'Linux', icon: Terminal, versions: ['All Linux', 'Ubuntu', 'Debian', 'Fedora', 'Arch', 'ChromeOS'], logo: '/logos/linux.png' },
  { id: 'Android', icon: Smartphone, versions: ['All Android', '15', '14', '13', '12', '11', '10', '9'], logo: '/logos/android.png' }
];

const USER_AGENT_GROUPS = [
  { label: "Windows Desktop Browsers", platforms: ['Windows'], options: [ 
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/121.0",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:151.0) Gecko/20100101 Firefox/151.0",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 Edg/122.0.0.0"
  ]},
  { label: "macOS Desktop Browsers", platforms: ['macOS'], options: [ 
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2.1 Safari/605.1.15",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_3_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Safari/605.1.15",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
  ]},
  { label: "Linux / Ubuntu / Fedora / ChromeOS", platforms: ['Linux'], options: [ 
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0",
      "Mozilla/5.0 (X11; CrOS x86_64 14526.89.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
  ]},
  { label: "Android Mobile, Brands & Tablets", platforms: ['Android'], options: [ 
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 11; SM-T510) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
  ]},
  { label: "iOS / iPadOS Mobile", platforms: ['iOS'], options: [ 
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPad; CPU OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/149.0.0.0 Mobile/15E148 Safari/604.1"
  ]},
  { label: "Bots, Scripts & Crawlers", platforms: ['Windows', 'macOS', 'Linux', 'Android', 'iOS'], options: [ 
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (compatible; Bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "curl/8.7.1",
      "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)"
  ]}
];

function osUaToken(os) {
  const v = String(os || 'Windows').toLowerCase();
  if (v.includes('mac')) return 'Macintosh; Intel Mac OS X 10_15_7';
  if (v.includes('linux')) return 'X11; Linux x86_64';
  if (v.includes('android')) return 'Linux; Android 13; Pixel 7';
  return 'Windows NT 10.0; Win64; x64';
}

// Synthesize the UA from chromeMajor so it matches the real engine and Client Hints;
// without a known major, fall back to the curated pool.
function generateAutoUserAgent(os, uaCategory, index = 0, chromeMajor = null) {
  if (chromeMajor) {
    const token = osUaToken(os);
    const mobile = String(os || '').toLowerCase().includes('android');
    return `Mozilla/5.0 (${token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 ${mobile ? 'Mobile ' : ''}Safari/537.36`;
  }
  let relevantGroups = USER_AGENT_GROUPS.filter(g => g.platforms.includes(os));
  if (uaCategory !== 'All') {
    const specificGroup = relevantGroups.find(g => g.label === uaCategory);
    if (specificGroup) relevantGroups = [specificGroup];
  }
  const pool = relevantGroups.flatMap(g => g.options);
  if (!pool || pool.length === 0) return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";
  return pool[index % pool.length];
}

const WEBGL_VENDORS = [
  "Google Inc. (NVIDIA)",
  "Google Inc. (Intel)",
  "Google Inc. (AMD)",
  "Apple Inc."
];

const WEBGL_RENDERERS = {
  "Google Inc. (NVIDIA)": [
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)"
  ],
  "Google Inc. (Intel)": [
    "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0, D3D11)"
  ],
  "Google Inc. (AMD)": [
    "ANGLE (AMD, AMD Radeon RX 7900 XTX Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (AMD, AMD Radeon RX 6800 XT Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0, D3D11)"
  ],
  "Apple Inc.": [
    "Apple M3 Max",
    "Apple M2 Pro",
    "Apple M2",
    "Apple M1",
    "Apple GPU"
  ]
};

const initialProfileData = {
  id: null,
  name: '',
  browserCore: 'Chromium',
  browserBrand: 'Chrome',
  browserVersion: 'Auto',
  os: 'Windows',
  osVersion: 'All Windows',
  deviceClass: 'desktop', // 'desktop' | 'mobile' (Android) - drives touch + viewport at launch
  uaCategory: 'All',
  userAgent: 'Auto',
  // 'Custom' once the user picks a UA (applied at launch); 'Auto' keeps the browser's own.
  userAgentMode: 'Auto',
  // An Auto profile's stored, generated UA, saved again unchanged unless the OS changes.
  autoUserAgent: '',
  groupId: '', // '' = Ungrouped, otherwise the group id as a string (the select's value)
  tags: '', // comma-separated in the box; saved as an array (parseTagInput)
  cookie: '', // imported into the profile on save (checkEditorCookies + profiles.importCookies)
  remark: '',
  
  startupUrls: '',
  platformAccounts: [],
  twoFactorSeed: '',

  proxySetting: 'Custom',
  proxyType: 'HTTP',
  // "Local" (a proxy program on this PC): the protocol that program speaks.
  localProxyProtocol: 'HTTP',
  enableQuic: false,
  antidetectEngine: false,
  ipChecker: 'IP2Location',
  proxyHost: '',
  proxyPort: '',
  proxyUser: '',
  proxyPass: '',
  changeIpUrl: '',
  selectedSavedProxy: '',
  // "Rotating Proxy": the per-profile rotation pool (proxy:rotation-set), the same one the row's
  // Proxy Rotation dialog edits.
  rotationMode: 'round-robin',
  rotationProxyIds: [],
  rotIp: '',
  rotCountry: '',
  rotRegion: '',
  rotCity: '',

  webrtc: 'Forward',
  timezoneType: 'Based on IP',
  timezoneCustom: '',
  locationType: 'Based on IP',
  locationPrompt: 'Ask each time',
  locationLat: '',
  locationLng: '',
  locationAcc: '10',
  languageType: 'Based on IP',
  languageCustom: 'en-US,en;q=0.9',
  displayLangType: 'Based on Language',
  displayLangCustom: 'en-US',
  resolutionType: 'Random',
  resolutionPredefined: '1920x1080',
  resolutionW: '1920',
  resolutionH: '1080',
  fontsType: 'Default',
  fontsList: [], // Fonts > Custom: the fonts websites may see (empty = this OS's standard set)
  
  // Off for new profiles: scanners (BrowserScan, Pixelscan) flag the engine's canvas noise.
  canvasNoise: false,
  webglImageNoise: true,
  audioContextNoise: true,
  clientRectsNoise: true,
  speechVoicesNoise: true,
  mediaDevice: 'Auto',
  mediaDeviceCounts: { mic: 1, spk: 1, cam: 1 }, // Media Device > Edit
  
  webglMetadata: 'Real',
  webglVendor: 'Google Inc. (NVIDIA)',
  webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)',
  webgpu: 'Based on WebGL',
  
  // Spoofed by default; the real machine shows only when the user sets a field to "Real".
  // Concrete values are randomized per profile in openCreate().
  cpuType: 'Custom',
  cpuCores: '8',
  ramType: 'Custom',
  ramGb: '16',
  // Generated by main for the profile's OS, unique in the workspace (requestDeviceIdentity).
  deviceNameType: 'Custom',
  deviceName: '',
  macAddressType: 'Custom',
  macAddress: '',
  
  doNotTrack: 'Default',
  portScanProtection: 'Close',
  hardwareAcceleration: 'Default',
  disableTls: 'Close',
  launchArgs: '',

  advancedExt: 'Team',
  advancedSync: 'Global',
  syncItems: { cookie: true, passwords: true, bookmarks: true, localStorage: true, indexedDB: true, extensionData: true, history: false },
  advancedBrowser: 'Global',
  browserSettings: {
    searchEngine: 'default',
    engineVersion: 'auto',
    matchTimezone: true, allowChromeSignIn: false, offerTranslate: false, disableDevTools: false, disableExtInstall: false,
    enableVirtualCamera: false, enableMobileSim: false, startPage: 'auto', onlyOpenWithProxy: false,
    onlyOpenExtLoaded: false, checkCountryMatch: false, secureAccess: false, disableVideos: false, disableImagesLimit: '0',
    loadExtensions: false
  },
  randomFingerprint: false,
};

// Brand names, so they are not translated. Ids match src/main/searchEngines.js.
const SEARCH_ENGINE_OPTIONS = [
  { id: 'google', name: 'Google' }, { id: 'bing', name: 'Bing' }, { id: 'duckduckgo', name: 'DuckDuckGo' },
  { id: 'yahoo', name: 'Yahoo' }, { id: 'yandex', name: 'Yandex' }, { id: 'brave', name: 'Brave Search' },
  { id: 'ecosia', name: 'Ecosia' }, { id: 'startpage', name: 'Startpage' }
];

// Bulk-tag dialog; useDialog adds Escape, focus trap and scroll lock.
function TagModal({ onClose, count, tagInput, setTagInput, allTags, bulkBusy, onAssign }) {
  const { t } = useTranslation('profiles');
  const { dialogRef } = useDialog({ onClose, closeOnEscape: !bulkBusy });
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('tagModal.ariaLabel')} tabIndex={-1} className="w-full max-w-sm rounded-xl border border-border bg-card shadow-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-foreground">{t('tagModal.title', { count })}</h3>
        <p className="text-xs text-muted-foreground mt-1">{t('tagModal.subtitle')}</p>
        <input
          list="sg-all-tags"
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          placeholder={t('tagModal.placeholder')}
          className="mt-4 w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary"
        />
        <datalist id="sg-all-tags">{allTags.map((t) => <option key={t} value={t} />)}</datalist>
        <div className="mt-4 flex gap-2 justify-end">
          <Button size="sm" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="sm" variant="secondary" disabled={bulkBusy || !tagInput.trim()} onClick={() => onAssign('remove')}>{t('tagModal.remove')}</Button>
          <Button size="sm" variant="primary" disabled={bulkBusy || !tagInput.trim()} onClick={() => onAssign('add')}>{t('tagModal.add')}</Button>
        </div>
      </div>
    </div>
  );
}

function RenameModal({ onClose, count, renamePrefix, setRenamePrefix, renameStart, setRenameStart, bulkBusy, onRename }) {
  const { t } = useTranslation('profiles');
  const { dialogRef } = useDialog({ onClose, closeOnEscape: !bulkBusy });
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('renameModal.ariaLabel')} tabIndex={-1} className="w-full max-w-sm rounded-xl border border-border bg-card shadow-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-foreground">{t('renameModal.title', { count })}</h3>
        <p className="text-xs text-muted-foreground mt-1">{t('renameModal.subtitle')}</p>
        <div className="mt-4 flex gap-2">
          <input value={renamePrefix} onChange={(e) => setRenamePrefix(e.target.value)} placeholder={t('renameModal.prefixPlaceholder')} className="flex-1 bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary" />
          <input type="number" min={0} value={renameStart} onChange={(e) => setRenameStart(Number(e.target.value) || 0)} className="w-20 bg-input-background border border-border rounded px-2 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary" title={t('renameModal.startNumber')} />
        </div>
        {renamePrefix.trim() && (
          <p className="mt-2 text-xs text-muted-foreground">{t('renameModal.preview')} <span className="text-foreground font-medium">{renamePrefix.trim()} {Number(renameStart) || 0}</span>, {renamePrefix.trim()} {(Number(renameStart) || 0) + 1}, …</p>
        )}
        <div className="mt-4 flex gap-2 justify-end">
          <Button size="sm" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="sm" variant="primary" disabled={bulkBusy || !renamePrefix.trim()} onClick={onRename}>{t('renameModal.rename')}</Button>
        </div>
      </div>
    </div>
  );
}

// Sources: whole pool, a group, unassigned only, or a pasted list. Modes: unique 1:1, round-robin,
// one-to-all, shuffle the existing proxies, or clear them.
function ProxyReassignModal({ onClose, count, allProxies, proxyGroups, bulkBusy, onApply }) {
  const { t } = useTranslation('profiles');
  const { dialogRef } = useDialog({ onClose, closeOnEscape: !bulkBusy });
  const [mode, setMode] = useState('unique');   // unique | pool | single | shuffle | clear
  const [source, setSource] = useState('all');  // all | unassigned | group | paste
  const [groupId, setGroupId] = useState('');
  const [proxyId, setProxyId] = useState('');
  const [proxyList, setProxyList] = useState('');
  const [proxyType, setProxyType] = useState('HTTP');
  const [verify, setVerify] = useState(false);

  const needsSource = mode === 'unique' || mode === 'pool';
  const canApply = !bulkBusy && (
    (mode === 'shuffle' || mode === 'clear') ? true
      : mode === 'single' ? Boolean(proxyId)
      : source === 'group' ? Boolean(groupId)
      : source === 'paste' ? Boolean(proxyList.trim())
      : true
  );

  function apply() {
    if (!canApply) return;
    const payload = { mode };
    if (mode === 'single') payload.proxyId = Number(proxyId);
    if (needsSource) {
      payload.source = source;
      if (source === 'group') payload.proxyGroupId = Number(groupId);
      if (source === 'paste') { payload.proxyList = proxyList; payload.proxyType = proxyType; }
      payload.verifyProxies = verify;
    }
    onApply(payload);
  }

  const MODES = ['unique', 'pool', 'single', 'shuffle', 'clear'];
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t('reassignModal.ariaLabel')} tabIndex={-1} className="w-full max-w-md rounded-xl border border-border bg-card shadow-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-foreground">{t('reassignModal.title', { count })}</h3>
        <p className="text-xs text-muted-foreground mt-1">{t('reassignModal.subtitle')}</p>

        <label className="block mt-4 text-[11px] uppercase tracking-wide font-semibold text-muted-foreground">{t('reassignModal.modeLabel')}</label>
        <Select value={mode} onChange={(e) => setMode(e.target.value)} className="mt-1.5 w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary">
          {MODES.map((m) => <option key={m} value={m}>{t(`reassignModal.modes.${m}`)}</option>)}
        </Select>

        {needsSource && (
          <>
            <label className="block mt-3 text-[11px] uppercase tracking-wide font-semibold text-muted-foreground">{t('reassignModal.sourceLabel')}</label>
            <Select value={source} onChange={(e) => setSource(e.target.value)} className="mt-1.5 w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary">
              <option value="all">{t('reassignModal.sources.all')}</option>
              <option value="unassigned">{t('reassignModal.sources.unassigned')}</option>
              <option value="group">{t('reassignModal.sources.group')}</option>
              <option value="paste">{t('reassignModal.sources.paste')}</option>
            </Select>
            {source === 'group' && (
              <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} className="mt-2 w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary">
                <option value="">{t('reassignModal.pickGroup')}</option>
                {proxyGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </Select>
            )}
            {source === 'paste' && (
              <div className="mt-2 space-y-2">
                <textarea value={proxyList} onChange={(e) => setProxyList(e.target.value)} rows={4} placeholder={t('reassignModal.pastePlaceholder')} className="w-full bg-input-background border border-border rounded px-3 py-2 text-xs font-mono text-foreground outline-none focus:border-primary resize-y" />
                <Select value={proxyType} onChange={(e) => setProxyType(e.target.value)} className="w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary">
                  <option value="HTTP">HTTP</option>
                  <option value="SOCKS5">SOCKS5</option>
                </Select>
              </div>
            )}
            <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} className="accent-primary" /> {t('reassignModal.verify')}
            </label>
          </>
        )}

        {mode === 'single' && (
          <>
            <label className="block mt-3 text-[11px] uppercase tracking-wide font-semibold text-muted-foreground">{t('reassignModal.proxyLabel')}</label>
            <Select value={proxyId} onChange={(e) => setProxyId(e.target.value)} className="mt-1.5 w-full bg-input-background border border-border rounded px-3 py-2 text-sm text-foreground outline-none focus:border-primary">
              <option value="">{t('reassignModal.pickProxy')}</option>
              {allProxies.map((p) => <option key={p.id} value={p.id}>{p.name || `${p.host}:${p.port}`}</option>)}
            </Select>
          </>
        )}

        {(mode === 'shuffle' || mode === 'clear') && (
          <p className="mt-3 text-xs text-muted-foreground">{mode === 'shuffle' ? t('reassignModal.shuffleNote') : t('reassignModal.clearNote')}</p>
        )}

        <div className="mt-5 flex gap-2 justify-end">
          <Button size="sm" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="sm" variant={mode === 'clear' ? 'danger' : 'primary'} disabled={!canApply} onClick={apply}>{t('reassignModal.apply')}</Button>
        </div>
      </div>
    </div>
  );
}

export default function ProfilesPage() {
  const planUsage = usePlanUsage();
  const { t } = useTranslation('profiles');
  const { t: tc } = useTranslation('captcha');
  // Role-aware buttons: an action the member may not do is disabled with the role it needs. Row
  // actions that change a profile are also off for a profile shared "use only" (row.canEdit).
  const perm = usePermissions();
  const [profiles, setProfiles] = useState([]);
  const [search, setSearch] = useState('');
  // The search the current `profiles` list was loaded for. Search is server-side, so the selection
  // prune must run when the new rows arrive, not when the input changes.
  const [loadedSearch, setLoadedSearch] = useState('');
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  
  const [view, setView] = useState('list');
  const [activeTab, setActiveTab] = useState('General');
  const [pd, setPd] = useState(initialProfileData);
  // Anti-detect engine versions this system has in the catalog (Advanced tab "Engine version"), newest first.
  const [engineVersions, setEngineVersions] = useState([]);
  useEffect(() => {
    let alive = true;
    softglazeApi.browsers.antidetectEngineList()
      .then((list) => { if (alive && Array.isArray(list)) setEngineVersions(list.filter((e) => e.available).map((e) => e.version)); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const [checkingProxy, setCheckingProxy] = useState(false);
  const [showProxyPass, setShowProxyPass] = useState(false);
  const [proxyResult, setProxyResult] = useState(null);

  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [launchQueue, setLaunchQueue] = useState(false); // true = feed the selection through a queue
  // Profiles the queue keeps open at once; each slot frees when its browser closes. 1 = one at a time.
  const [launchQueueWidth, setLaunchQueueWidth] = useState(1);
  const [launchProgress, setLaunchProgress] = useState(null); // { done, total } during a bulk launch
  const [launchPaused, setLaunchPaused] = useState(false); // queue paused between profiles
  // Profiles that launched without the proxy's timezone because the geo lookup failed.
  // { [profileId]: true }
  const [geoWarnings, setGeoWarnings] = useState({});
  // Click-to-rename: the profile being renamed, its draft name, and what went wrong.
  const [renamingId, setRenamingId] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [copied2fa, setCopied2fa] = useState(null); // profileId whose code was just copied
  const [leakProfile, setLeakProfile] = useState(null);
  const [captchaProfile, setCaptchaProfile] = useState(null);
  const [captchaScores, setCaptchaScores] = useState({});
  const [warmStats, setWarmStats] = useState({}); // profileId -> { runs, lastAt } from the warm-up
  const [cookieProfile, setCookieProfile] = useState(null);
  const [loadingCookies, setLoadingCookies] = useState(false);
  // Cookie text that is already in the profile (loaded with "Load this profile's saved cookies"),
  // so saving does not import the same cookies again.
  const [cookieBaseline, setCookieBaseline] = useState('');
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  // { id, enabled } of the rotation pool as it was when the editor opened this profile.
  const rotationLoadedRef = useRef(null);
  const [showBrowserManager, setShowBrowserManager] = useState(false);
  const [rotationProfile, setRotationProfile] = useState(null);
  const [rotatingIpId, setRotatingIpId] = useState(null); // profile whose proxy is getting a new IP
  const [envProfile, setEnvProfile] = useState(null);
  const [previewDraft, setPreviewDraft] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showQuickGen, setShowQuickGen] = useState(false);
  // Import / Export popovers in the header: 'import' | 'export' | null.
  const navigate = useNavigate();
  const [ioMenu, setIoMenu] = useState(null);
  const [ioBusy, setIoBusy] = useState(false);
  const [exportScope, setExportScope] = useState('all'); // 'all' | 'selected'
  const [exportFormat, setExportFormat] = useState('xlsx'); // 'xlsx' | 'csv'
  const [activityProfile, setActivityProfile] = useState(null);
  const [groups, setGroups] = useState([]);
  const [allTags, setAllTags] = useState([]);
  const [allProxies, setAllProxies] = useState([]); // the paid pool
  const [freeProxies, setFreeProxies] = useState([]); // free public proxies, listed apart from the pool
  const [proxyGroups, setProxyGroups] = useState([]);
  const [runningIds, setRunningIds] = useState(() => new Set());
  const [locks, setLocks] = useState({}); // profileId -> { memberName, mine } (in-use-by-another-member)
  const [installedBrowsers, setInstalledBrowsers] = useState([]);
  // The installed Google Chrome ({ major, version }), which "Auto" launches when there is one.
  const [realChrome, setRealChrome] = useState(null);
  // Each OS's standard fonts, the Fonts > Custom starting list (from main).
  const [fontDefaults, setFontDefaults] = useState(null);
  // { id, os } the device name and MAC were last generated for, so an OS change gets a new pair.
  const identityOsRef = useRef({ id: undefined, os: undefined });
  const [filterGroup, setFilterGroup] = useState('all');
  const [filterTags, setFilterTags] = useState([]); // several tags at once ...
  const [filterTagMode, setFilterTagMode] = useState('any'); // ... any of them, or all of them
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [tagSummary, setTagSummary] = useState([]); // [{ name, count, color }] from main
  const [showTagManager, setShowTagManager] = useState(false);
  const [showMoveGroup, setShowMoveGroup] = useState(false);
  const [showWindowMode, setShowWindowMode] = useState(false);
  const [filterProxy, setFilterProxy] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [captchaFilter, setCaptchaFilter] = useState('all');
  const [captchaSort, setCaptchaSort] = useState('');
  const [preLaunch, setPreLaunch] = useState(null);
  const [showTagModal, setShowTagModal] = useState(false);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [showReassignModal, setShowReassignModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [compareProfiles, setCompareProfiles] = useState(null); // profiles being compared
  const [filterPresets, setFilterPresets] = useState([]);
  const [showPresetName, setShowPresetName] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [renamePrefix, setRenamePrefix] = useState('');
  const [renameStart, setRenameStart] = useState(1);

  const filteredProfiles = useMemo(() => {
    let list = profiles;
    if (filterGroup === 'ungrouped') list = list.filter((p) => p.groupId == null);
    else if (filterGroup !== 'all') list = list.filter((p) => p.groupId === Number(filterGroup));
    if (filterTags.length) list = list.filter((p) => matchesTagFilter(p.tags, filterTags, filterTagMode));
    if (filterProxy === 'none') list = list.filter((p) => !p.proxyId);
    else if (filterProxy) list = list.filter((p) => p.proxyId === Number(filterProxy));
    if (filterStatus === 'running') list = list.filter((p) => runningIds.has(p.id));
    else if (filterStatus === 'proxied') list = list.filter((p) => !!p.proxyId);
    else if (filterStatus === 'direct') list = list.filter((p) => !p.proxyId);
    else if (filterStatus === 'used') list = list.filter((p) => (p.launchCount > 0 || p.lastUsedAt));
    else if (filterStatus === 'unused') list = list.filter((p) => !(p.launchCount > 0 || p.lastUsedAt));
    if (captchaFilter !== 'all') {
      list = list.filter((p) => {
        const s = captchaScores[p.id];
        if (!s) return false;
        return captchaFilter === 'fixable' ? fixAllActions(s).length > 0 : s.level === captchaFilter;
      });
    }
    if (captchaSort) {
      // Highest risk = lowest score. Profiles not scored yet go last either way.
      const dir = captchaSort === 'risk-desc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const sa = captchaScores[a.id];
        const sb = captchaScores[b.id];
        if (!sa || !sb) return (sa ? -1 : 0) + (sb ? 1 : 0);
        return dir * (sa.score - sb.score);
      });
    }
    return list;
  }, [profiles, filterGroup, filterTags, filterTagMode, filterProxy, filterStatus, runningIds, captchaFilter, captchaSort, captchaScores]);

  // When the filter changes, drop selected ids that are no longer visible, so a bulk action never
  // touches hidden rows. Keyed on filter inputs only, so a background refresh keeps the selection.
  const visibleProfileIdsRef = useRef(null);
  visibleProfileIdsRef.current = filteredProfiles;
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set((visibleProfileIdsRef.current || []).map((x) => x.id));
      const next = new Set();
      prev.forEach((id) => { if (visible.has(id)) next.add(id); });
      return next.size === prev.size ? prev : next;
    });
  }, [filterGroup, filterTags, filterTagMode, filterProxy, filterStatus, captchaFilter, loadedSearch]);

  // Selected ids still visible under the current filters and search, in table order. Bulk handlers
  // use this, never the raw set, so hidden rows are never launched, tagged or deleted.
  function visibleSelectedIds() {
    return intersectSelection(selectedIds, filteredProfiles);
  }

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const pageCount = pageSize === Infinity ? 1 : Math.max(1, Math.ceil(filteredProfiles.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pagedProfiles = pageSize === Infinity ? filteredProfiles : filteredProfiles.slice((safePage - 1) * pageSize, safePage * pageSize);
  useEffect(() => { setPage(1); }, [filterGroup, filterTags, filterTagMode, filterProxy, filterStatus, captchaFilter, captchaSort, pageSize]);

  // CAPTCHA scores for the rows on screen, or for every profile while filtering or sorting by risk;
  // refreshed whenever the list reloads.
  const needAllScores = captchaFilter !== 'all' || captchaSort !== '';
  const scoreIdsKey = (needAllScores ? profiles : pagedProfiles).map((p) => p.id).join(',');
  useEffect(() => {
    if (!scoreIdsKey) return undefined;
    let cancelled = false;
    const ids = scoreIdsKey.split(',').map(Number);
    (async () => {
      for (let i = 0; i < ids.length && !cancelled; i += 500) {
        try {
          const res = await softglazeApi.profiles.captchaScores(ids.slice(i, i + 500));
          if (!cancelled && res && res.scores) setCaptchaScores((prev) => ({ ...prev, ...res.scores }));
        } catch (e) { /* an unscored row keeps the plain shield */ }
      }
    })();
    return () => { cancelled = true; };
  }, [scoreIdsKey, profiles]);

  // Warm-up counts for the age badge, for the rows on screen.
  const pagedIdsKey = pagedProfiles.map((p) => p.id).join(',');
  useEffect(() => {
    if (!pagedIdsKey) return undefined;
    let cancelled = false;
    softglazeApi.profiles.warmStats(pagedIdsKey.split(',').map(Number))
      .then((res) => { if (!cancelled && res && res.stats) setWarmStats((prev) => ({ ...prev, ...res.stats })); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [pagedIdsKey, profiles]);

  const totalCount = profiles.length;
  const runningCount = useMemo(
    () => profiles.filter((p) => runningIds.has(p.id)).length,
    [profiles, runningIds]
  );
  const proxiedCount = useMemo(
    () => profiles.filter((p) => !!p.proxyId || !!p.proxyInfoString).length,
    [profiles]
  );
  
  const isEditing = Boolean(pd.id);
  const tabs = ['General', 'Proxy', 'Platform', 'Fingerprint', 'Advanced']; 

  // hostOs comes from preload, no IPC. Warn when the profile claims a different OS than the host;
  // the generator defaults to the host for this reason.
  const hostOs = (typeof window !== 'undefined' && window.softglaze && window.softglaze.hostOs) || 'Windows';
  const crossOsWarning = Boolean(pd.os) && pd.os !== hostOs;
  const filteredUAGroups = USER_AGENT_GROUPS.filter(g => g.platforms.includes(pd.os));

  const loadSeq = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const [profs, grps, tgs, tagInfo, pxs, sess, lockMap, pgs, freePxs] = await Promise.all([
        softglazeApi.profiles.list({ search }),
        softglazeApi.groups.list(),
        softglazeApi.tags.list(),
        softglazeApi.tags.summary().catch(() => []),
        softglazeApi.proxies.list({ scope: 'paid' }),
        softglazeApi.sessions.list(),
        softglazeApi.profiles.getLocks().catch(() => ({})),
        softglazeApi.proxyGroups.list().catch(() => []),
        softglazeApi.proxies.list({ scope: 'free' }).catch(() => [])
      ]);
      // Ignore a stale response: a slow broad search can resolve after a faster narrow one.
      if (seq !== loadSeq.current) return;
      setProfiles(profs);
      setLoadedSearch(search); setLoadedOnce(true);
      setGroups(grps);
      setAllTags(tgs);
      setTagSummary(Array.isArray(tagInfo) ? tagInfo : []);
      setAllProxies(pxs);
      setFreeProxies(Array.isArray(freePxs) ? freePxs : []);
      setProxyGroups(Array.isArray(pgs) ? pgs : []);
      setRunningIds(new Set((sess || []).map((sx) => Number(sx.id))));
      setLocks(lockMap || {});
    } catch (err) { if (seq === loadSeq.current) setError(err.message); }
  }, [search]);

  // Debounce only the search-driven reload (each reload makes 8 IPC calls); direct loadData() calls
  // after mutations stay immediate, and loadSeq drops stragglers.
  useEffect(() => {
    const h = setTimeout(() => { loadData(); }, 200);
    return () => clearTimeout(h);
  }, [loadData]);

  // Learn the host core count once so generated profiles never spoof that exact value (see HOST_CORES).
  useEffect(() => {
    softglazeApi.system.getInfo().then((i) => { if (i && i.cpuCount) HOST_CORES = i.cpuCount; }).catch(() => {});
  }, []);

  // Keep the running indicator / Stop button in sync. Sessions also end when the
  // user closes the browser window directly, so poll instead of relying only on
  // launch/close handlers.
  const refreshSessions = useCallback(async () => {
    try {
      const [sess, lockMap] = await Promise.all([
        softglazeApi.sessions.list(),
        softglazeApi.profiles.getLocks().catch(() => ({}))
      ]);
      setRunningIds(new Set((sess || []).map((sx) => Number(sx.id))));
      setLocks(lockMap || {});
    } catch (e) { /* transient */ }
  }, []);

  useEffect(() => {
    const t = setInterval(refreshSessions, 4000);
    return () => clearInterval(t);
  }, [refreshSessions]);

  useEffect(() => {
    if (!softglazeApi.profiles.onBulkLaunchProgress) return undefined;
    const off = softglazeApi.profiles.onBulkLaunchProgress((p) => {
      if (!p) return;
      if (p.phase === 'start') { setLaunchProgress({ done: 0, total: p.total }); setLaunchPaused(false); return; }
      if (p.phase === 'launched') {
        setLaunchProgress((prev) => ({ done: p.done, total: p.total, paused: prev ? prev.paused : false }));
        if (p.ok && p.geoDegraded && p.id != null) setGeoWarnings((prev) => ({ ...prev, [p.id]: true }));
        refreshSessions();
        return;
      }
      if (p.phase === 'control') {
        setLaunchPaused(Boolean(p.paused));
        // Build a fresh object when there is no previous state, so a remounted page recovers the
        // progress badge from a pause/resume frame.
        setLaunchProgress((prev) => (prev
          ? { ...prev, paused: Boolean(p.paused) }
          : { done: Number(p.done) || 0, total: Number(p.total) || 0, paused: Boolean(p.paused) }));
        return;
      }
      if (p.phase === 'done') { setLaunchProgress(null); setLaunchPaused(false); refreshSessions(); }
    });
    return off;
  }, [refreshSessions]);

  // On mount, re-attach to a bulk queue still running in main: progress is broadcast-only and may
  // not arrive until the current browser closes, leaving no Stop/Pause/Resume controls meanwhile.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const st = await softglazeApi.profiles.bulkLaunchStatus();
        if (!alive || !st || !st.active) return;
        setLaunchProgress({ done: Number(st.done) || 0, total: Number(st.total) || 0, paused: Boolean(st.paused) });
        setLaunchPaused(Boolean(st.paused));
        // Restore the queue settings so the controls reflect the run in flight.
        if (st.queue) { setLaunchQueue(true); setLaunchQueueWidth(Number(st.width) || 1); }
        // Restore the queued ids so the selection-gated bulk bar reappears for the same profiles.
        if (Array.isArray(st.ids) && st.ids.length) setSelectedIds(new Set(st.ids));
      } catch (e) { /* no queue running, or an older preload without the channel */ }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    softglazeApi.settings.getGlobal()
      .then((g) => { if (Array.isArray(g?.profileFilters)) setFilterPresets(g.profileFilters); })
      .catch(() => {});
  }, []);

  // Installed Chrome builds, so the version picker offers only versions that launch a real binary.
  const refreshInstalledBrowsers = useCallback(() => {
    softglazeApi.system.listBrowsers()
      .then((r) => {
        setInstalledBrowsers(r && Array.isArray(r.browsers) ? r.browsers : []);
        setRealChrome(r && r.realChrome && r.realChrome.major ? r.realChrome : null);
      })
      .catch(() => { setInstalledBrowsers([]); setRealChrome(null); });
  }, []);
  useEffect(() => { refreshInstalledBrowsers(); }, [refreshInstalledBrowsers]);
  useEffect(() => {
    softglazeApi.profiles.editorOptions()
      .then((r) => { if (r && r.fonts) setFontDefaults(r.fonts); })
      .catch(() => { /* Custom fonts then start from an empty list (main uses the OS's standard set) */ });
  }, []);

  async function handleQuickGenerate(config, onProgress) {
    const { runId, count, baseName, startIndex, groupId, newGroupName, os, randomize, proxyMode, pasted, startupUrls, proxySource, proxySpeed, proxyBlacklist, browser, screenMode, screenSize, advanced, tags, windowMode } = config;
    if (onProgress) onProgress(0, count);
    // proxySource: '' = the paid pool, 'group:<id>', 'provider:<key>', or 'free' (free proxies only).
    const { proxySource: source, proxyGroupId, provider } = quickGenProxyFields(proxySource);
    // The server-side generator enforces batch invariants: a unique proxy per profile (capped at
    // availability), unique fingerprints, and an even Chrome-version spread.
    const result = await softglazeApi.profiles.batchGenerate({
      runId, // progress frames and Cancel are matched to this run
      count,
      prefix: baseName,
      startIndex,
      os,
      deviceClass: /android|mobile/i.test(String(os)) ? 'mobile' : 'desktop',
      browser, // 'auto' | 'chrome' | 'engine' | 'firefox'
      screenMode, // 'random' | 'host' | 'fixed'
      screenSize, // { width, height } for 'fixed'
      advanced, // the Advanced fingerprint choices (batchOptions.js validates them)
      tags, // optional tags for every profile (comma-separated text; main cleans them)
      windowMode, // 'stacked' to open every window in the deck; 'auto' follows Settings
      randomFingerprint: randomize,
      distributeVersions: randomize,
      startupUrls,
      groupId: groupId && groupId !== 'ungrouped' ? groupId : null,
      newGroupName: newGroupName || null,
      proxyMode, // 'direct' | 'unique' | 'pool' | 'paste'
      proxySource: source, // 'paid' | 'free'
      proxyGroupId,
      provider,
      proxySpeed, // 'any' | 'fast' | 'slow' (pool/unique: pre-filter by latency)
      proxyBlacklist, // 'any' | 'clean' | 'blacklisted' (pool/unique: pre-filter by DNSBL result)
      proxyList: pasted
    });
    if (onProgress) onProgress(result?.createdCount ?? count, count);
    await loadData();
    return result;
  }

  // Import: pick the file here, then the Batch import page shows the rows (and its options) before
  // anything is created; its Commit button is the only thing that creates profiles.
  async function handleImportFile() {
    setError(''); setNotice(''); setIoBusy(true);
    try {
      const result = await softglazeApi.batch.previewProfilesFromSpreadsheet();
      if (!result || result.cancelled) return;
      setIoMenu(null);
      navigate('/batch-import', { state: { preview: result } });
    } catch (err) {
      setError((err && err.message) || t('header.errImport'));
    } finally { setIoBusy(false); }
  }

  function handleDownloadTemplate() {
    // The same columns and sample rows as the Batch import page's template, with a UTF-8 BOM for Excel.
    const blob = new Blob(['﻿' + templateCsv()], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'softglaze-profiles-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleExportFile() {
    setError(''); setNotice(''); setIoBusy(true);
    try {
      const ids = exportScope === 'selected' ? visibleSelectedIds() : null;
      const res = await softglazeApi.batch.exportProfilesToFile(ids ? { format: exportFormat, ids } : { format: exportFormat });
      if (res && res.cancelled) return;
      if (res && res.saved) { setNotice(t('header.exportDone', { path: res.path })); setIoMenu(null); }
    } catch (err) {
      setError((err && err.message) || t('header.errExport'));
    } finally { setIoBusy(false); }
  }

  function openCreate() {
    if (isGuest() && profiles.length >= GUEST_PROFILES) { guestAsk('limit'); return; } // preview build only (lib/guest.mjs)
    const cores = generateCpuCores();
    setPd({
      ...initialProfileData,
      userAgent: 'Auto',
      cpuType: 'Custom', cpuCores: cores,
      ramType: 'Custom', ramGb: generateRamGb(cores),
      deviceNameType: 'Custom', deviceName: '',
      macAddressType: 'Custom', macAddress: ''
    });
    resetEditorExtras();
    requestDeviceIdentity(initialProfileData.os, null);
    setActiveTab('General');
    setView('editor');
    setError('');
  }

  // Editor state that lives outside pd: the check result, the inline new-group form, the cookie
  // baseline and the rotation pool loaded for the profile being edited.
  function resetEditorExtras() {
    setProxyResult(null);
    setNewGroupOpen(false); setNewGroupName('');
    setCookieBaseline('');
    rotationLoadedRef.current = null;
    identityOsRef.current = { id: undefined, os: undefined };
  }

  // A device name and MAC for the OS that no other profile uses, generated by main. Only the given
  // fields are replaced, and only while the editor still shows the same profile. If it fails, main
  // gives a profile saved without them its own pair.
  function requestDeviceIdentity(os, profileId, fields = ['deviceName', 'macAddress']) {
    softglazeApi.profiles.generateIdentity(os, profileId).then((r) => {
      if (!r) return;
      setPd((prev) => {
        if ((prev.id || null) !== (profileId || null)) return prev;
        const next = { ...prev };
        if (fields.includes('deviceName') && r.deviceName) next.deviceName = r.deviceName;
        if (fields.includes('macAddress') && r.macAddress) next.macAddress = r.macAddress;
        return next;
      });
    }).catch(() => { /* main fills a missing pair on save */ });
  }

  function openEdit(profile) {
    let pHost = '', pPort = '', pUser = '', pPass = '';
    if (profile.proxyInfoString) {
      const parts = profile.proxyInfoString.split(':');
      pHost = parts[0] || ''; pPort = parts[1] || ''; pUser = parts[2] || ''; pPass = parts[3] || '';
    }

    setPd({ 
      ...initialProfileData, 
      ...profile,
      id: profile.id, 
      name: profile.title || '',
      remark: profile.notes || '',
      // Only a UA the user picked shows as picked; a profile on Auto keeps its generated UA for saving.
      userAgentMode: profile.userAgentMode === 'Custom' ? 'Custom' : 'Auto',
      userAgent: profile.userAgentMode === 'Custom' ? (profile.userAgent || 'Auto') : 'Auto',
      autoUserAgent: profile.userAgentMode === 'Custom' ? '' : (profile.userAgent && profile.userAgent !== 'Auto' ? profile.userAgent : ''),
      // What these stored values launch as: "Proxy UDP" is Forward, "Open"/"Close" are On/Off.
      webrtc: webrtcModeOf(profile.webrtc),
      hardwareAcceleration: hardwareAccelerationChoice(profile.hardwareAcceleration),
      fontsList: parseFontList(profile.fontsList || []),
      mediaDeviceCounts: parseMediaCounts(profile.mediaDeviceCounts),
      groupId: profile.groupId != null ? String(profile.groupId) : '',
      tags: tagsToInput(profile.tags),
      cookie: '',
      startupUrls: profile.startupUrls || '',
      platformAccounts: profile.platformAccounts || [],
      proxyHost: pHost, proxyPort: pPort, proxyUser: pUser, proxyPass: pPass,
      proxyType: profile.proxyType || 'HTTP',
      // Older or imported profiles may store on/off or 1/0 (or nothing): show and save the editor's word.
      doNotTrack: doNotTrackChoice(profile.doNotTrack),
      // Merge over the defaults so newly added keys (e.g. loadExtensions) always have a boolean,
      // keeping checkboxes controlled and letting the flag round-trip on save.
      browserSettings: { ...initialProfileData.browserSettings, ...(profile.browserSettings || {}) },
      // Pre-select the linked saved proxy so re-saving keeps PROFILE_PROXY instead of reverting to DIRECT.
      proxySetting: profile.proxyId ? 'Saved Proxies' : 'Custom',
      selectedSavedProxy: profile.proxyId ? String(profile.proxyId) : ''
    });
    resetEditorExtras();
    // A profile without a usable device name or MAC (made before 1.0.26) gets a new one to save.
    const missingIdentity = [];
    if (!/^real$/i.test(String(profile.deviceNameType || '')) && deviceNameError(profile.deviceName, profile.os)) missingIdentity.push('deviceName');
    if (!/^real$/i.test(String(profile.macAddressType || '')) && macAddressError(profile.macAddress)) missingIdentity.push('macAddress');
    if (missingIdentity.length) requestDeviceIdentity(profile.os, profile.id, missingIdentity);
    // A profile with an enabled rotation pool opens on "Rotating Proxy" with its pool ticked, so a
    // save keeps it, and switching to another setting turns the pool off (see handleSaveProfile).
    const editId = profile.id;
    softglazeApi.proxies.getRotation(editId).then((cfg) => {
      const enabled = Boolean(cfg && cfg.enabled && Array.isArray(cfg.proxyIds) && cfg.proxyIds.length);
      rotationLoadedRef.current = { id: editId, enabled };
      if (!enabled) return;
      setPd((prev) => (prev.id !== editId ? prev : {
        ...prev,
        proxySetting: 'Rotating Proxy',
        rotationMode: cfg.mode === 'random' ? 'random' : 'round-robin',
        rotationProxyIds: cfg.proxyIds.map((id) => String(id))
      }));
    }).catch(() => { /* no rotation info: the editor shows the profile's own proxy */ });
    setActiveTab('General');
    setView('editor');
    setError('');
  }

  function closeEditor() { 
    setView('list'); setPd(initialProfileData); setError('');
  }

  const updatePd = (k, v) => {
    setPd(prev => {
      const nextState = { ...prev, [k]: v };
      if (k === 'os') {
        const newOsObj = OS_PLATFORMS.find(o => o.id === v);
        nextState.osVersion = newOsObj.versions[0];
        nextState.uaCategory = 'All'; nextState.userAgent = 'Auto';
        nextState.userAgentMode = 'Auto'; nextState.autoUserAgent = '';
        // Device class, GPU and screen follow the platform: Android gets a touchscreen, small high-DPR
        // screen and mobile GPU, so the leak check does not flag a mobile UA with a desktop GPU.
        if (v === 'Android') {
          nextState.deviceClass = 'mobile';
          nextState.resolutionType = 'Custom';
          nextState.resolutionW = '412';
          nextState.resolutionH = '915';
          nextState.webglMetadata = 'Custom';
          nextState.webglVendor = 'Google Inc. (ARM)';
          nextState.webglRenderer = 'ANGLE (ARM, Mali-G710 MC10, OpenGL ES 3.2)';
        } else {
          nextState.deviceClass = 'desktop';
          // Coming back from a mobile selection - restore a desktop GPU/screen.
          if (prev.deviceClass === 'mobile') {
            nextState.resolutionType = 'Random';
            nextState.resolutionW = '1920';
            nextState.resolutionH = '1080';
            nextState.webglMetadata = 'Real';
            nextState.webglVendor = 'Google Inc. (NVIDIA)';
            nextState.webglRenderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)';
          }
        }
      }
      if (k === 'browserCore') nextState.browserVersion = 'Auto';
      if (k === 'uaCategory') { nextState.userAgent = 'Auto'; nextState.userAgentMode = 'Auto'; }
      if (k === 'userAgent') nextState.userAgentMode = v === 'Auto' ? 'Auto' : 'Custom';
      // Custom fonts start from the standard fonts of the profile's OS.
      if (k === 'fontsType' && v === 'Custom' && !parseFontList(prev.fontsList).length && fontDefaults) {
        nextState.fontsList = (fontDefaults[fontOsKey(prev.os)] || []).slice();
      }
      return nextState;
    });
  };

  // Changing the OS gives the profile a device name and MAC in that OS's style (Custom ones only).
  useEffect(() => {
    if (view !== 'editor') return;
    const prev = identityOsRef.current;
    identityOsRef.current = { id: pd.id, os: pd.os };
    if (prev.id !== pd.id || prev.os === undefined || prev.os === pd.os) return;
    const fields = [];
    if (!/^real$/i.test(String(pd.deviceNameType || ''))) fields.push('deviceName');
    if (!/^real$/i.test(String(pd.macAddressType || ''))) fields.push('macAddress');
    if (fields.length) requestDeviceIdentity(pd.os, pd.id, fields);
  }, [view, pd.id, pd.os]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateNestedPd = (category, k, v) => {
    setPd(prev => ({ ...prev, [category]: { ...prev[category], [k]: v } }));
  };

  // Engine row (Chromium): engineMode lives in browserSettings (no schema change). 'chrome' = standard Chrome
  // even when the Settings toggle is on, 'engine' = the anti-detect engine, 'auto' = follow Settings. A
  // profile saved before engineMode existed shows 'engine' when its antidetectEngine flag is on.
  const storedEngineMode = pd.browserSettings && pd.browserSettings.engineMode;
  const engineMode = storedEngineMode === 'chrome' ? 'chrome'
    : (storedEngineMode === 'engine' || pd.antidetectEngine === true ? 'engine' : 'auto');
  const setEngineMode = (mode) => {
    setPd(prev => ({ ...prev, antidetectEngine: mode === 'engine', browserSettings: { ...prev.browserSettings, engineMode: mode } }));
  };

  const handleRollAgent = () => {
    const newAgent = generateAutoUserAgent(pd.os, pd.uaCategory, Math.floor(Math.random() * 10000), effectiveChromeMajor);
    updatePd('userAgent', newAgent);
  };

  const handleRandomWebGL = () => {
    const vendors = Object.keys(WEBGL_RENDERERS);
    const randomVendor = vendors[Math.floor(Math.random() * vendors.length)];
    const renderers = WEBGL_RENDERERS[randomVendor];
    const randomRenderer = renderers[Math.floor(Math.random() * renderers.length)];
    updatePd('webglVendor', randomVendor);
    updatePd('webglRenderer', randomRenderer);
  };

  const handleProxyPaste = (e) => {
    const pastedText = e.clipboardData.getData('text');
    const parts = pastedText.split(':');
    if (parts.length >= 2 && parts.length <= 4) {
      e.preventDefault();
      setPd(prev => ({ ...prev, proxyHost: parts[0] || '', proxyPort: parts[1] || '', proxyUser: parts[2] || '', proxyPass: parts[3] || '' }));
    }
  };

  const constructProxyString = () => {
    if (!pd.proxyHost) return '';
    let str = `${pd.proxyHost}:${pd.proxyPort}`;
    if (pd.proxyUser) str += `:${pd.proxyUser}`;
    if (pd.proxyUser && pd.proxyPass) str += `:${pd.proxyPass}`;
    return str;
  };

  // Works whether or not the profile is running; offline, the backend reads cookies headlessly.
  async function handleLoadCookies() {
    if (!pd.id) return;
    setLoadingCookies(true);
    setError('');
    try {
      const res = await softglazeApi.profiles.exportCookies(pd.id, 'json');
      updatePd('cookie', res.content || '');
      setCookieBaseline(res.content || ''); // already in the profile: Save does not import it again
      if (!res.count) setError(t('errors.noCookies'));
    } catch (err) {
      setError(err.message || t('errors.loadCookies'));
    } finally {
      setLoadingCookies(false);
    }
  }

  async function handleSaveProfile() {
    if (!pd.name) return setError(t('errors.nameRequired'));
    // Values main would refuse are caught here, on the tab that has them.
    if (!/^real$/i.test(String(pd.deviceNameType || '')) && pd.deviceName && deviceNameError(pd.deviceName, pd.os)) {
      setActiveTab('Fingerprint'); return setError(t(fontOsKey(pd.os) === 'Windows' ? 'fp.deviceNameInvalidWindows' : 'fp.deviceNameInvalid'));
    }
    if (!/^real$/i.test(String(pd.macAddressType || '')) && pd.macAddress && macAddressError(pd.macAddress)) {
      setActiveTab('Fingerprint'); return setError(t(macAddressError(pd.macAddress) === 'multicast' ? 'fp.macMulticast' : 'fp.macInvalid'));
    }
    if (pd.displayLangType === 'Custom' && !normalizeLocaleTag(pd.displayLangCustom)) {
      setActiveTab('Fingerprint'); return setError(t('fp.displayLanguageInvalid'));
    }
    const rotating = pd.proxySetting === 'Rotating Proxy';
    const rotationIds = rotating ? rotationPoolIds(allProxies, pd.rotationProxyIds) : [];
    if (rotating && rotationIds.length === 0) { setActiveTab('Proxy'); return setError(t('errors.rotationEmpty')); }
    // Cookies pasted (or changed) in the Cookie box are checked before anything is saved.
    const cookieText = String(pd.cookie || '').trim();
    const cookieCheck = cookieText && cookieText !== String(cookieBaseline || '').trim() ? checkEditorCookies(cookieText) : { empty: true };
    if (cookieCheck.error) { setActiveTab('General'); return setError(t(`cookieErrors.${cookieCheck.error}`)); }
    if (cookieCheck.format && String(pd.browserCore).toLowerCase() === 'firefox') { setActiveTab('General'); return setError(t('cookieErrors.firefox')); }
    setSaving(true);
    try {
      // Auto keeps the profile's generated UA (a new one after an OS change); a picked UA is saved as picked.
      const finalUA = pd.userAgent === 'Auto'
        ? (pd.autoUserAgent || generateAutoUserAgent(pd.os, pd.uaCategory, profiles.length, effectiveChromeMajor))
        : pd.userAgent;
      // Saved, custom and rotating proxies all set a proxy and flip systemProxyBehavior to
      // PROFILE_PROXY; otherwise launch falls back to DIRECT and leaks the real IP. A rotating profile
      // keeps the pool's first proxy as its own, so the Sticky policy (which never rotates) and every
      // check that reads the profile's proxy still see a proxy, never the real IP.
      const proxyRaw = pd.proxySetting === 'Custom' ? constructProxyString() : '';
      const savedProxyId = pd.proxySetting === 'Saved Proxies' && pd.selectedSavedProxy
        ? Number(pd.selectedSavedProxy)
        : (rotating ? rotationIds[0] : null);
      const usingProxy = Boolean(proxyRaw) || Boolean(savedProxyId);

      // cookie goes through profiles.importCookies below; group is the row's relation object.
      const { cookie, group, rotationMode, rotationProxyIds, ...fields } = pd;
      delete fields.autoUserAgent; // editor-only
      delete fields.localProxyProtocol;
      const payload = {
        ...fields,
        title: pd.name,
        notes: pd.remark,
        groupId: pd.groupId ? Number(pd.groupId) : null, // main reads groupId, not a group name
        tags: parseTagInput(pd.tags),                     // main stores an array only
        proxyRaw: proxyRaw || null,
        proxyId: savedProxyId,                 // explicit: links the saved proxy (null clears it)
        systemProxyBehavior: usingProxy ? 'PROFILE_PROXY' : 'DIRECT',
        tagManagement: 0,
        dataDirName: pd.name,
        userAgent: finalUA,
        userAgentMode: pd.userAgent === 'Auto' ? 'Auto' : 'Custom',
        // "Local" is a proxy program on this PC: it is saved as the protocol that program speaks.
        proxyType: pd.proxyType === 'Local' ? pd.localProxyProtocol : pd.proxyType,
        fontsList: parseFontList(pd.fontsList),
        mediaDeviceCounts: parseMediaCounts(pd.mediaDeviceCounts)
      };

      let saved;
      if (isEditing) {
        // Never send dataDirName on an update: it names the on-disk profile folder and seeds the fingerprint,
        // and nothing moves the folder. The backend ignores it too; this avoids a warning on every save.
        const { dataDirName, ...updatePayload } = payload;
        saved = await softglazeApi.profiles.update({ id: pd.id, ...updatePayload });
      } else {
        saved = await softglazeApi.profiles.create(payload);
      }
      const profileId = (saved && saved.id) || pd.id;

      // The profile exists now. A failed follow-up is reported on the list, not in the editor,
      // where a second Save would create the profile again.
      const followUp = [];
      const loaded = rotationLoadedRef.current;
      const rotationWasOn = Boolean(loaded && loaded.enabled && loaded.id === profileId);
      if (rotating || rotationWasOn) {
        try {
          await softglazeApi.proxies.setRotation(rotating
            ? { id: profileId, enabled: true, mode: pd.rotationMode, proxyIds: rotationIds }
            : { id: profileId, enabled: false, mode: pd.rotationMode, proxyIds: [] });
        } catch (err) {
          followUp.push(t(rotating ? 'errors.rotationNotSaved' : 'errors.rotationNotCleared', { reason: err.message || '' }));
        }
      }
      if (cookieCheck.format) {
        try {
          await softglazeApi.profiles.importCookies(profileId, cookieText, cookieCheck.format);
        } catch (err) {
          followUp.push(t('errors.cookiesNotImported', { reason: err.message || '' }));
        }
      }

      closeEditor(); await loadData();
      if (followUp.length) setError(followUp.join(' '));
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  // "+ Add new group": creates the group with the groups API and selects it. A name that already
  // exists (any case) selects that group instead of making a second one.
  async function handleCreateGroup() {
    const name = newGroupName.trim();
    if (!name || creatingGroup) return;
    const existing = groups.find((g) => String(g.name || '').trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      updatePd('groupId', String(existing.id));
      setNewGroupOpen(false); setNewGroupName('');
      return;
    }
    setCreatingGroup(true); setError('');
    try {
      const g = await softglazeApi.groups.create({ name });
      setGroups((prev) => [g, ...prev.filter((x) => x.id !== g.id)]);
      updatePd('groupId', String(g.id));
      setNewGroupOpen(false); setNewGroupName('');
    } catch (err) {
      setError(err.message || t('errors.groupCreate'));
    } finally {
      setCreatingGroup(false);
    }
  }

  // Lists clear mismatches before a launch and lets the user fix them, launch anyway or cancel.
  // Resolves true when the launch should go ahead. A failed check never blocks a launch.
  async function passPreLaunch(ids) {
    let res;
    try { res = await softglazeApi.profiles.prelaunchCheck(ids); } catch (e) { return true; }
    const issues = (res && res.issues) || {};
    const items = ids.filter((id) => issues[id]).map((id) => {
      const row = profiles.find((p) => p.id === id) || {};
      return { profile: { id, title: row.title || `#${id}`, canEdit: row.canEdit }, issues: issues[id] };
    });
    if (!items.length) return true;
    const decision = await new Promise((resolve) => setPreLaunch({ items, resolve }));
    if (decision.stopAsking) {
      try { await softglazeApi.settings.setGlobal({ browser: { checkBeforeLaunch: false } }); } catch (e) { /* the launch still goes ahead */ }
    }
    if (decision.launch && decision.fix) {
      const failures = [];
      for (const it of items) {
        for (const action of [...new Set(it.issues.map((i) => i.fix).filter(Boolean))]) {
          try { await softglazeApi.profiles.captchaFix(it.profile.id, action); }
          catch (err) { failures.push(`${it.profile.title}: ${err.message}`); }
        }
      }
      if (failures.length) setError(failures.join(' · '));
      await loadData();
    }
    setPreLaunch(null);
    return decision.launch;
  }

  async function handleLaunch(profileId) {
    if (!(await passPreLaunch([profileId]))) return;
    try {
      const res = await softglazeApi.profiles.launch(profileId, { startUrl: 'about:blank' });
      // The browser opened without the proxy's timezone: warn, do not block.
      setGeoWarnings((prev) => {
        const next = { ...prev };
        if (res && res.geoDegraded) next[profileId] = true; else delete next[profileId];
        return next;
      });
      // Refresh running state so the row flips to a Stop button immediately.
      await refreshSessions();
    } catch (err) { setError(err.message); }
  }

  // A new exit IP on the profile's own proxy (its vendor's rotation link, or the DataImpulse reset). Main
  // fires it by profile id, so a "use only" share can rotate its proxy without seeing anything secret.
  async function handleRotateIp(p) {
    setRotatingIpId(p.id); setError(''); setNotice('');
    try {
      const r = await softglazeApi.profiles.rotateIp(p.id);
      if (r && r.ok === false) setError(t('row.rotateIpRefused', { title: p.title, status: r.status }));
      else setNotice(t('row.rotateIpDone', { title: p.title }));
      await loadData();
    } catch (err) { setError(err.message); }
    finally { setRotatingIpId(null); }
  }

  // A copy of a "use only" share leaves out its 2FA key and saved logins (main); the button says so.
  const cloneTitle = (p, key) => (p && p.canEdit === false ? `${t(key)}: ${t('permNotes.cloneUseOnlyHint')}` : t(key));

  async function handleClone(profileId, reroll = false) {
    try {
      const copy = await softglazeApi.profiles.clone(profileId, { reroll });
      await loadData();
      // A copy of a profile shared with the member never takes its owner's proxy or group, and a copy of
      // a "use only" share never takes its 2FA key or saved platform logins (main). Say what was left out.
      const left = (copy && copy.leftOut) || {};
      const notes = [];
      if (left.proxy) notes.push(t('permNotes.cloneNoProxy'));
      if (left.group) notes.push(t('permNotes.cloneNoGroup'));
      if (left.twoFactor) notes.push(t('permNotes.cloneNoTwoFactor'));
      if (left.logins) notes.push(t('permNotes.cloneNoLogins'));
      if (notes.length) setError(notes.join(' '));
    } catch (err) { setError(err.message); }
  }

  function handleDelete(profileId, title) {
    setDeleteTarget({ id: profileId, title });
  }

  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleSelectAll() {
    setSelectedIds((prev) => (prev.size === filteredProfiles.length ? new Set() : new Set(filteredProfiles.map((p) => p.id))));
  }
  function clearSelection() { setSelectedIds(new Set()); }

  async function handleBulkLaunch() {
    const ids = visibleSelectedIds();
    if (ids.length === 0) return;
    if (!(await passPreLaunch(ids))) return;
    setBulkBusy(true); setError('');
    // Queue mode holds launchQueueWidth profiles open and opens the next as each closes; otherwise main
    // uses the launch-concurrency cap. The 'done' event clears progress, so a background queue keeps it.
    const opts = launchQueue
      ? { queue: true, concurrency: Math.max(1, Number(launchQueueWidth) || 1) }
      : undefined;
    try { await softglazeApi.profiles.bulkLaunch(ids, opts); await refreshSessions(); }
    catch (err) { setError(err.message); setLaunchProgress(null); setLaunchPaused(false); }
    finally { setBulkBusy(false); }
  }

  // Queue controls are best-effort; a failed control call must never wedge the UI.
  async function pauseQueue() {
    try { if (softglazeApi.profiles.bulkLaunchControl) await softglazeApi.profiles.bulkLaunchControl('pause'); } catch (e) { /* ignore */ }
  }
  async function resumeQueue() {
    try { if (softglazeApi.profiles.bulkLaunchControl) await softglazeApi.profiles.bulkLaunchControl('resume'); } catch (e) { /* ignore */ }
  }
  async function stopQueue() {
    try { if (softglazeApi.profiles.bulkLaunchControl) await softglazeApi.profiles.bulkLaunchControl('stop'); } catch (e) { /* ignore */ }
    setLaunchProgress(null); setLaunchPaused(false);
  }
  async function handleBulkCaptchaFix() {
    const ids = visibleSelectedIds();
    if (ids.length === 0) return;
    if (!window.confirm(tc('bulk.confirm', { count: ids.length }))) return;
    setBulkBusy(true); setError(''); setNotice('');
    try {
      const res = await softglazeApi.profiles.captchaFixBulk(ids);
      const noBetter = res.results.filter((r) => r.errorCode === 'NO_SPARE_PROXY' || r.errorCode === 'NO_BETTER_PROXY').length;
      const failed = res.results.filter((r) => r.error && r.errorCode !== 'NO_SPARE_PROXY' && r.errorCode !== 'NO_BETTER_PROXY');
      const parts = [tc('bulk.done', { changed: res.changed, total: ids.length, swapped: res.swapped })];
      if (noBetter) parts.push(tc('bulk.noBetter', { count: noBetter }));
      setNotice(parts.join(' '));
      if (failed.length) setError(failed.map((r) => `#${r.id}: ${r.error}`).join(' · '));
      setCaptchaScores({});
      await loadData();
    } catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }
  async function handleBulkClose(ids) {
    // No argument uses the selection; a row's Stop button passes [id].
    const targets = Array.isArray(ids) && ids.length ? ids : visibleSelectedIds();
    if (targets.length === 0) return;
    setBulkBusy(true); setError('');
    try {
      await softglazeApi.profiles.bulkClose(targets);
      await refreshSessions();
    } catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }
  async function handleBulkDelete() {
    const ids = visibleSelectedIds();
    if (ids.length === 0) return;
    if (!window.confirm(t('confirm.bulkDelete', { count: ids.length }))) return;
    setBulkBusy(true); setError('');
    try {
      const res = await softglazeApi.profiles.bulkDelete(ids);
      clearSelection();
      await loadData();
      // Main returns { trashed, errors }; report denied or failed rows instead of dropping them.
      const errs = (res && Array.isArray(res.errors)) ? res.errors : [];
      if (errs.length) {
        const trashed = (res && Array.isArray(res.trashed)) ? res.trashed.length : 0;
        setError(t('bulkDeleteResult.partial', { trashed, failed: errs.length, reason: (errs[0] && errs[0].message) || '' }));
      }
    }
    catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }

  async function handleTagAssign(mode) {
    const tag = tagInput.trim();
    const ids = visibleSelectedIds();
    if (!tag || ids.length === 0) return;
    setBulkBusy(true); setError('');
    try {
      const res = await softglazeApi.profiles.tagAssign(ids, tag, mode);
      setShowTagModal(false); setTagInput(''); await loadData();
      if (res && res.skipped > 0) setError(t('permNotes.skipped', { count: res.skipped }));
    } catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }
  function startRename(p) { setRenamingId(p.id); setRenameDraft(p.title || ''); setRenameError(''); }
  function cancelRename() { if (renameBusy) return; setRenamingId(null); setRenameError(''); }
  // Saved only by Enter or the check button, never by leaving the field. The list changes at once and
  // goes back when main refuses.
  async function saveRename(p) {
    const title = renameDraft.trim();
    if (!title) { setRenameError(t('row.renameEmpty')); return; }
    if (title.length > 120) { setRenameError(t('row.renameTooLong')); return; }
    if (title === p.title) { setRenamingId(null); return; }
    const before = profiles;
    setRenameBusy(true); setRenameError('');
    setProfiles((cur) => cur.map((x) => (x.id === p.id ? { ...x, title } : x)));
    try {
      await softglazeApi.profiles.rename(p.id, title);
      setRenamingId(null);
      loadData();
    } catch (err) {
      setProfiles(before);
      setRenameError((err && err.message) || t('row.renameError'));
    } finally { setRenameBusy(false); }
  }

  // Bulk "Move to group": one group per profile (groups drive access); several lists use tags.
  async function handleMoveToGroup(target) {
    setBulkBusy(true); setError(''); setNotice('');
    try {
      const ids = visibleSelectedIds();
      const res = await softglazeApi.groups.assign(ids, target.groupId ?? null, target.newGroupName);
      setShowMoveGroup(false);
      await loadData();
      const bits = [t('moveGroup.moved', { count: (res && res.moved) || 0 })];
      if (res && res.skipped > 0) bits.push(t('permNotes.skipped', { count: res.skipped }));
      setNotice(bits.join(' '));
    } catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }
  async function handleBulkRename() {
    const prefix = renamePrefix.trim();
    // Send ids in the current visible (filtered) order so the numbering matches the table.
    const orderedIds = visibleSelectedIds();
    if (!prefix || orderedIds.length === 0) return;
    setBulkBusy(true); setError('');
    try {
      const res = await softglazeApi.profiles.bulkRename({ ids: orderedIds, prefix, start: Number(renameStart) || 1 });
      setShowRenameModal(false); await loadData();
      if (res && res.skipped > 0) setError(t('permNotes.skipped', { count: res.skipped }));
    } catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }
  async function handleReassignProxy(payload) {
    const ids = visibleSelectedIds();
    if (ids.length === 0) return;
    setBulkBusy(true); setError('');
    try {
      const res = await softglazeApi.profiles.bulkAssignProxy({ ids, ...payload });
      setShowReassignModal(false);
      await loadData();
      const notes = [];
      if (res && res.limited && res.skipped > 0) notes.push(t('reassignModal.limited', { assigned: res.assigned, skipped: res.skipped }));
      // Assigned, but Chromium will refuse to open these through SOCKS4; say so now, not at launch.
      if (res && Array.isArray(res.socks4Chromium) && res.socks4Chromium.length) notes.push(t('reassignModal.socks4Chromium', { count: res.socks4Chromium.length }));
      // Pasted proxies past the member's proxy limit were left out (main's message says which limit).
      if (res && res.proxyLimitMessage) notes.push(res.proxyLimitMessage);
      if (notes.length) setError(notes.join(' '));
    } catch (err) { setError(err.message); }
    finally { setBulkBusy(false); }
  }
  function openCompare() {
    const chosen = filteredProfiles.filter((p) => selectedIds.has(p.id)).slice(0, 3);
    if (chosen.length >= 2) setCompareProfiles(chosen);
  }
  function applyPreset(preset) {
    if (!preset) return;
    setFilterGroup(preset.group ?? 'all');
    setFilterTags(presetTags(preset)); // a filter saved with one tag keeps working
    setFilterTagMode(preset.tagMode === 'all' ? 'all' : 'any');
    setFilterProxy(preset.proxy ?? '');
    setFilterStatus(preset.status ?? 'all');
    setSearch(preset.search ?? '');
  }
  // window.prompt() returns null in Electron, so the name comes from an in-app dialog.
  async function saveCurrentPreset(name) {
    setShowPresetName(false);
    if (!name || !name.trim()) return;
    const preset = { name: name.trim().slice(0, 40), group: filterGroup, tag: filterTags[0] || '', tags: filterTags, tagMode: filterTagMode, proxy: filterProxy, status: filterStatus, search };
    const next = [...filterPresets.filter((p) => p.name !== preset.name), preset];
    setFilterPresets(next);
    try { await softglazeApi.settings.setGlobal({ profileFilters: next }); } catch (err) { setError(err.message); }
  }

  // Softglaze Premium: copy the profile's live TOTP and flash "Copied!" on its badge.
  async function handleCopy2fa(profileId) {
    setError('');
    try {
      const { token } = await softglazeApi.profiles.get2faToken(profileId);
      await navigator.clipboard.writeText(token);
      setCopied2fa(profileId);
      setTimeout(() => setCopied2fa((cur) => (cur === profileId ? null : cur)), 1500);
    } catch (err) { setError(err.message || t('errors.gen2fa')); }
  }

  // Softglaze Premium - launch selected profiles as one Master + Slave windows.
  async function handleSynchronize() {
    const ids = visibleSelectedIds();
    if (ids.length < 2) { setError(t('errors.syncMin')); return; }
    setBulkBusy(true); setError('');
    try {
      await softglazeApi.profiles.bulkSynchronize(ids);
      await refreshSessions();
    } catch (err) { setError(err.message || t('errors.syncFailed')); }
    finally { setBulkBusy(false); }
  }

  // Custom checks the typed proxy; Saved Proxies checks the chosen saved proxy by id (main also
  // records the result on that proxy, as the Proxy Pool check does). main answers a dead proxy with
  // { success: false, error }, and a thrown error is shown the same way, in the result box.
  async function handleCheckProxy(e) {
    if (e && e.preventDefault) e.preventDefault();
    let request;
    if (pd.proxySetting === 'Saved Proxies') {
      if (!pd.selectedSavedProxy) return setError(t('errors.pickSavedProxy'));
      request = { id: Number(pd.selectedSavedProxy) };
    } else {
      if (!pd.proxyHost || !pd.proxyPort) return setError(t('errors.proxyHostPort'));
      // A username or password hidden for this member arrives as a mask; main puts it back from this
      // profile (pd.id) for the check, as it does on save.
      request = { type: pd.proxyType === 'Local' ? pd.localProxyProtocol : pd.proxyType, raw: constructProxyString(), ...(pd.id ? { profileId: pd.id } : {}) };
    }
    setCheckingProxy(true); setError(''); setProxyResult(null);
    try {
      setProxyResult(await softglazeApi.proxies.check(request));
    } catch (err) {
      setProxyResult({ success: false, error: err.message || t('errors.proxyCheckFailed') });
    } finally {
      setCheckingProxy(false);
    }
  }

  // The Chrome major that will actually launch (browserEngine.chooseBrowserBinary): a picked version
  // when it is installed or downloaded, else Auto = the installed Google Chrome, else the newest
  // download. Generated and previewed UAs use it so they pass the pre-launch UA check.
  const downloadedMajors = installedBrowsers.map((b) => Number(b.major)).filter(Boolean);
  const pinnedMajor = chromeVersionPin(pd.browserVersion);
  const pinnedAvailable = Boolean(pinnedMajor) && ((realChrome && Number(realChrome.major) === pinnedMajor) || downloadedMajors.includes(pinnedMajor));
  const autoChromeMajor = realChrome && realChrome.major ? Number(realChrome.major) : (downloadedMajors.length ? Math.max(...downloadedMajors) : null);
  const effectiveChromeMajor = pinnedAvailable ? pinnedMajor : autoChromeMajor;
  // What the picked UA would contradict, shown under the User-Agent picker.
  const uaWarning = userAgentWarning(pd.userAgent, pd.browserCore, pd.browserCore === 'Chromium' ? effectiveChromeMajor : null);

  // The engine launches the real Chrome binary for the selected version, so the preview UA follows it.
  const displayUA = (() => {
    if (pd.userAgent && pd.userAgent !== 'Auto') return pd.userAgent;
    return generateAutoUserAgent(pd.os, pd.uaCategory, profiles.length, effectiveChromeMajor);
  })();

  // ---- Editor view ----
  if (view === 'editor') {
    return (
      <div className="w-full h-full bg-card text-foreground font-sans flex flex-col rounded border border-border overflow-hidden shadow-2xl">
        <div className="bg-surface border-b border-border px-5 py-4 flex justify-between items-center shrink-0">
          <div className="flex items-center gap-4">
            <button onClick={closeEditor} className="p-1.5 hover:bg-muted-dark rounded text-muted hover:text-foreground transition"><ArrowLeft className="h-5 w-5" /></button>
            <h1 className="text-lg font-bold text-foreground tracking-tight">{isEditing ? t('editor.titleEdit') : t('editor.titleNew')}</h1>
            {isEditing && <DiscussButton type="profile" id={pd.id} variant="labeled" />}
          </div>
        </div>

        {error && <div className="mx-6 mt-5 rounded border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">{error}</div>}

        <div className="flex-1 overflow-y-auto p-6 flex flex-col xl:flex-row gap-6">
          <div className="flex-1 lg:max-xl:flex-none bg-surface rounded border border-border overflow-hidden flex flex-col min-w-0 shadow-sm">
            <div className="flex border-b border-border bg-surface overflow-x-auto shrink-0 sticky top-0 z-10 px-2 pt-2">
              {tabs.map(tab => (
                <button key={tab} onClick={() => setActiveTab(tab)} className={`whitespace-nowrap px-6 py-3 text-sm font-medium transition-all border-b-2 rounded-t ${activeTab === tab ? 'border-primary text-primary bg-primary/10' : 'border-transparent text-muted hover:text-foreground hover:bg-card'}`}>{t(`tabs.${tab.toLowerCase()}`)}</button>
              ))}
            </div>

            <div className="p-6 overflow-y-auto flex-1 text-sm">
              
              {activeTab === 'General' && (
                <div className="space-y-6 max-w-3xl">
                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-center gap-2 lg:gap-4">
                    <label htmlFor="pf-general-name" className="text-start lg:text-end text-muted font-medium">{t('general.name')}</label>
                    <input id="pf-general-name" type="text" value={pd.name} onChange={e => updatePd('name', e.target.value)} placeholder={t('general.namePlaceholder')} className="w-full bg-background border border-border rounded px-4 py-2.5 text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary transition" />
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-center gap-2 lg:gap-4">
                    <label className="text-start lg:text-end text-muted font-medium">{t('general.browser')}</label>
                    <div className="flex flex-wrap gap-4">
                      {['Chromium', 'Firefox'].map(core => (
                        <div key={core} className={`flex items-center rounded border transition shadow-sm ${pd.browserCore === core ? 'border-primary bg-primary/10' : 'border-border bg-background hover:border-muted'}`}>
                          <button onClick={() => updatePd('browserCore', core)} className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-foreground">
                            <div className={`w-4 h-4 rounded-full ${core === 'Chromium' ? 'bg-blue-500' : 'bg-orange-500'}`}></div>
                            {core}
                          </button>
                          <div className="w-px h-6 bg-border"></div>
                          <BrowserVersionSelect
                            core={core}
                            value={pd.browserCore === core ? pd.browserVersion : 'Auto'}
                            onChange={(v) => { updatePd('browserCore', core); updatePd('browserVersion', v); }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  {pd.browserCore === 'Chromium' && (
                    <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] gap-2 lg:gap-4">
                      <span />
                      <div>
                        {/* Exactly what browserEngine.chooseBrowserBinary launches for this choice. */}
                        <p className="text-xs text-muted">
                          {pinnedMajor
                            ? (pinnedAvailable
                              ? t(realChrome && Number(realChrome.major) === pinnedMajor ? 'general.launchesPinnedReal' : 'general.launchesPinnedDownloaded', { major: pinnedMajor })
                              : t('general.launchesPinnedMissing', { major: pinnedMajor, auto: autoChromeMajor || '?' }))
                            : (realChrome && realChrome.major
                              ? t('general.launchesAutoReal', { major: realChrome.major })
                              : (downloadedMajors.length ? t('general.launchesAutoDownloaded', { major: autoChromeMajor }) : t('general.noBuilds')))}
                        </p>
                        <p className="text-xs text-muted mt-1">{t('general.versionRule')}</p>
                        <button type="button" onClick={() => setShowBrowserManager(true)} className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover transition">
                          <Download className="w-3.5 h-3.5" /> {t('general.downloadMore')}
                        </button>
                      </div>
                    </div>
                  )}
                  {pd.browserCore === 'Chromium' && (
                    <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] gap-2 lg:gap-4">
                      <label className="text-start lg:text-end text-muted font-medium pt-2">{t('general.identity')}</label>
                      <div>
                        <BrowserBrandSelect value={pd.browserBrand || 'Chrome'} onChange={(v) => updatePd('browserBrand', v)} />
                        <p className="mt-2 text-xs text-muted">
                          {t('general.identityHelpPre')}<span className="text-foreground">{t('general.identityHelpEmph')}</span>{t('general.identityHelpPost')}
                        </p>
                      </div>
                    </div>
                  )}

                  {pd.browserCore === 'Chromium' && (
                    <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                      <label className="text-start lg:text-end text-muted font-medium mt-2">{t('general.engine', 'Engine')}</label>
                      <div className="w-full">
                        <div role="radiogroup" aria-label={t('general.engine', 'Engine')} className="flex flex-wrap gap-2">
                          {[
                            { id: 'auto', label: t('general.engineModeAuto', 'Follow Settings') },
                            { id: 'engine', label: t('general.engineModeEngine', 'Anti-detect engine') },
                            { id: 'chrome', label: t('general.engineModeChrome', 'Standard Chrome') }
                          ].map(opt => (
                            <button
                              key={opt.id}
                              type="button"
                              role="radio"
                              aria-checked={engineMode === opt.id}
                              onClick={() => setEngineMode(opt.id)}
                              className={`flex items-center gap-2 rounded border px-4 py-2 text-sm font-medium text-foreground transition shadow-sm ${engineMode === opt.id ? 'border-primary bg-primary/10' : 'border-border bg-background hover:border-muted'}`}
                            >
                              <span className={`flex items-center justify-center w-4 h-4 rounded-full border ${engineMode === opt.id ? 'border-primary' : 'border-muted'}`}>
                                {engineMode === opt.id && <span className="w-2 h-2 rounded-full bg-primary" />}
                              </span>
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <p className="text-xs text-muted mt-2 leading-relaxed">
                          {engineMode === 'engine' ? t('general.engineModeEngineHelp') : engineMode === 'chrome' ? t('general.engineModeChromeHelp') : t('general.engineModeAutoHelp')}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <label className="text-start lg:text-end text-muted font-medium mt-2">{t('general.windowMode')}</label>
                    <div className="w-full">
                      <div role="radiogroup" aria-label={t('general.windowMode')} className="flex flex-wrap gap-2">
                        {[['auto', t('windowMode.auto')], ['stacked', t('windowMode.stacked')], ['free', t('windowMode.free')]].map(([id, label]) => {
                          const cur = ['stacked', 'free'].includes(pd.browserSettings && pd.browserSettings.windowMode) ? pd.browserSettings.windowMode : 'auto';
                          return (
                            <button key={id} type="button" role="radio" aria-checked={cur === id} onClick={() => updateNestedPd('browserSettings', 'windowMode', id)}
                              className={`flex items-center gap-2 rounded border px-4 py-2 text-sm font-medium text-foreground transition shadow-sm ${cur === id ? 'border-primary bg-primary/10' : 'border-border bg-background hover:border-muted'}`}>
                              <span className={`flex items-center justify-center w-4 h-4 rounded-full border ${cur === id ? 'border-primary' : 'border-muted'}`}>{cur === id && <span className="w-2 h-2 rounded-full bg-primary" />}</span>
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-xs text-muted mt-2 leading-relaxed">{t('general.windowModeHelp')}{pd.browserCore === 'Firefox' ? ` ${t('general.windowModeFirefox')}` : ''}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-center gap-2 lg:gap-4">
                    <label className="text-start lg:text-end text-muted font-medium">{t('general.os')}</label>
                    <div className="flex flex-wrap gap-3">
                      {OS_PLATFORMS.map(os => {
                        const Icon = os.icon;
                        const isSelected = pd.os === os.id;
                        return (
                          <div key={os.id} className={`flex items-center rounded border transition shadow-sm ${isSelected ? 'border-primary bg-primary/10' : 'border-border bg-background hover:border-muted'}`}>
                            <button onClick={() => updatePd('os', os.id)} className="flex items-center gap-2 px-3 py-2">
                              <div className={`flex items-center justify-center w-4 h-4 rounded border ${isSelected ? 'bg-primary border-primary' : 'border-muted'}`}>
                                {isSelected && <Check className="w-3 h-3 text-white" />}
                              </div>
                              <Icon className={`w-4 h-4 ${isSelected ? 'text-primary' : 'text-muted-foreground'}`} />
                            </button>
                            <div className="w-px h-6 bg-border"></div>
                            <div className="relative">
                              <Select value={isSelected ? pd.osVersion : os.versions[0]} onChange={e => { updatePd('os', os.id); updatePd('osVersion', e.target.value); }} className="appearance-none bg-transparent outline-none text-muted hover:text-foreground px-3 pe-8 py-2 text-sm cursor-pointer">
                                {os.versions.map(v => <option key={v} value={v} className="bg-surface text-foreground">{osVersionLabel(t, os.id, v)}</option>)}
                              </Select>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* A string-only OS spoof cannot hold up: fonts, canvas, WebGL and TLS come from the real machine */}
                  {crossOsWarning && (
                    <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] gap-2 lg:gap-4">
                      <div />
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-500">
                        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                        <span>
                          {t('general.crossOsWarning', {
                            defaultValue: 'This profile claims {{os}} but runs on {{host}}. Host fonts, canvas raster and the real TLS/JS-engine behaviour still say {{host}}, so scanners can spot the mismatch. Use {{host}} unless you specifically need a cross-OS profile.',
                            os: pd.os,
                            host: hostOs
                          })}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="w-full h-px bg-border"></div>

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <div className="text-start lg:text-end mt-2"><label className="text-muted font-medium block">{t('general.userAgent')}</label></div>
                    <div className="w-full flex flex-col sm:flex-row gap-3 items-start">
                      <CustomSelect value={pd.uaCategory} onChange={e => updatePd('uaCategory', e.target.value)} className="w-full sm:w-[200px] shrink-0">
                        <option value="All">{t('general.allCategories')}</option>
                        {filteredUAGroups.map((g, i) => <option key={i} value={g.label}>{g.label}</option>)}
                      </CustomSelect>
                      <div className="flex w-full gap-2">
                        <CustomSelect value={pd.userAgent} onChange={e => updatePd('userAgent', e.target.value)} className="flex-1 min-w-0">
                          <option value="Auto">{t('general.uaAuto')}</option>
                          {filteredUAGroups.filter(g => pd.uaCategory === 'All' || g.label === pd.uaCategory).map((group, idx) => (
                            <optgroup key={idx} label={group.label} className="bg-surface text-primary font-semibold italic">
                              {group.options.map((ua, optIdx) => (
                                <option key={optIdx} value={ua} className="text-foreground font-mono not-italic text-xs">{ua.length > 60 ? ua.slice(0, 60) + '...' : ua}</option>
                              ))}
                            </optgroup>
                          ))}
                        </CustomSelect>
                        <button type="button" onClick={handleRollAgent} title={t('general.swapUa')} className="shrink-0 h-10 w-10 flex items-center justify-center bg-surface hover:bg-muted-dark border border-border text-foreground rounded transition"><RefreshCcw className="w-4 h-4" /></button>
                      </div>
                    </div>
                  </div>
                  {/* A picked UA is applied as picked; say when it does not match the browser that opens. */}
                  {uaWarning && (
                    <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] gap-2 lg:gap-4">
                      <div />
                      <p role="note" className="flex items-start gap-1.5 text-xs text-warning max-w-2xl">
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                        <span>
                          {uaWarning.kind === 'version'
                            ? t('general.uaWarnVersion', { ua: uaWarning.uaMajor, launch: uaWarning.launchMajor })
                            : uaWarning.kind === 'firefoxIgnored'
                              ? t('general.uaWarnFirefox')
                              : t('general.uaWarnEngine', { family: t(`general.uaFamily.${uaWarning.family}`) })}
                        </span>
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <label className="text-start lg:text-end text-muted font-medium mt-2">{t('general.group')}</label>
                    <div className="space-y-2 min-w-0">
                      <div className="flex flex-col sm:flex-row gap-3">
                        {/* The workspace's real groups; the value is the group id main stores. */}
                        <CustomSelect
                          ariaLabel={t('general.group')}
                          value={newGroupOpen ? '__new__' : String(pd.groupId || '')}
                          onChange={e => {
                            if (e.target.value === '__new__') { setNewGroupOpen(true); return; }
                            setNewGroupOpen(false); setNewGroupName('');
                            updatePd('groupId', e.target.value);
                          }}
                          className="w-full sm:w-[220px]"
                        >
                          <option value="">{t('general.ungrouped')}</option>
                          {groups.map((g) => <option key={g.id} value={String(g.id)}>{g.name}</option>)}
                          {/* The profile's group before the list has it (e.g. made in another window). */}
                          {pd.groupId && !groups.some((g) => String(g.id) === String(pd.groupId)) && (
                            <option value={String(pd.groupId)}>{(pd.group && pd.group.name) || `#${pd.groupId}`}</option>
                          )}
                          <option value="__new__">{t('general.addNewGroup')}</option>
                        </CustomSelect>
                        <div className="flex-1 flex items-center gap-2 bg-background border border-border rounded px-3 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary transition">
                          <Tag className="w-4 h-4 text-muted" aria-hidden="true" />
                          <input type="text" aria-label={t('general.tags')} aria-describedby="pf-general-tags-hint" value={pd.tags} onChange={e => updatePd('tags', e.target.value)} placeholder={t('general.tagsPlaceholder')} className="w-full bg-transparent outline-none text-foreground py-2.5 text-sm" />
                        </div>
                      </div>
                      {newGroupOpen && (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            autoFocus
                            aria-label={t('general.newGroupName')}
                            value={newGroupName}
                            maxLength={80}
                            onChange={e => setNewGroupName(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') { e.preventDefault(); handleCreateGroup(); }
                              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setNewGroupOpen(false); setNewGroupName(''); }
                            }}
                            placeholder={t('general.newGroupPlaceholder')}
                            className="w-full sm:w-[220px] bg-background border border-border rounded px-3 py-2 text-foreground text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary transition"
                          />
                          <Button size="sm" variant="primary" onClick={handleCreateGroup} disabled={creatingGroup || !newGroupName.trim()} className="gap-1.5">
                            {creatingGroup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} {t('general.createGroup')}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => { setNewGroupOpen(false); setNewGroupName(''); }}>{t('common.cancel')}</Button>
                        </div>
                      )}
                      <p id="pf-general-tags-hint" className="text-xs text-muted">{t('general.tagsHint')}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <label htmlFor="pf-general-cookie" className="text-start lg:text-end text-muted font-medium mt-2">{t('general.cookie')}</label>
                    <div className="w-full">
                      <textarea id="pf-general-cookie" aria-describedby="pf-general-cookie-hint" value={pd.cookie} onChange={e => updatePd('cookie', e.target.value)} rows="3" placeholder={t('general.cookiePlaceholder')} className="w-full bg-background border border-border rounded px-4 py-3 text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary resize-y font-mono text-xs transition"></textarea>
                      <div className="flex flex-wrap items-start justify-between gap-3 mt-2">
                        <p id="pf-general-cookie-hint" className="text-xs text-muted max-w-xl">{t('general.cookieHint')}</p>
                        {isEditing && (
                          <button type="button" onClick={handleLoadCookies} disabled={loadingCookies} className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover disabled:opacity-50 transition">
                            {loadingCookies ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cookie className="w-3.5 h-3.5" />}
                            {t('general.loadCookies')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <label htmlFor="pf-general-remark" className="text-start lg:text-end text-muted font-medium mt-2">{t('general.remarks')}</label>
                    <textarea id="pf-general-remark" value={pd.remark} onChange={e => updatePd('remark', e.target.value)} rows="2" placeholder={t('general.remarksPlaceholder')} className="w-full bg-background border border-border rounded px-4 py-3 text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary resize-y transition"></textarea>
                  </div>
                </div>
              )}

              {activeTab === 'Proxy' && (
                <div className="space-y-8 max-w-3xl">
                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-center gap-2 lg:gap-4">
                    <label className="text-start lg:text-end text-muted font-medium">{t('proxy.setting')}</label>
                    <ButtonTabs value={pd.proxySetting} onChange={v => { updatePd('proxySetting', v); setProxyResult(null); setError(''); }} options={['Custom', 'Saved Proxies', 'Rotating Proxy']} labels={{ Custom: t('proxy.settingCustom'), 'Saved Proxies': t('proxy.settingSaved'), 'Rotating Proxy': t('proxy.settingRotating') }} />
                  </div>

                  {pd.proxySetting === 'Custom' && (
                    <>
                      <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                        <label className="text-start lg:text-end text-muted font-medium mt-2">{t('proxy.type')}</label>
                        <div className="flex flex-col gap-4">
                          <div className="flex flex-wrap gap-3">
                            <CustomSelect ariaLabel={t('proxy.type')} value={pd.proxyType} onChange={e => { const v = e.target.value; updatePd('proxyType', v); if (v === 'Local' && !pd.proxyHost) updatePd('proxyHost', '127.0.0.1'); }} className="w-[160px]"><option value="HTTP">HTTP</option><option value="HTTPS">HTTPS</option><option value="SOCKS5">SOCKS5</option><option value="SOCKS4">SOCKS4</option><option value="Local">{t('proxy.typeLocal')}</option></CustomSelect>
                            {/* "Local" is a proxy program on this PC, saved as the protocol it speaks. */}
                            {pd.proxyType === 'Local' && (
                              <CustomSelect ariaLabel={t('proxy.localProtocol')} value={pd.localProxyProtocol} onChange={e => updatePd('localProxyProtocol', e.target.value)} className="w-[150px]"><option value="HTTP">HTTP</option><option value="SOCKS5">SOCKS5</option></CustomSelect>
                            )}
                            {/* The IP checker choice is not saved (extractFingerprintData has no ipChecker) and the network check does not use it. */}
                            {SHOW_UNAPPLIED_SETTINGS && <CustomSelect value={pd.ipChecker} onChange={e => updatePd('ipChecker', e.target.value)} className="w-[180px]"><option value="IP2Location">IP2Location</option><option value="IPinfo">IPinfo</option></CustomSelect>}
                            <Button variant="secondary" onClick={handleCheckProxy} disabled={checkingProxy} className="gap-2">
                              {checkingProxy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />} {checkingProxy ? t('proxy.checking') : t('proxy.checkNetwork')}
                            </Button>
                          </div>
                          {socks4LeaksDns(pd.proxyType, pd.browserCore) && (
                            <p role="note" className="flex items-start gap-1.5 text-xs text-warning max-w-xl"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{t('proxy.socks4Chromium')}</p>
                          )}
                          {pd.proxyType === 'Local' && <p role="note" className="text-xs text-muted max-w-xl leading-relaxed">{t('proxy.localHelp')}</p>}
                          {pd.proxyType === 'HTTPS' && <p role="note" className="text-xs text-muted max-w-xl leading-relaxed">{t('proxy.httpsHelp')}</p>}
                          <ProxyCheckResult result={proxyResult} />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4 pt-2">
                        <label className="text-start lg:text-end text-muted font-medium mt-2"></label>
                        <div className="space-y-4 w-full">
                          <p className="text-xs text-primary italic bg-primary/10 border border-primary/20 px-3 py-2 rounded w-max mb-4">{t('proxy.pasteTip')}</p>
                          <div className="flex gap-4">
                            <input type="text" placeholder={t('proxy.hostPlaceholder')} value={pd.proxyHost} onChange={e => updatePd('proxyHost', e.target.value)} onPaste={handleProxyPaste} className="w-full flex-1 bg-background border border-border rounded px-4 py-2.5 text-foreground outline-none focus:border-primary focus:ring-1 font-mono text-sm" />
                            <input type="text" placeholder={t('proxy.portPlaceholder')} value={pd.proxyPort} onChange={e => updatePd('proxyPort', e.target.value)} className="w-[140px] bg-background border border-border rounded px-4 py-2.5 text-foreground outline-none focus:border-primary focus:ring-1 font-mono text-sm" />
                          </div>
                          <div className="flex gap-4">
                            <input type="text" placeholder={t('proxy.userPlaceholder')} value={pd.proxyUser} onChange={e => updatePd('proxyUser', e.target.value)} className="w-full flex-1 bg-background border border-border rounded px-4 py-2.5 text-foreground outline-none focus:border-primary focus:ring-1 font-mono text-sm" />
                            <div className="relative w-full flex-1">
                              <input type={showProxyPass ? 'text' : 'password'} autoComplete="off" placeholder={t('proxy.passPlaceholder')} value={pd.proxyPass} onChange={e => updatePd('proxyPass', e.target.value)} className="w-full bg-background border border-border rounded ps-4 pe-10 py-2.5 text-foreground outline-none focus:border-primary focus:ring-1 font-mono text-sm" />
                              <button type="button" onClick={() => setShowProxyPass((v) => !v)} aria-label={showProxyPass ? t('proxy.hidePassword') : t('proxy.showPassword')} title={showProxyPass ? t('proxy.hidePassword') : t('proxy.showPassword')} className="absolute inset-e-2 top-1/2 -translate-y-1/2 p-1 rounded text-muted-foreground hover:text-foreground">
                                {showProxyPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                  {pd.proxySetting === 'Saved Proxies' && (
                    <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4 mt-4">
                      <label className="text-start lg:text-end text-muted font-medium mt-2">{t('proxy.selectProxy')}</label>
                      <div className="w-full space-y-4 min-w-0">
                        <div className="flex flex-wrap gap-3">
                          <CustomSelect value={pd.selectedSavedProxy} onChange={e => { updatePd('selectedSavedProxy', e.target.value); setProxyResult(null); }} className="w-full max-w-md">
                            <option value="">{t('proxy.chooseSaved')}</option>
                            {allProxies.length > 0 && (
                              <optgroup label={t('proxy.optgroupPaid')}>
                                {allProxies.map(p => <option key={p.id} value={p.id}>{p.name} ({p.type} · {p.host}:{p.port})</option>)}
                              </optgroup>
                            )}
                            {freeProxies.length > 0 && (
                              <optgroup label={t('proxy.optgroupFree')}>
                                {freeProxies.map(p => <option key={p.id} value={p.id}>{p.host}:{p.port} ({p.type}{p.lastCountry ? ` · ${p.lastCountry}` : ''})</option>)}
                              </optgroup>
                            )}
                          </CustomSelect>
                          <Button variant="secondary" onClick={handleCheckProxy} disabled={checkingProxy || !pd.selectedSavedProxy} className="gap-2">
                            {checkingProxy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />} {checkingProxy ? t('proxy.checking') : t('proxy.checkNetwork')}
                          </Button>
                        </div>
                        <ProxyCheckResult result={proxyResult} />
                      </div>
                      {allProxies.length === 0 && freeProxies.length === 0 && <p className="text-xs text-muted-foreground mt-2 col-start-2">{t('proxy.noSaved')}</p>}
                      {freeProxies.some(p => String(p.id) === String(pd.selectedSavedProxy)) && (
                        <p role="note" className="flex items-start gap-1.5 text-xs text-warning mt-2 lg:col-start-2"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{t('proxy.freeWarning')}</p>
                      )}
                      {socks4LeaksDns((allProxies.concat(freeProxies).find(p => String(p.id) === String(pd.selectedSavedProxy)) || {}).type, pd.browserCore) && (
                        <p role="note" className="flex items-start gap-1.5 text-xs text-warning mt-2 lg:col-start-2"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{t('proxy.socks4Chromium')}</p>
                      )}
                    </div>
                  )}
                  {/* Rotating: the per-profile rotation pool that launch already applies (pickRotationProxy),
                      from the paid pool only (free proxies cannot join a pool). */}
                  {pd.proxySetting === 'Rotating Proxy' && (() => {
                    const poolIds = rotationPoolIds(allProxies, pd.rotationProxyIds);
                    const ticked = new Set(poolIds.map(String));
                    const togglePoolProxy = (id) => setPd((prev) => {
                      const key = String(id);
                      const cur = (prev.rotationProxyIds || []).map(String);
                      return { ...prev, rotationProxyIds: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] };
                    });
                    return (
                      <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4 mt-4">
                        <label className="text-start lg:text-end text-muted font-medium mt-2">{t('proxy.rotationPool')}</label>
                        <div className="w-full max-w-xl space-y-3 min-w-0">
                          <p className="text-xs text-muted leading-relaxed">{t('proxy.rotationHelp')}</p>
                          <ButtonTabs value={pd.rotationMode} onChange={v => updatePd('rotationMode', v)} options={['round-robin', 'random']} labels={{ 'round-robin': t('proxy.rotationRoundRobin'), random: t('proxy.rotationRandom') }} />
                          {allProxies.length > 0 ? (
                            <div role="group" aria-label={t('proxy.rotationPool')} className="max-h-64 overflow-y-auto rounded border border-border bg-background divide-y divide-border">
                              {allProxies.map((p) => (
                                <div key={p.id} className="px-3 py-2 min-w-0">
                                  <CustomCheckbox label={`${p.name} (${p.type} · ${p.host}:${p.port})`} checked={ticked.has(String(p.id))} onChange={() => togglePoolProxy(p.id)} />
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">{t('proxy.rotationNoProxies')}</p>
                          )}
                          <p className="text-xs text-muted" aria-live="polite">{t('proxy.rotationSelected', { count: poolIds.length })}</p>
                          {allProxies.some((p) => ticked.has(String(p.id)) && socks4LeaksDns(p.type, pd.browserCore)) && (
                            <p role="note" className="flex items-start gap-1.5 text-xs text-warning"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />{t('proxy.socks4Chromium')}</p>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  <div className="w-full h-px bg-border"></div>
                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <label className="text-start lg:text-end text-muted font-medium mt-2">{t('proxy.network')}</label>
                    <div className="w-full">
                      <div className="flex items-start gap-3 bg-background border border-border rounded px-4 py-3.5">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={pd.enableQuic === true}
                          onClick={() => updatePd('enableQuic', !pd.enableQuic)}
                          className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 mt-0.5"
                          style={{ background: pd.enableQuic ? '#22c55e' : 'var(--switch-background, #3f3f46)' }}
                          title={pd.enableQuic ? t('proxy.quicDisableTitle') : t('proxy.quicEnableTitle')}
                        >
                          <span
                            className={`inline-block transform rounded-full bg-white shadow transition-transform ${pd.enableQuic ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-1 rtl:-translate-x-1'}`}
                            style={{ height: 18, width: 18 }}
                          />
                        </button>
                        <div className="min-w-0">
                          <span className="text-sm font-medium text-foreground">{t('proxy.quicLabel')}</span>
                          <p className="text-xs text-amber-400/90 mt-1 leading-relaxed">
                            {t('proxy.quicWarning')}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'Platform' && (
                <div className="space-y-8 max-w-3xl">
                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <label htmlFor="pf-platform-startup" className="text-start lg:text-end text-muted font-medium mt-2">{t('platform.startupTabs')}</label>
                    <div className="w-full">
                      <textarea id="pf-platform-startup" value={pd.startupUrls} onChange={e => updatePd('startupUrls', e.target.value)} rows="3" placeholder={t('platform.startupPlaceholder')} className="w-full bg-background border border-border rounded px-4 py-3 text-foreground outline-none focus:border-primary focus:ring-1 resize-y font-mono text-sm"></textarea>
                      <p className="text-xs text-muted mt-2 italic">{t('platform.startupHint')}</p>
                    </div>
                  </div>
                  <div className="w-full h-px bg-border"></div>
                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <div className="text-start lg:text-end mt-2">
                      <label className="text-muted font-medium block">{t('platform.accounts')}</label>
                      <button type="button" onClick={() => updatePd('platformAccounts', [...pd.platformAccounts, { platform: 'Facebook', username: '', password: '' }])} className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary-hover transition">
                        <Plus className="w-4 h-4" /> {t('platform.addAccount')}
                      </button>
                    </div>
                    <div className="w-full space-y-4">
                      {pd.platformAccounts.length === 0 && <div className="text-sm text-muted italic p-6 border border-dashed border-border rounded text-center bg-surface">{t('platform.noCredentials')}</div>}
                      {pd.platformAccounts.map((acc, idx) => (
                        <div key={idx} className="flex flex-col sm:flex-row gap-3 items-start sm:items-center bg-background p-4 rounded border border-border shadow-sm">
                          <CustomSelect value={acc.platform} onChange={e => { const a = [...pd.platformAccounts]; a[idx] = { ...a[idx], platform: e.target.value }; updatePd('platformAccounts', a); }} className="w-full sm:w-[160px] shrink-0">
                            {['Facebook', 'Instagram', 'Twitter / X', 'Amazon', 'Google', 'TikTok', 'LinkedIn', 'Other'].map(opt => <option key={opt} value={opt}>{opt === 'Other' ? t('platform.platformOther') : opt}</option>)}
                          </CustomSelect>
                          <input type="text" placeholder={t('platform.usernamePlaceholder')} value={acc.username} onChange={e => { const a = [...pd.platformAccounts]; a[idx] = { ...a[idx], username: e.target.value }; updatePd('platformAccounts', a); }} className="w-full sm:flex-1 bg-surface border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-sm" />
                          <input type="password" placeholder={t('platform.passwordPlaceholder')} value={acc.password} onChange={e => { const a = [...pd.platformAccounts]; a[idx] = { ...a[idx], password: e.target.value }; updatePd('platformAccounts', a); }} className="w-full sm:flex-1 bg-surface border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-sm" />
                          <button type="button" onClick={() => { const a = [...pd.platformAccounts]; a.splice(idx, 1); updatePd('platformAccounts', a); }} className="p-2 text-muted hover:text-red-400 bg-surface rounded border border-transparent hover:border-red-500/30 transition"><Trash2 className="w-4 h-4" /></button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="w-full h-px bg-border"></div>

                  <div className="grid grid-cols-1 lg:grid-cols-[140px_1fr] items-start gap-2 lg:gap-4">
                    <div className="text-start lg:text-end mt-2">
                      <label htmlFor="pf-platform-2fa" className="text-muted font-medium flex items-center gap-1.5 lg:justify-end"><KeyRound className="w-3.5 h-3.5 text-violet-400" /> {t('platform.twoFactor')}</label>
                    </div>
                    <div className="w-full">
                      <input
                        id="pf-platform-2fa"
                        type="text"
                        value={pd.twoFactorSeed || ''}
                        onChange={e => updatePd('twoFactorSeed', e.target.value)}
                        placeholder={t('platform.twoFactorPlaceholder')}
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full bg-background border border-border rounded px-4 py-3 text-foreground outline-none focus:border-primary focus:ring-1 font-mono text-sm tracking-wide"
                      />
                      <p className="text-xs text-muted mt-2 italic">{t('platform.twoFactorHint')}</p>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'Fingerprint' && (
                <div className="max-w-4xl pe-4 pb-10">
                  <div className="flex items-center gap-2.5 mb-6">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'color-mix(in srgb, #3b82f6 14%, transparent)' }}>
                      <ShieldCheck className="w-4 h-4 text-blue-400" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-foreground">{t('fp.coreIdentity')}</h2>
                      <p className="text-xs text-muted-foreground">{t('fp.coreIdentitySub')}</p>
                    </div>
                  </div>

                  <FpRow label={t('fp.webrtc')} description={t('fp.webrtcDesc')}>
                    {/* Firefox profiles always run with WebRTC off (user.js), so there is no choice to offer;
                        the saved value is kept and applies again if the profile moves to Chromium. */}
                    {pd.browserCore === 'Firefox' ? (
                      <p role="note" className="text-xs text-muted leading-relaxed">{t('fp.webrtcFirefox')} {t('fp.webrtcFirefoxKept', { mode: webrtcModeOf(pd.webrtc) })}</p>
                    ) : (
                      <>
                        <ButtonTabs value={webrtcModeOf(pd.webrtc)} onChange={v => updatePd('webrtc', v)} options={['Forward', 'Replace', 'Real', 'Disabled']} />
                        <p className="text-xs text-muted leading-relaxed">{t(`fp.webrtcHelp${webrtcModeOf(pd.webrtc)}`)}</p>
                      </>
                    )}
                  </FpRow>

                  <FpRow label={t('fp.timezone')} description={t('fp.timezoneDesc')}>
                    <ButtonTabs value={pd.timezoneType} onChange={v => updatePd('timezoneType', v)} options={['Based on IP', 'Real', 'Custom']} />
                    {pd.timezoneType === 'Custom' && (
                      <input type="text" placeholder={t('fp.timezonePlaceholder')} value={pd.timezoneCustom} onChange={e => updatePd('timezoneCustom', e.target.value)} className="w-[250px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary mt-3 text-sm" />
                    )}
                  </FpRow>

                  <FpRow label={t('fp.location')} description={t('fp.locationDesc')}>
                    <div className="flex gap-4 items-center">
                      <ButtonTabs value={pd.locationType} onChange={v => updatePd('locationType', v)} options={['Based on IP', 'Custom', 'Block']} />
                      {pd.locationType !== 'Block' && (
                        <CustomSelect value={pd.locationPrompt} onChange={e => updatePd('locationPrompt', e.target.value)} className="w-[180px]">
                          <option value="Ask each time">{t('fp.askEachTime')}</option><option value="Always allow">{t('fp.alwaysAllow')}</option>
                        </CustomSelect>
                      )}
                    </div>
                    <p className="text-xs text-muted leading-relaxed">{t(`fp.locationHelp_${geolocationPermission(pd)}`)}</p>
                    {pd.locationType === 'Custom' && (
                      <div className="flex gap-3 mt-3">
                        <input type="text" placeholder={t('fp.latPlaceholder')} value={pd.locationLat} onChange={e => updatePd('locationLat', e.target.value)} className="w-[160px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-sm" />
                        <input type="text" placeholder={t('fp.lngPlaceholder')} value={pd.locationLng} onChange={e => updatePd('locationLng', e.target.value)} className="w-[160px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-sm" />
                        <input type="text" placeholder={t('fp.accPlaceholder')} value={pd.locationAcc} onChange={e => updatePd('locationAcc', e.target.value)} className="w-[120px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-sm" />
                      </div>
                    )}
                  </FpRow>

                  <FpRow label={t('fp.language')} description={t('fp.languageDesc')}>
                    <ButtonTabs value={pd.languageType} onChange={v => updatePd('languageType', v)} options={['Based on IP', 'Custom']} />
                    {pd.languageType === 'Custom' && (
                      <input type="text" placeholder="e.g. en-US,en;q=0.9" value={pd.languageCustom} onChange={e => updatePd('languageCustom', e.target.value)} className="w-[250px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary mt-3 text-sm" />
                    )}
                  </FpRow>

                  <FpRow label={t('fp.displayLanguage')} description={t('fp.displayLanguageDesc')}>
                    <ButtonTabs value={pd.displayLangType} onChange={v => updatePd('displayLangType', v)} options={['Based on Language', 'Real', 'Custom']} />
                    {pd.displayLangType === 'Custom' && (
                      <input type="text" aria-label={t('fp.displayLanguage')} placeholder="e.g. en-US" value={pd.displayLangCustom} onChange={e => updatePd('displayLangCustom', e.target.value)} className="w-[250px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary mt-3 text-sm" />
                    )}
                    {pd.displayLangType === 'Custom' && !normalizeLocaleTag(pd.displayLangCustom) && (
                      <p role="alert" className="text-xs text-red-400">{t('fp.displayLanguageInvalid')}</p>
                    )}
                  </FpRow>

                  <FpRow label={t('fp.screenResolution')} description={t('fp.screenResolutionDesc')}>
                    <div className="flex flex-col gap-4">
                      <ButtonTabs value={pd.resolutionType} onChange={v => updatePd('resolutionType', v)} options={['Random', 'Predefined', 'Custom']} />
                      {pd.resolutionType === 'Predefined' && (
                        <CustomSelect value={pd.resolutionPredefined} onChange={e => updatePd('resolutionPredefined', e.target.value)} className="w-[220px]">
                          {['1920x1080', '1366x768', '2560x1440', '1536x864', '3840x2160', '1280x720', '414x896', '375x812', '390x844'].map(r => <option key={r} value={r}>{r}</option>)}
                        </CustomSelect>
                      )}
                      {pd.resolutionType === 'Custom' && (
                        <div className="flex items-center gap-3">
                          <input type="text" placeholder={t('fp.width')} value={pd.resolutionW} onChange={e => updatePd('resolutionW', e.target.value)} className="w-[120px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-center text-sm" />
                          <span className="text-muted font-medium">x</span>
                          <input type="text" placeholder={t('fp.height')} value={pd.resolutionH} onChange={e => updatePd('resolutionH', e.target.value)} className="w-[120px] bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary text-center text-sm" />
                        </div>
                      )}
                    </div>
                  </FpRow>

                  <FpRow label={t('fp.fonts')} description={t('fp.fontsDesc')}>
                    <ButtonTabs value={pd.fontsType} onChange={v => updatePd('fontsType', v)} options={['Default', 'Custom']} />
                    <p className="text-xs text-muted leading-relaxed">{pd.fontsType === 'Custom' ? t('fp.fontsHelpCustom') : (/^real$/i.test(String(pd.fontsType || '')) ? t('fp.fontsHelpReal') : t('fp.fontsHelpDefault'))}</p>
                    {/* Fonts > Custom: one font per line; parsed (and checked) on save. */}
                    {pd.fontsType === 'Custom' && (
                      <div className="space-y-2">
                        <textarea
                          rows={8}
                          spellCheck={false}
                          aria-label={t('fp.fontsListLabel')}
                          value={Array.isArray(pd.fontsList) ? pd.fontsList.join('\n') : String(pd.fontsList || '')}
                          onChange={e => updatePd('fontsList', e.target.value)}
                          placeholder={t('fp.fontsListPlaceholder')}
                          className="w-full max-w-md bg-background border border-border rounded px-3 py-2 text-foreground outline-none focus:border-primary resize-y font-mono text-xs"
                        />
                        <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
                          <span aria-live="polite">{t('fp.fontsCount', { count: parseFontList(pd.fontsList).length })}</span>
                          {fontDefaults && (
                            <button type="button" onClick={() => updatePd('fontsList', (fontDefaults[fontOsKey(pd.os)] || []).slice())} className="text-primary hover:text-primary-hover font-medium">
                              {t('fp.fontsReset', { os: fontOsKey(pd.os) })}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </FpRow>

                  <div className="flex items-center gap-2.5 mt-10 mb-6">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'color-mix(in srgb, #f59e0b 14%, transparent)' }}>
                      <Settings2 className="w-4 h-4 text-amber-400" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-foreground">{t('fp.hardwareNoise')}</h2>
                      <p className="text-xs text-muted-foreground">{t('fp.hardwareNoiseSub')}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4 mb-8">
                    {/* The standard engine leaves 2D canvas alone on purpose (JS canvas tampering is
                        detectable, see browserEngine.js); only fingerprint-chromium changes canvas,
                        from the seed. The stored value is kept as-is for import/export. */}
                    <div className="flex items-center justify-between gap-4 bg-background p-4 rounded border border-border shadow-sm">
                      <div className="min-w-0">
                        <span id="fp-canvas-noise-label" className="text-foreground text-sm font-medium">{t('fp.canvasNoise')}</span>
                        <p id="fp-canvas-noise-help" className="text-muted text-xs mt-1 leading-relaxed">{t('fp.canvasNoiseDesc')}</p>
                      </div>
                      <ToggleSwitch checked={pd.canvasNoise} onChange={v => updatePd('canvasNoise', v)} labelledBy="fp-canvas-noise-label" describedBy="fp-canvas-noise-help" />
                    </div>
                    <div className="flex items-center justify-between bg-background p-4 rounded border border-border shadow-sm">
                      <span className="text-foreground text-sm font-medium">{t('fp.webglImageNoise')}</span>
                      <ToggleSwitch checked={pd.webglImageNoise} onChange={v => updatePd('webglImageNoise', v)} />
                    </div>
                    <div className="flex items-center justify-between bg-background p-4 rounded border border-border shadow-sm">
                      <span className="text-foreground text-sm font-medium">{t('fp.audioContextNoise')}</span>
                      <ToggleSwitch checked={pd.audioContextNoise} onChange={v => updatePd('audioContextNoise', v)} />
                    </div>
                    <div className="flex items-center justify-between bg-background p-4 rounded border border-border shadow-sm">
                      <span className="text-foreground text-sm font-medium">{t('fp.clientRectsNoise')}</span>
                      <ToggleSwitch checked={pd.clientRectsNoise} onChange={v => updatePd('clientRectsNoise', v)} />
                    </div>
                    <div className="flex items-center justify-between bg-background p-4 rounded border border-border shadow-sm">
                      <span className="text-foreground text-sm font-medium">{t('fp.speechVoicesNoise')}</span>
                      <ToggleSwitch checked={pd.speechVoicesNoise} onChange={v => updatePd('speechVoicesNoise', v)} />
                    </div>
                    <div className="bg-background p-4 rounded border border-border shadow-sm space-y-3">
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-foreground text-sm font-medium">{t('fp.mediaDevice')}</span>
                        <ButtonTabs value={pd.mediaDevice} onChange={v => updatePd('mediaDevice', v)} options={['Auto', 'Edit']} />
                      </div>
                      {/* Edit: how many of each kind websites find (generateMediaDevices at launch). */}
                      {pd.mediaDevice === 'Edit' ? (
                        <>
                          <div className="grid grid-cols-3 gap-2">
                            {[['mic', 'fp.mediaMics'], ['spk', 'fp.mediaSpeakers'], ['cam', 'fp.mediaCameras']].map(([k, label]) => (
                              <div key={k} className="space-y-1 min-w-0">
                                <span className="block text-xs text-muted">{t(label)}</span>
                                <CustomSelect ariaLabel={t(label)} value={String(parseMediaCounts(pd.mediaDeviceCounts)[k])} onChange={e => updatePd('mediaDeviceCounts', { ...parseMediaCounts(pd.mediaDeviceCounts), [k]: Number(e.target.value) })}>
                                  {Array.from({ length: MEDIA_COUNT_MAX + 1 }, (_, n) => <option key={n} value={String(n)}>{n}</option>)}
                                </CustomSelect>
                              </div>
                            ))}
                          </div>
                          <p className="text-xs text-muted leading-relaxed">{t('fp.mediaEditHelp')}</p>
                        </>
                      ) : (
                        <p className="text-xs text-muted leading-relaxed">{t('fp.mediaAutoHelp')}</p>
                      )}
                    </div>
                  </div>

                  <FpRow label={t('fp.webglMetadata')} description={t('fp.webglMetadataDesc')}>
                    <div className="flex flex-col gap-4">
                      <ButtonTabs value={pd.webglMetadata} onChange={v => updatePd('webglMetadata', v)} options={['Real', 'Custom']} />
                      {pd.webglMetadata === 'Custom' && (
                        <div className="space-y-5 bg-background p-5 rounded border border-border shadow-sm">
                          <div className="flex justify-between items-center mb-2">
                            <span className="text-primary text-sm font-semibold">{t('fp.configureGpu')}</span>
                            <Button size="sm" variant="secondary" onClick={handleRandomWebGL} className="gap-2">
                              <Zap className="w-4 h-4 text-amber-400" /> {t('fp.autoRandomize')}
                            </Button>
                          </div>
                          <div>
                            <label className="text-muted text-xs uppercase tracking-wider font-semibold block mb-2">{t('fp.vendor')}</label>
                            <CustomSelect value={pd.webglVendor} onChange={e => { updatePd('webglVendor', e.target.value); updatePd('webglRenderer', WEBGL_RENDERERS[e.target.value][0]); }} className="w-full">
                              {WEBGL_VENDORS.map(v => <option key={v} value={v}>{v}</option>)}
                            </CustomSelect>
                          </div>
                          <div>
                            <label className="text-muted text-xs uppercase tracking-wider font-semibold block mb-2">{t('fp.renderer')}</label>
                            <CustomSelect value={pd.webglRenderer} onChange={e => updatePd('webglRenderer', e.target.value)} className="w-full">
                              {(WEBGL_RENDERERS[pd.webglVendor] || []).map(r => <option key={r} value={r}>{r}</option>)}
                            </CustomSelect>
                          </div>
                        </div>
                      )}
                    </div>
                  </FpRow>

                  <FpRow label={t('fp.webgpu')} description={t('fp.webgpuDesc')}>
                    <ButtonTabs value={webgpuChoice(pd.webgpu)} onChange={v => updatePd('webgpu', v)} options={['Based on WebGL', 'Real', 'Disabled']} />
                    <p className="text-xs text-muted leading-relaxed">
                      {(() => {
                        const choice = webgpuChoice(pd.webgpu);
                        if (choice === 'Disabled') return t('fp.webgpuHelpDisabled');
                        if (choice === 'Real') return t('fp.webgpuHelpReal');
                        // fingerprint-chromium seeds its own WebGL GPU, so it keeps its own WebGPU too.
                        if (pd.browserCore === 'Chromium' && pd.antidetectEngine) return t('fp.webgpuHelpNative');
                        const info = webglSpoofed(pd, hostOs) ? webgpuInfoFromWebgl(pd.webglVendor, pd.webglRenderer) : null;
                        return info ? t('fp.webgpuHelpBased', { vendor: info.vendor, architecture: info.architecture || '-' }) : t('fp.webgpuHelpBasedReal');
                      })()}
                    </p>
                  </FpRow>

                  <div className="flex items-center gap-2.5 mt-10 mb-6">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'color-mix(in srgb, #10b981 14%, transparent)' }}>
                      <Monitor className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-foreground">{t('fp.hardwareConfig')}</h2>
                      <p className="text-xs text-muted-foreground">{t('fp.hardwareConfigSub')}</p>
                    </div>
                  </div>

                  <FpRow label={t('fp.cpuCores')}>
                    <div className="flex items-center gap-4">
                      <ButtonTabs value={pd.cpuType} onChange={v => updatePd('cpuType', v)} options={['Real', 'Custom']} />
                      {pd.cpuType === 'Custom' && (
                        <CustomSelect value={pd.cpuCores} onChange={e => updatePd('cpuCores', e.target.value)} className="w-[140px]">
                          {['2', '4', '6', '8', '10', '12', '16'].map(v => <option key={v} value={v}>{t('fp.coresUnit', { count: Number(v) })}</option>)}
                        </CustomSelect>
                      )}
                    </div>
                  </FpRow>

                  <FpRow label={t('fp.ram')}>
                    <div className="flex items-center gap-4">
                      <ButtonTabs value={pd.ramType} onChange={v => updatePd('ramType', v)} options={['Real', 'Custom']} />
                      {pd.ramType === 'Custom' && (
                        <CustomSelect value={pd.ramGb} onChange={e => updatePd('ramGb', e.target.value)} className="w-[140px]">
                          {['2', '4', '8', '16', '32'].map(v => <option key={v} value={v}>{t('fp.gbUnit', { value: v })}</option>)}
                        </CustomSelect>
                      )}
                    </div>
                  </FpRow>

                  {/* Device Name and MAC Address: unique per profile (main checks the workspace). No website can
                      read either through a browser; the help text says where SoftGlaze uses them. */}
                  <FpRow label={t('fp.deviceName')} description={t('fp.deviceNameDesc')}>
                    <div className="flex flex-col gap-3">
                      <ButtonTabs value={pd.deviceNameType} onChange={v => updatePd('deviceNameType', v)} options={['Real', 'Custom']} />
                      {pd.deviceNameType === 'Custom' && (
                        <div className="flex flex-wrap items-center gap-3">
                          <input type="text" aria-label={t('fp.deviceName')} value={pd.deviceName} onChange={e => updatePd('deviceName', e.target.value)} className="w-full max-w-[280px] bg-background border border-border rounded px-4 py-2 text-foreground outline-none focus:border-primary font-mono text-sm shadow-sm" />
                          <Button size="sm" variant="secondary" onClick={() => requestDeviceIdentity(pd.os, pd.id, ['deviceName'])} title={t('fp.genDeviceName')} className="gap-2 px-3 py-2">
                            <RefreshCcw className="w-4 h-4" aria-hidden="true" /> {t('fp.generateNew')}
                          </Button>
                        </div>
                      )}
                      {pd.deviceNameType === 'Custom' && pd.deviceName && deviceNameError(pd.deviceName, pd.os) && (
                        <p role="alert" className="text-xs text-red-400">{t(fontOsKey(pd.os) === 'Windows' ? 'fp.deviceNameInvalidWindows' : 'fp.deviceNameInvalid')}</p>
                      )}
                    </div>
                  </FpRow>

                  <FpRow label={t('fp.macAddress')} description={t('fp.macAddressDesc')}>
                    <div className="flex flex-col gap-3">
                      <ButtonTabs value={pd.macAddressType} onChange={v => updatePd('macAddressType', v)} options={['Real', 'Custom']} />
                      {pd.macAddressType === 'Custom' && (
                        <div className="flex flex-wrap items-center gap-3">
                          <input type="text" aria-label={t('fp.macAddress')} value={pd.macAddress} onChange={e => updatePd('macAddress', e.target.value)} className="w-full max-w-[280px] bg-background border border-border rounded px-4 py-2 text-foreground outline-none focus:border-primary font-mono text-sm shadow-sm" />
                          <Button size="sm" variant="secondary" onClick={() => requestDeviceIdentity(pd.os, pd.id, ['macAddress'])} title={t('fp.genMac')} className="gap-2 px-3 py-2">
                            <RefreshCcw className="w-4 h-4" aria-hidden="true" /> {t('fp.generateNew')}
                          </Button>
                        </div>
                      )}
                      {pd.macAddressType === 'Custom' && pd.macAddress && macAddressError(pd.macAddress) && (
                        <p role="alert" className="text-xs text-red-400">{t(macAddressError(pd.macAddress) === 'multicast' ? 'fp.macMulticast' : 'fp.macInvalid')}</p>
                      )}
                    </div>
                  </FpRow>

                  <div className="flex items-center gap-2.5 mt-10 mb-6">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'color-mix(in srgb, #8b5cf6 14%, transparent)' }}>
                      <Terminal className="w-4 h-4 text-purple-400" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-foreground">{t('fp.advancedSettings')}</h2>
                      <p className="text-xs text-muted-foreground">{t('fp.advancedSettingsSub')}</p>
                    </div>
                  </div>

                  <FpRow label={t('fp.doNotTrack')}>
                    <ButtonTabs value={pd.doNotTrack} onChange={v => updatePd('doNotTrack', v)} options={['Default', 'Open', 'Close']} />
                  </FpRow>

                  <FpRow label={t('fp.portScanProtection')}>
                    <div className="flex flex-col gap-1.5">
                      <ButtonTabs value={pd.portScanProtection} onChange={v => updatePd('portScanProtection', v)} options={['Enable', 'Close']} />
                      {/* Off by default: it wraps fetch, XHR and WebSocket in page JS, which real sites detect. */}
                      {/^enable/i.test(String(pd.portScanProtection || '')) && (
                        <span className="flex items-start gap-1.5 text-[11px] text-amber-500">
                          <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
                          <span>{t('fp.portScanWarning', { defaultValue: 'Replaces window.fetch, XHR.open and WebSocket inside the page. Some sites detect the patched functions and flag the session. Leave this off unless you specifically need local-port protection.' })}</span>
                        </span>
                      )}
                    </div>
                  </FpRow>

                  <FpRow label={t('fp.hardwareAcceleration')}>
                    <ButtonTabs value={hardwareAccelerationChoice(pd.hardwareAcceleration)} onChange={v => updatePd('hardwareAcceleration', v)} options={['Default', 'On', 'Off']} labels={{ Default: t('fp.hwDefault'), On: t('fp.hwOn'), Off: t('fp.hwOff') }} />
                    <p className="text-xs text-muted leading-relaxed">{t(`fp.hwHelp${hardwareAccelerationChoice(pd.hardwareAcceleration)}`)}</p>
                  </FpRow>

                  <FpRow label={t('fp.disableTls')}>
                    <ButtonTabs value={pd.disableTls} onChange={v => updatePd('disableTls', v)} options={['Open', 'Close']} />
                  </FpRow>

                  <FpRow label={t('fp.launchArgs')} description={t('fp.launchArgsDesc')}>
                    <textarea value={pd.launchArgs} onChange={e => updatePd('launchArgs', e.target.value)} rows="3" placeholder="--disable-notifications&#10;--disable-gpu" className="w-full bg-background border border-border rounded px-4 py-3 text-foreground outline-none focus:border-primary resize-y font-mono text-xs shadow-sm"></textarea>
                  </FpRow>

                </div>
              )}

              {activeTab === 'Advanced' && (
                <div className="max-w-4xl pe-4 pb-10">
                  <div className="flex items-center gap-2.5 mb-6">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'color-mix(in srgb, #3b82f6 14%, transparent)' }}>
                      <Settings2 className="w-4 h-4 text-blue-400" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-foreground">{t('advanced.coreSettings')}</h2>
                      <p className="text-xs text-muted-foreground">{t('advanced.coreSettingsSub')}</p>
                    </div>
                  </div>

                  {/* Extension (advancedExt) is saved but never read: team extensions load only through
                      "Load SoftGlaze extensions" below. */}
                  {SHOW_UNAPPLIED_SETTINGS && (
                    <FpRow label={t('advanced.extension')} description={t('advanced.extensionDesc')}>
                      <CustomSelect value={pd.advancedExt} onChange={e => updatePd('advancedExt', e.target.value)} className="w-[220px]">
                        <option value="Team">{t('advanced.teamExtensions')}</option>
                        <option value="None">{t('advanced.noExtensions')}</option>
                      </CustomSelect>
                    </FpRow>
                  )}

                  {/* Per-profile Data Sync is saved (syncItemsJson) but nothing reads it. */}
                  {SHOW_UNAPPLIED_SETTINGS && (
                    <FpRow label={t('advanced.dataSync')} description={t('advanced.dataSyncDesc')}>
                      <div className="space-y-4">
                        <ButtonTabs value={pd.advancedSync} onChange={v => updatePd('advancedSync', v)} options={['Global', 'Customize']} />
                        {pd.advancedSync === 'Customize' && (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-5 bg-background p-6 rounded border border-border shadow-sm">
                            <CustomCheckbox label={t('advanced.syncCookie')} checked={pd.syncItems.cookie} onChange={v => updateNestedPd('syncItems', 'cookie', v)} />
                            <CustomCheckbox label={t('advanced.syncPasswords')} checked={pd.syncItems.passwords} onChange={v => updateNestedPd('syncItems', 'passwords', v)} />
                            <CustomCheckbox label={t('advanced.syncBookmarks')} checked={pd.syncItems.bookmarks} onChange={v => updateNestedPd('syncItems', 'bookmarks', v)} />
                            <CustomCheckbox label={t('advanced.syncLocalStorage')} checked={pd.syncItems.localStorage} onChange={v => updateNestedPd('syncItems', 'localStorage', v)} />
                            <CustomCheckbox label={t('advanced.syncIndexedDB')} checked={pd.syncItems.indexedDB} onChange={v => updateNestedPd('syncItems', 'indexedDB', v)} />
                            <CustomCheckbox label={t('advanced.syncExtensionData')} checked={pd.syncItems.extensionData} onChange={v => updateNestedPd('syncItems', 'extensionData', v)} />
                            <CustomCheckbox label={t('advanced.syncHistory')} checked={pd.syncItems.history} onChange={v => updateNestedPd('syncItems', 'history', v)} />
                          </div>
                        )}
                      </div>
                    </FpRow>
                  )}

                  <FpRow label={t('advanced.searchEngine')} description={t('advanced.searchEngineHint')}>
                    <CustomSelect value={pd.browserSettings.searchEngine || 'default'} onChange={e => updateNestedPd('browserSettings', 'searchEngine', e.target.value)} className="w-full sm:w-[320px]" ariaLabel={t('advanced.searchEngine')}>
                      <option value="default">{t('advanced.searchEngineDefault')}</option>
                      {SEARCH_ENGINE_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </CustomSelect>
                  </FpRow>

                  <FpRow label={t('advanced.engineVersion')} description={t('advanced.engineVersionHint')}>
                    <CustomSelect value={pd.browserSettings.engineVersion || 'auto'} onChange={e => updateNestedPd('browserSettings', 'engineVersion', e.target.value)} className="w-full sm:w-[320px]" ariaLabel={t('advanced.engineVersion')}>
                      <option value="auto">{t('advanced.engineVersionAuto')}</option>
                      {engineVersions.map(v => <option key={v} value={v}>{v}</option>)}
                    </CustomSelect>
                  </FpRow>

                  {/* What this profile opens first; "Same as Settings" follows Settings > On Startup (src/main/startupMode.js). */}
                  <FpRow label={t('advanced.onStartup')}>
                    <CustomSelect value={['detection', 'last', 'blank'].includes(pd.browserSettings.startPage) ? pd.browserSettings.startPage : 'auto'} onChange={e => updateNestedPd('browserSettings', 'startPage', e.target.value)} className="w-full sm:w-[320px]" aria-label={t('advanced.onStartup')}>
                      <option value="auto">{t('advanced.startupAuto')}</option>
                      <option value="detection">{t('advanced.startupDetection')}</option>
                      <option value="last">{t('advanced.startupLastPage')}</option>
                      <option value="blank">{t('advanced.startupBlank')}</option>
                    </CustomSelect>
                  </FpRow>

                  <FpRow label={t('advanced.browserSettings')} description={SHOW_UNAPPLIED_SETTINGS ? t('advanced.browserSettingsDesc') : undefined}>
                    <div className="space-y-4">
                      {/* launchProfile reads loadExtensions whatever the Global/Customize choice, so it
                          stands on its own; the other per-profile switches are saved but never read. */}
                      <CustomCheckbox label={t('advanced.loadExtensions', 'Load SoftGlaze extensions (uses Chrome-for-Testing)')} checked={pd.browserSettings.loadExtensions} onChange={v => updateNestedPd('browserSettings', 'loadExtensions', v)} />
                      {SHOW_UNAPPLIED_SETTINGS && (
                        <>
                          <ButtonTabs value={pd.advancedBrowser} onChange={v => updatePd('advancedBrowser', v)} options={['Global', 'Customize']} />
                          {pd.advancedBrowser === 'Customize' && (
                            <div className="space-y-5 bg-background p-6 rounded border border-border shadow-sm">
                              <CustomCheckbox label={t('advanced.matchTimezone')} checked={pd.browserSettings.matchTimezone} onChange={v => updateNestedPd('browserSettings', 'matchTimezone', v)} />
                              <CustomCheckbox label={t('advanced.allowChromeSignIn')} checked={pd.browserSettings.allowChromeSignIn} onChange={v => updateNestedPd('browserSettings', 'allowChromeSignIn', v)} />
                              <CustomCheckbox label={t('advanced.offerTranslate')} checked={pd.browserSettings.offerTranslate} onChange={v => updateNestedPd('browserSettings', 'offerTranslate', v)} />
                              <CustomCheckbox label={t('advanced.disableDevTools')} checked={pd.browserSettings.disableDevTools} onChange={v => updateNestedPd('browserSettings', 'disableDevTools', v)} />
                              <CustomCheckbox label={t('advanced.disableExtInstall')} checked={pd.browserSettings.disableExtInstall} onChange={v => updateNestedPd('browserSettings', 'disableExtInstall', v)} />
                              <CustomCheckbox label={t('advanced.enableVirtualCamera')} checked={pd.browserSettings.enableVirtualCamera} onChange={v => updateNestedPd('browserSettings', 'enableVirtualCamera', v)} />
                              <CustomCheckbox label={t('advanced.enableMobileSim')} checked={pd.browserSettings.enableMobileSim} onChange={v => updateNestedPd('browserSettings', 'enableMobileSim', v)} />

                              <div className="border-t border-border my-6 pt-6">

                                <div className="space-y-4">
                                  <CustomCheckbox label={t('advanced.onlyOpenWithProxy')} checked={pd.browserSettings.onlyOpenWithProxy} onChange={v => updateNestedPd('browserSettings', 'onlyOpenWithProxy', v)} />
                                  <CustomCheckbox label={t('advanced.onlyOpenExtLoaded')} checked={pd.browserSettings.onlyOpenExtLoaded} onChange={v => updateNestedPd('browserSettings', 'onlyOpenExtLoaded', v)} />
                                  <CustomCheckbox label={t('advanced.secureAccess')} checked={pd.browserSettings.secureAccess} onChange={v => updateNestedPd('browserSettings', 'secureAccess', v)} />
                                  <CustomCheckbox label={t('advanced.disableVideos')} checked={pd.browserSettings.disableVideos} onChange={v => updateNestedPd('browserSettings', 'disableVideos', v)} />
                                </div>

                                <div className="flex items-center gap-3 mt-6 p-4 bg-surface rounded border border-border">
                                  <span className="text-sm text-foreground">{t('advanced.disableImagesOver')}</span>
                                  <input type="text" value={pd.browserSettings.disableImagesLimit} onChange={e => updateNestedPd('browserSettings', 'disableImagesLimit', e.target.value)} className="w-[80px] bg-background border border-border rounded px-3 py-1.5 text-center text-foreground outline-none focus:border-primary text-sm shadow-sm" />
                                  <span className="text-sm text-foreground">{t('advanced.disableImagesUnit')}</span>
                                </div>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </FpRow>

                  {/* Random Fingerprint: createProfile builds on a generated fingerprint, but this editor sends
                      every fingerprint field and they override the whole generated base, so the switch
                      changes nothing here. Quick generate and the onboarding wizard do randomise. */}
                  {SHOW_UNAPPLIED_SETTINGS && (
                    <FpRow label={t('advanced.randomFingerprint')} description={t('advanced.randomFingerprintDesc')}>
                      <ToggleSwitch checked={pd.randomFingerprint} onChange={v => updatePd('randomFingerprint', v)} />
                    </FpRow>
                  )}
                </div>
              )}
            </div>

            {/* Wraps instead of overflowing: on a narrow window Cancel and Save move below Preview Environment
                (which was clipped at 375 px). On a wide one it is the same single row. */}
            <div className="bg-surface border-t border-border p-5 flex flex-wrap gap-3 shrink-0 rounded-b">
              <Button variant="secondary" onClick={() => setPreviewDraft(pd)}><Fingerprint className="w-4 h-4 me-1.5" /> {t('editor.previewEnvironment')}</Button>
              <div className="ms-auto flex gap-3">
                <Button variant="secondary" onClick={closeEditor}>{t('common.cancel')}</Button>
                <Button variant="primary" onClick={handleSaveProfile} isLoading={saving}>{t('editor.saveProfile')}</Button>
              </div>
            </div>
          </div>

          <div className="hidden lg:flex w-80 shrink-0 bg-surface rounded border border-border p-5 flex-col shadow-sm h-fit sticky top-6">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-sm font-semibold text-foreground uppercase tracking-wider">{t('env.overview')}</h2>
            </div>
            
            <div className="space-y-1 text-sm max-h-[calc(100vh-220px)] overflow-y-auto pe-1">
              {(() => {
                const EnvRow = ({ k, v, mono }) => (
                  <div className="flex justify-between items-start gap-3 py-1.5">
                    <span className="text-muted text-xs shrink-0">{k}</span>
                    <span className={`text-foreground font-medium text-end text-xs ${mono ? 'font-mono break-all' : ''}`}>{v}</span>
                  </div>
                );
                const EnvHead = ({ children }) => (
                  <div className="text-[10px] uppercase tracking-wider font-bold text-primary/80 pt-3 pb-1 border-t border-border mt-2 first:mt-0 first:border-t-0 first:pt-0">{children}</div>
                );
                const deviceMem = Math.min(8, Number(pd.ramGb) || 8); // Chrome caps deviceMemory at 8
                // Mirrors what handleSaveProfile stores for the chosen setting.
                const rotationCount = rotationPoolIds(allProxies, pd.rotationProxyIds).length;
                const proxyKind = pd.proxyType === 'Local' ? t('env.localProxy', { protocol: pd.localProxyProtocol }) : pd.proxyType;
                const proxyText = pd.proxySetting === 'Custom'
                  ? (pd.proxyHost ? `${proxyKind} ${pd.proxyHost}:${pd.proxyPort || ''}` : t('env.directNoProxy'))
                  : pd.proxySetting === 'Rotating Proxy'
                    ? (rotationCount ? t('env.rotatingProxy', { count: rotationCount }) : t('env.directNoProxy'))
                    : (pd.selectedSavedProxy ? t('env.savedProxy') : t('env.directNoProxy'));
                const noiseTag = (on) => on === false ? t('env.real') : t('env.noise');
                const isFirefox = pd.browserCore === 'Firefox';
                const versionText = isFirefox ? pd.browserVersion
                  : (pinnedMajor ? `${pinnedMajor}${pinnedAvailable ? '' : ` (${t('env.notDownloaded')})`}` : `Auto${autoChromeMajor ? ` (${autoChromeMajor})` : ''}`);
                const locationText = pd.locationType === 'Block' ? t('env.locBlocked')
                  : `${pd.locationType === 'Custom' ? `${pd.locationLat || '?'}, ${pd.locationLng || '?'}` : optionLabel(t, pd.locationType)} · ${t(`env.locPerm_${geolocationPermission(pd)}`)}`;
                const displayLangText = pd.displayLangType === 'Custom' ? (pd.displayLangCustom || '?')
                  : (pd.displayLangType === 'Real' ? t('env.displayReal') : t('env.displaySameAsLanguage'));
                const fontsText = pd.fontsType === 'Custom' ? t('env.fontsCustom', { count: parseFontList(pd.fontsList).length }) : optionLabel(t, pd.fontsType);
                const webgpuText = (() => {
                  const choice = webgpuChoice(pd.webgpu);
                  if (choice !== 'Based on WebGL') return optionLabel(t, choice);
                  if (!isFirefox && pd.antidetectEngine) return t('env.webgpuNative');
                  const info = webglSpoofed(pd, hostOs) ? webgpuInfoFromWebgl(pd.webglVendor, pd.webglRenderer) : null;
                  return info ? `${info.vendor}${info.architecture ? ` ${info.architecture}` : ''}` : t('env.webgpuSameAsWebgl');
                })();
                const mediaText = pd.mediaDevice === 'Edit' ? t('env.mediaCounts', parseMediaCounts(pd.mediaDeviceCounts)) : optionLabel(t, pd.mediaDevice);
                const webrtcText = isFirefox ? t('env.webrtcFirefoxOff') : optionLabel(t, webrtcModeOf(pd.webrtc));
                return (
                  <>
                    <EnvHead>{t('env.headBrowserOs')}</EnvHead>
                    <EnvRow k={t('env.browser')} v={`${pd.browserCore} ${versionText}`} />
                    <EnvRow k={t('env.os')} v={/^All /.test(String(pd.osVersion || '')) ? t('env.osAllVersions', { os: pd.os }) : `${pd.os} ${pd.osVersion}`} />
                    <div className="flex flex-col gap-1.5 py-1.5">
                      <span className="text-muted text-xs">{t('env.userAgent')}</span>
                      <span className="text-primary font-mono text-[11px] bg-primary/5 border border-primary/20 p-2.5 rounded break-all leading-relaxed max-h-28 overflow-y-auto">{displayUA}</span>
                    </div>

                    <EnvHead>{t('env.headLocale')}</EnvHead>
                    <EnvRow k={t('env.timezone')} v={pd.timezoneType === 'Custom' ? pd.timezoneCustom : optionLabel(t, pd.timezoneType)} />
                    <EnvRow k={t('env.language')} v={pd.languageType === 'Custom' ? pd.languageCustom : optionLabel(t, pd.languageType)} />
                    <EnvRow k={t('env.location')} v={locationText} />
                    <EnvRow k={t('env.displayLang')} v={displayLangText} />

                    <EnvHead>{t('env.headScreenFonts')}</EnvHead>
                    <EnvRow k={t('env.resolution')} v={pd.resolutionType === 'Real' ? t('env.real') : `${pd.resolutionW}×${pd.resolutionH}`} />
                    <EnvRow k={t('env.fonts')} v={fontsText} />

                    <EnvHead>{t('env.headGraphics')}</EnvHead>
                    <EnvRow k={t('env.webglVendor')} v={pd.webglVendor} />
                    <EnvRow k={t('env.webglRenderer')} v={pd.webglRenderer} mono />
                    <EnvRow k={t('env.webgpu')} v={webgpuText} />

                    <EnvHead>{t('env.headHardware')}</EnvHead>
                    <EnvRow k={t('env.cpuCores')} v={t('fp.coresUnit', { count: Number(pd.cpuCores) })} />
                    <EnvRow k={t('env.ram')} v={t('fp.gbUnit', { value: pd.ramGb })} />
                    <EnvRow k={t('env.deviceMemory')} v={t('env.deviceMemoryValue', { value: deviceMem })} />

                    <EnvHead>{t('env.headNoise')}</EnvHead>
                    <EnvRow k={t('env.canvas')} v={noiseTag(pd.canvasNoise)} />
                    <p className="text-[11px] text-muted leading-snug pb-1">{t('env.canvasEngineNote')}</p>
                    <EnvRow k={t('env.webglImage')} v={noiseTag(pd.webglImageNoise)} />
                    <EnvRow k={t('env.audioContext')} v={noiseTag(pd.audioContextNoise)} />
                    <EnvRow k={t('env.clientRects')} v={noiseTag(pd.clientRectsNoise)} />
                    <EnvRow k={t('env.mediaDevice')} v={mediaText} />
                    <EnvRow k={t('env.doNotTrack')} v={optionLabel(t, pd.doNotTrack)} />
                    <EnvRow k={t('env.portScan')} v={optionLabel(t, pd.portScanProtection)} />

                    <EnvHead>{t('env.headNetworkDevice')}</EnvHead>
                    <EnvRow k={t('env.proxy')} v={proxyText} mono />
                    <EnvRow k={t('env.webrtc')} v={webrtcText} />
                    <EnvRow k={t('env.hardwareAcceleration')} v={t(`fp.hw${hardwareAccelerationChoice(pd.hardwareAcceleration)}`)} />
                    <EnvRow k={t('env.deviceName')} v={pd.deviceNameType === 'Real' ? t('env.real') : (pd.deviceName || '-')} mono />
                    <EnvRow k={t('env.mac')} v={pd.macAddressType === 'Real' ? t('env.real') : (pd.macAddress || '-')} mono />
                  </>
                );
              })()}
              <button onClick={() => setPreviewDraft(pd)} className="w-full mt-3 text-xs text-primary hover:text-primary-hover border border-primary/20 hover:border-primary/40 rounded py-2 transition flex items-center justify-center gap-1.5">
                <Fingerprint className="w-3.5 h-3.5" /> {t('env.openFullPreview')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---- List view ----
  return (
    <>
      <PageHeader
        eyebrow={t('header.eyebrow')}
        title={t('header.title')}
        description={t('header.description', { total: totalCount, running: runningCount })}
        actions={
          <div className="flex flex-wrap sm:justify-end gap-3" data-guide="profiles-toolbar">
            <Button variant="secondary" onClick={() => setShowTemplates(true)}>
              <LayoutTemplate className="h-4 w-4" />
              {t('header.templates')}
            </Button>
            <GuardedButton deny={perm.deny('profiles.create')} variant="secondary" onClick={() => setShowQuickGen(true)}>
              <FileSpreadsheet className="h-4 w-4" />
              {t('header.batchCreate')}
            </GuardedButton>
            <Button variant="secondary" onClick={() => softglazeApi.switcher.toggle().catch(() => {})} title={t('switcher.openTitle')}>
              <AppWindow className="h-4 w-4" />
              {t('switcher.open')}
            </Button>
            <div className="relative">
              <GuardedButton deny={perm.deny('profiles.create')} variant="secondary" aria-haspopup="dialog" aria-expanded={ioMenu === 'import'} onClick={() => setIoMenu(ioMenu === 'import' ? null : 'import')}>
                <Upload className="h-4 w-4" />
                {t('header.import')}
              </GuardedButton>
              {ioMenu === 'import' && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setIoMenu(null)} aria-hidden="true" />
                  <div role="dialog" aria-label={t('header.import')} onKeyDown={(e) => { if (e.key === 'Escape') setIoMenu(null); }} className="absolute end-0 top-full mt-2 z-40 w-72 rounded-lg border border-border bg-card p-3 shadow-xl space-y-3">
                    <p className="text-xs text-muted leading-relaxed">{t('header.importHint')}</p>
                    <Button variant="primary" size="sm" disabled={ioBusy} onClick={handleImportFile}>
                      {ioBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                      {t('header.importChoose')}
                    </Button>
                    <button type="button" onClick={handleDownloadTemplate} className="flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover transition">
                      <Download className="h-3.5 w-3.5" /> {t('header.importTemplate')}
                    </button>
                  </div>
                </>
              )}
            </div>
            <div className="relative">
              <GuardedButton deny={perm.deny('profiles.export')} variant="secondary" aria-haspopup="dialog" aria-expanded={ioMenu === 'export'} onClick={() => { setExportScope(visibleSelectedIds().length ? 'selected' : 'all'); setIoMenu(ioMenu === 'export' ? null : 'export'); }}>
                <Download className="h-4 w-4" />
                {t('header.export')}
              </GuardedButton>
              {ioMenu === 'export' && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setIoMenu(null)} aria-hidden="true" />
                  <div role="dialog" aria-label={t('header.export')} onKeyDown={(e) => { if (e.key === 'Escape') setIoMenu(null); }} className="absolute end-0 top-full mt-2 z-40 w-72 rounded-lg border border-border bg-card p-3 shadow-xl space-y-3">
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium text-muted mb-1">{t('header.exportScope')}</legend>
                      {[['selected', t('header.exportSelected', { count: visibleSelectedIds().length }), visibleSelectedIds().length === 0], ['all', t('header.exportAll'), false]].map(([id, label, off]) => (
                        <label key={id} className={`flex items-center gap-2 text-sm ${off ? 'opacity-50' : 'cursor-pointer'}`}>
                          <input type="radio" name="pf-export-scope" className="accent-[#6366f1]" checked={exportScope === id} disabled={off} onChange={() => setExportScope(id)} /> {label}
                        </label>
                      ))}
                    </fieldset>
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium text-muted mb-1">{t('header.exportFormat')}</legend>
                      {[['xlsx', t('header.exportExcel')], ['csv', t('header.exportCsv')]].map(([id, label]) => (
                        <label key={id} className="flex items-center gap-2 text-sm cursor-pointer">
                          <input type="radio" name="pf-export-format" className="accent-[#6366f1]" checked={exportFormat === id} onChange={() => setExportFormat(id)} /> {label}
                        </label>
                      ))}
                    </fieldset>
                    <Button variant="primary" size="sm" disabled={ioBusy} onClick={handleExportFile}>
                      {ioBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      {t('header.exportRun')}
                    </Button>
                  </div>
                </>
              )}
            </div>
            <GuardedButton
              deny={perm.deny('profiles.create')}
              variant="primary"
              data-guide="profiles-new"
              onClick={openCreate}
              className="bg-gradient-to-br from-blue-500 to-blue-600 text-white rounded-lg shadow-lg shadow-blue-500/25 hover:from-blue-500 hover:to-blue-600"
            >
              <Plus className="h-4 w-4" />
              {t('header.newProfile')}
            </GuardedButton>
          </div>
        }
      />
      <FirstSteps ready={loadedOnce && loadedSearch === '' && !perm.deny('profiles.create')} profiles={profiles} running={runningCount} onCreate={openCreate} onOpen={handleLaunch} />
      {/* Free plan: "24 of 25 profiles" counters (nothing on Pro or Enterprise). */}
      {planUsage && planUsage.isFree && <div className="-mt-3 mb-5"><PlanCounters usage={planUsage} /></div>}

      <div data-guide="profiles-stats" className="mb-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div
          className="rounded-xl p-4 flex items-center gap-3 animate-fade-up"
          style={{
            background: 'color-mix(in srgb, #3b82f6 8%, var(--card))',
            border: '1px solid color-mix(in srgb, #3b82f6 22%, transparent)',
          }}
        >
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'color-mix(in srgb, #3b82f6 14%, transparent)' }}
          >
            <Monitor className="w-5 h-5 text-blue-400" />
          </div>
          <div>
            <p className="text-2xl font-bold text-foreground font-display leading-none">{totalCount}</p>
            <p className="text-xs text-muted-foreground mt-1">{t('stats.totalProfiles')}</p>
          </div>
        </div>

        <div
          className="rounded-xl p-4 flex items-center gap-3 animate-fade-up"
          style={{
            background: 'color-mix(in srgb, #10b981 8%, var(--card))',
            border: '1px solid color-mix(in srgb, #10b981 22%, transparent)',
          }}
        >
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'color-mix(in srgb, #10b981 14%, transparent)' }}
          >
            <Activity className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <p className="text-2xl font-bold text-foreground font-display leading-none">{runningCount}</p>
            <p className="text-xs text-muted-foreground mt-1">{t('stats.runningNow')}</p>
          </div>
        </div>

        <div
          className="rounded-xl p-4 flex items-center gap-3 animate-fade-up"
          style={{
            background: 'color-mix(in srgb, #8b5cf6 8%, var(--card))',
            border: '1px solid color-mix(in srgb, #8b5cf6 22%, transparent)',
          }}
        >
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'color-mix(in srgb, #8b5cf6 14%, transparent)' }}
          >
            <ShieldCheck className="w-5 h-5 text-purple-400" />
          </div>
          <div>
            <p className="text-2xl font-bold text-foreground font-display leading-none">{proxiedCount}</p>
            <p className="text-xs text-muted-foreground mt-1">{t('stats.withProxy')}</p>
          </div>
        </div>
      </div>
      {error && <div className="mb-5 rounded border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">{error}</div>}
      {notice && <div role="status" className="mb-5 rounded border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">{notice}</div>}
      {Object.keys(geoWarnings).length > 0 && (
        <div role="status" className="mb-5 flex items-start gap-3 rounded border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-500">
          <ul className="flex-1 space-y-1">
            {Object.keys(geoWarnings).map((id) => {
              const prof = profiles.find((p) => String(p.id) === String(id));
              return <li key={id}>{t('launchWarnings.geo', { name: (prof && prof.title) || `#${id}` })}</li>;
            })}
          </ul>
          <button type="button" className="shrink-0 text-xs underline hover:no-underline" onClick={() => setGeoWarnings({})}>{t('launchWarnings.dismiss')}</button>
        </div>
      )}

      {/* Also shown while a queue runs, so Stop survives a remount; flex-wrap keeps every button visible. */}
      {(selectedIds.size > 0 || launchProgress) && (
        <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-primary/30 bg-primary/5 px-5 py-3.5 shadow-glow shadow-primary/10 transition-all">
          {selectedIds.size > 0 && <span className="text-sm text-primary font-bold">{t('bulk.selected', { count: selectedIds.size })}</span>}
          {launchProgress && (
            <span className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
              {launchPaused
                ? <Pause className="w-3.5 h-3.5 text-amber-500" />
                : <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />}
              {launchPaused
                ? t('bulk.launchPaused', { defaultValue: 'Paused · {{done}}/{{total}}', done: launchProgress.done, total: launchProgress.total })
                : t('bulk.launching', { done: launchProgress.done, total: launchProgress.total })}
              {launchPaused ? (
                <button type="button" onClick={resumeQueue} title={t('bulk.resume', { defaultValue: 'Resume queue' })}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/10 transition">
                  <Play className="w-3 h-3" /> {t('bulk.resume', { defaultValue: 'Resume' })}
                </button>
              ) : (
                <button type="button" onClick={pauseQueue} title={t('bulk.pause', { defaultValue: 'Pause between profiles' })}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-amber-500 hover:bg-amber-500/10 transition">
                  <Pause className="w-3 h-3" /> {t('bulk.pause', { defaultValue: 'Pause' })}
                </button>
              )}
              <button type="button" onClick={stopQueue} title={t('bulk.stop', { defaultValue: 'Stop the rest of the queue' })}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-red-400 hover:bg-red-500/10 transition">
                <Square className="w-3 h-3" /> {t('bulk.stop', { defaultValue: 'Stop' })}
              </button>
            </span>
          )}
          {selectedIds.size > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-2 ms-auto min-w-0">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground cursor-pointer select-none" title={t('bulk.queueTitle', 'Feed the selected profiles through a queue: keep a fixed number open at a time and start the next one as each is closed.')}>
              <input type="checkbox" checked={launchQueue} onChange={(e) => setLaunchQueue(e.target.checked)} disabled={bulkBusy} className="accent-primary" /> {t('bulk.queue', 'Queue')}
            </label>
            {/* Slots the queue keeps open; each frees when its browser closes. */}
            {launchQueue && (
              <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground me-1 select-none" title={t('bulk.queueWidthTitle', 'How many profiles stay open at the same time. The next one opens as soon as you close one.')}>
                <Select
                  value={launchQueueWidth}
                  onChange={(e) => setLaunchQueueWidth(Number(e.target.value) || 1)}
                  disabled={bulkBusy}
                  aria-label={t('bulk.queueWidthTitle', 'How many profiles stay open at the same time.')}
                  className="bg-card border border-border rounded-md px-1.5 py-0.5 text-[11.5px] text-foreground focus:border-primary outline-none cursor-pointer"
                >
                  {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
                {t('bulk.queueWidth', 'at a time')}
              </label>
            )}
            <GuardedButton deny={perm.deny('profiles.launch')} size="sm" disabled={bulkBusy} onClick={handleBulkLaunch} className="bg-emerald-600 hover:bg-emerald-500 text-white border-transparent">{t('bulk.launch')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.launch')} size="sm" disabled={bulkBusy || selectedIds.size < 2} onClick={handleSynchronize} className="bg-violet-600 hover:bg-violet-500 text-white border-transparent" title={t('bulk.synchronizeTitle')}><Combine className="w-3.5 h-3.5 me-1" /> {t('bulk.synchronize')}</GuardedButton>
            <Button size="sm" variant="secondary" disabled={bulkBusy} onClick={handleBulkClose}>{t('bulk.close')}</Button>
            <GuardedButton deny={perm.deny('profiles.edit')} size="sm" variant="secondary" disabled={bulkBusy} onClick={() => setShowWindowMode(true)} title={t('bulk.windowModeTitle')}><AppWindow className="w-3.5 h-3.5 me-1" /> {t('bulk.windowMode')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.edit')} size="sm" variant="secondary" disabled={bulkBusy} onClick={() => setShowMoveGroup(true)} title={t('bulk.moveToGroupTitle')}><FolderInput className="w-3.5 h-3.5 me-1" /> {t('bulk.moveToGroup')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.edit')} size="sm" variant="secondary" disabled={bulkBusy} onClick={() => setShowTagModal(true)} title={t('bulk.tagTitle')}><Tag className="w-3.5 h-3.5 me-1" /> {t('bulk.tag')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.edit')} size="sm" variant="secondary" disabled={bulkBusy} onClick={() => { setRenameStart(1); setShowRenameModal(true); }} title={t('bulk.renameTitle')}><Pencil className="w-3.5 h-3.5 me-1" /> {t('bulk.rename')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.edit')} size="sm" variant="secondary" disabled={bulkBusy} onClick={() => setShowReassignModal(true)} title={t('bulk.reassignProxyTitle')}><Link2 className="w-3.5 h-3.5 me-1" /> {t('bulk.reassignProxy')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.edit')} size="sm" variant="secondary" disabled={bulkBusy} onClick={handleBulkCaptchaFix} title={tc('bulk.fixTitle')}><ShieldCheck className="w-3.5 h-3.5 me-1" /> {tc('bulk.fix')}</GuardedButton>
            <GuardedButton deny={perm.deny('profiles.share')} size="sm" variant="secondary" disabled={bulkBusy} onClick={() => setShowShareModal(true)} title={t('bulk.shareTitle')}><Share2 className="w-3.5 h-3.5 me-1" /> {t('bulk.share')}</GuardedButton>
            <Button size="sm" variant="secondary" disabled={bulkBusy || selectedIds.size < 2} onClick={openCompare} title={t('bulk.compareTitle')}><GitCompare className="w-3.5 h-3.5 me-1" /> {t('bulk.compare')}</Button>
            <GuardedButton deny={perm.deny('profiles.delete')} size="sm" variant="danger" disabled={bulkBusy} onClick={handleBulkDelete}>{t('bulk.delete')}</GuardedButton>
            <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={clearSelection}>{t('bulk.clear')}</Button>
          </div>
          )}
        </div>
      )}
      
      <div data-guide="profiles-filters" className="mb-6 flex flex-wrap items-center gap-3 bg-card p-3 rounded-xl border border-border hover:border-border-strong transition-colors">
        <CustomSelect value={filterGroup} onChange={(e) => setFilterGroup(e.target.value)} className="w-auto">
          <option value="all">{t('filters.allGroups')}</option>
          <option value="ungrouped">{t('filters.ungrouped')}</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </CustomSelect>

        <div className="relative">
          <button type="button" aria-haspopup="dialog" aria-expanded={tagMenuOpen} onClick={() => setTagMenuOpen((v) => !v)} className="h-10 px-3 rounded-lg border border-border bg-input-background text-sm text-foreground inline-flex items-center gap-2 hover:border-border-strong">
            <Tag className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
            {filterTags.length === 0 ? t('filters.allTags') : t('filters.tagsSelected', { count: filterTags.length })}
            <ChevronDown className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
          </button>
          {tagMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setTagMenuOpen(false)} aria-hidden="true" />
              <div role="dialog" aria-label={t('filters.allTags')} onKeyDown={(e) => { if (e.key === 'Escape') setTagMenuOpen(false); }} className="absolute start-0 top-full mt-2 z-40 w-64 max-h-80 overflow-y-auto rounded-lg border border-border bg-card p-3 shadow-xl space-y-2">
                <div role="group" aria-label={t('filters.matchMode')} className="flex rounded-md border border-border bg-background p-0.5">
                  {[['any', t('filters.tagsAny')], ['all', t('filters.tagsAll')]].map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={filterTagMode === id} onClick={() => setFilterTagMode(id)} className={`flex-1 h-7 rounded text-[11.5px] font-medium ${filterTagMode === id ? 'bg-primary/15 text-primary' : 'text-muted hover:text-foreground'}`}>{label}</button>
                  ))}
                </div>
                {tagSummary.length === 0 && <p className="text-xs text-muted py-2">{t('tagManager.empty')}</p>}
                {tagSummary.map((tg) => (
                  <label key={tg.name} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input type="checkbox" className="accent-[#6366f1]" checked={filterTags.some((x) => x.toLowerCase() === tg.name.toLowerCase())} onChange={(e) => setFilterTags((cur) => (e.target.checked ? [...cur, tg.name] : cur.filter((x) => x.toLowerCase() !== tg.name.toLowerCase())))} />
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: tg.color }} aria-hidden="true" />
                    <span className="truncate flex-1" title={tg.name}>{tg.name}</span>
                    <span className="text-xs text-muted tabular-nums">{tg.count}</span>
                  </label>
                ))}
                <div className="flex items-center justify-between pt-1">
                  <button type="button" disabled={filterTags.length === 0} onClick={() => setFilterTags([])} className="text-xs text-muted hover:text-foreground disabled:opacity-40">{t('filters.clearTags')}</button>
                  <button type="button" onClick={() => { setTagMenuOpen(false); setShowTagManager(true); }} className="text-xs font-medium text-primary hover:text-primary-hover">{t('tagManager.open')}</button>
                </div>
              </div>
            </>
          )}
        </div>

        <CustomSelect value={filterProxy} onChange={(e) => setFilterProxy(e.target.value)} className="w-auto">
          <option value="">{t('filters.allProxies')}</option>
          <option value="none">{t('filters.directNoProxy')}</option>
          {allProxies.map((px) => <option key={px.id} value={px.id}>{px.name}</option>)}
          {freeProxies.length > 0 && (
            <optgroup label={t('proxy.optgroupFree')}>
              {freeProxies.map((px) => <option key={px.id} value={px.id}>{px.host}:{px.port}</option>)}
            </optgroup>
          )}
        </CustomSelect>

        <CustomSelect value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className="w-auto">
          <option value="all">{t('filters.anyStatus')}</option>
          <option value="used">{t('filters.used', { defaultValue: 'Used' })}</option>
          <option value="unused">{t('filters.unused', { defaultValue: 'Unused' })}</option>
          <option value="running">{t('filters.running')}</option>
          <option value="proxied">{t('filters.hasProxy')}</option>
          <option value="direct">{t('filters.noProxy')}</option>
        </CustomSelect>

        <div className="relative flex-1 min-w-[200px] max-w-[300px]">
          <Search className="w-4 h-4 absolute inset-s-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('filters.searchPlaceholder')} className="w-full bg-input-background border border-border rounded ps-9 pe-3 py-2 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary transition" />
        </div>
        <CustomSelect value={captchaFilter} onChange={(e) => setCaptchaFilter(e.target.value)} className="w-auto" ariaLabel={tc('filter.any')}>
          <option value="all">{tc('filter.any')}</option>
          <option value="veryHigh">{tc('filter.veryHigh')}</option>
          <option value="high">{tc('filter.high')}</option>
          <option value="some">{tc('filter.some')}</option>
          <option value="low">{tc('filter.low')}</option>
          <option value="fixable">{tc('filter.fixable')}</option>
        </CustomSelect>

        <CustomSelect value={captchaSort} onChange={(e) => setCaptchaSort(e.target.value)} className="w-auto" ariaLabel={tc('sort.default')}>
          <option value="">{tc('sort.default')}</option>
          <option value="risk-desc">{tc('sort.riskDesc')}</option>
          <option value="risk-asc">{tc('sort.riskAsc')}</option>
        </CustomSelect>

        {(filterGroup !== 'all' || filterTags.length > 0 || filterProxy || filterStatus !== 'all' || captchaFilter !== 'all' || captchaSort || search) && (
          <Button variant="ghost" size="sm" onClick={() => { setFilterGroup('all'); setFilterTags([]); setFilterProxy(''); setFilterStatus('all'); setCaptchaFilter('all'); setCaptchaSort(''); setSearch(''); }}>{t('filters.clearFilters')}</Button>
        )}
        {filterPresets.length > 0 && (
          <CustomSelect value="" onChange={(e) => applyPreset(filterPresets.find((x) => x.name === e.target.value))} className="w-auto">
            <option value="">{t('filters.savedFilters')}</option>
            {filterPresets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
          </CustomSelect>
        )}
        <Button variant="ghost" size="sm" onClick={() => setShowPresetName(true)} title={t('filters.savePresetTitle')}><Bookmark className="w-3.5 h-3.5 me-1" /> {t('filters.save')}</Button>
        <span className="ms-auto text-sm text-muted-foreground font-medium bg-elevated px-3 py-1.5 rounded-lg border border-border">{t('filters.profileCount', { count: filteredProfiles.length })}</span>
      </div>
      
      <Card data-guide="profiles-table" className="bg-card border border-border hover:border-border-strong transition-colors flex flex-col flex-1 rounded-xl">
        <CardContent className="p-0 overflow-auto flex-1 rounded-xl">
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[1120px] border-collapse text-start text-sm whitespace-nowrap">
              <thead className="bg-elevated text-muted-foreground text-[10px] uppercase tracking-wider font-semibold border-b border-border sticky top-0 z-10">
                <tr>
                  <th className="px-5 py-4 w-12 text-center">
                    <button type="button" onClick={toggleSelectAll} className={`w-4 h-4 mx-auto rounded border flex items-center justify-center transition ${filteredProfiles.length > 0 && selectedIds.size === filteredProfiles.length ? 'bg-primary border-primary' : 'bg-input-background border-border hover:border-border-strong'}`}>
                      {filteredProfiles.length > 0 && selectedIds.size === filteredProfiles.length && <span className="w-2 h-2 bg-white rounded-sm" />}
                    </button>
                  </th>
                  <th className="px-5 py-4">{t('table.name')}</th>
                  <th className="px-5 py-4">{t('table.proxy')}</th>
                  <th className="px-3 py-4">{t('table.created')}</th>
                  <th className="px-2 py-4 whitespace-nowrap">{tc('column')}</th>
                  <th className="px-3 py-4">{t('table.lastUsed')}</th>
                  <th className="px-5 py-4 text-end">{t('table.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredProfiles.length === 0 && (
                  <tr>
                    <td colSpan="7" className="p-12">
                       <EmptyState title={t('table.emptyTitle')} description={t('table.emptyDesc')} icon={<Monitor className="w-10 h-10 text-muted" />} />
                    </td>
                  </tr>
                )}
                {pagedProfiles.map((p) => (
                  <tr key={p.id} className="border-b border-border hover:bg-secondary/50 transition-colors group">
                    <td className="px-5 py-3.5 text-center">
                      <button type="button" onClick={() => toggleSelect(p.id)} className={`w-4 h-4 mx-auto rounded border flex items-center justify-center transition ${selectedIds.has(p.id) ? 'bg-primary border-primary' : 'bg-input-background border-border hover:border-border-strong'}`}>
                        {selectedIds.has(p.id) && <span className="w-2 h-2 bg-white rounded-sm" />}
                      </button>
                    </td>
                    <td className="px-5 py-3.5 font-medium text-foreground">
                      <div className="flex items-center gap-3">
                        {runningIds.has(p.id) ? (
                          <div className="relative flex h-2.5 w-2.5 shrink-0">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
                          </div>
                        ) : (
                          <span className="w-2.5 h-2.5 rounded-full bg-muted-foreground/40 shrink-0" />
                        )}
                        {p.browserBrand && normalizeBrandId(p.browserBrand) !== 'Chrome' && (
                          <span
                            className="shrink-0"
                            style={{ color: (BROWSER_BRANDS.find((b) => b.id === normalizeBrandId(p.browserBrand)) || {}).accent }}
                            title={t('row.presentsAs', { brand: normalizeBrandId(p.browserBrand) })}
                          >
                            <BrandMark id={p.browserBrand} className="w-3.5 h-3.5" />
                          </span>
                        )}
                        {/* Capped so the name, its badges and the age tag fit at 1440 px with no sideways scroll */}
                        {renamingId === p.id ? (
                          <span className="shrink-0 inline-flex flex-col">
                            <span className="inline-flex items-center gap-1">
                              <input
                                autoFocus
                                value={renameDraft}
                                maxLength={120}
                                disabled={renameBusy}
                                aria-label={t('row.renameLabel')}
                                aria-invalid={renameError ? true : undefined}
                                onChange={(e) => { setRenameDraft(e.target.value); setRenameError(''); }}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === 'Enter') { e.preventDefault(); saveRename(p); }
                                  else if (e.key === 'Escape') { e.preventDefault(); cancelRename(); }
                                }}
                                className="w-44 bg-input-background border border-border rounded px-2 py-1 text-sm text-foreground outline-none focus:border-primary"
                              />
                              <button type="button" disabled={renameBusy} onClick={() => saveRename(p)} aria-label={t('row.renameSave')} title={t('row.renameSave')} className="w-7 h-7 grid place-items-center rounded text-emerald-400 hover:bg-secondary disabled:opacity-50">{renameBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}</button>
                              <button type="button" disabled={renameBusy} onClick={cancelRename} aria-label={t('row.renameCancel')} title={t('row.renameCancel')} className="w-7 h-7 grid place-items-center rounded text-muted hover:bg-secondary disabled:opacity-50"><X className="w-3.5 h-3.5" /></button>
                            </span>
                            {renameError && <span role="alert" className="mt-1 max-w-[260px] whitespace-normal text-[11px] text-red-400">{renameError}</span>}
                          </span>
                        ) : (
                          <>
                            <span className="truncate max-w-[200px]" title={p.title} onDoubleClick={() => { if (!perm.deny('profiles.edit')) startRename(p); }}>{p.title}</span>
                            {!perm.deny('profiles.edit') && (
                              <button type="button" onClick={() => startRename(p)} aria-label={t('row.renameAction', { name: p.title })} title={t('row.renameAction', { name: p.title })} className="shrink-0 w-6 h-6 grid place-items-center rounded text-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-secondary transition-opacity"><Pencil className="w-3 h-3" /></button>
                            )}
                            <DiscussButton type="profile" id={p.id} className="shrink-0" />
                          </>
                        )}
                        {Array.isArray(p.tags) && p.tags.length > 0 && (() => {
                          const chips = visibleTagChips(p.tags, 2);
                          const colors = colorsFromSummary(tagSummary);
                          return (
                            <span className="shrink-0 inline-flex items-center gap-1" title={chips.all.join(', ')}>
                              {chips.shown.map((tag) => {
                                const bg = tagColorOf(tag, colors);
                                return <span key={tag} className="max-w-[84px] truncate rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: bg, color: textOnColor(bg) }}>{tag}</span>;
                              })}
                              {chips.more > 0 && <span className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold bg-secondary text-muted">+{chips.more}</span>}
                            </span>
                          );
                        })()}
                        {(p.launchCount > 0 || p.lastUsedAt) && (
                          <span
                            title={p.lastUsedAt ? formatDateTime(p.lastUsedAt) : t('row.used', { defaultValue: 'Used' })}
                            className="shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/12 text-emerald-400 border border-emerald-500/25"
                          >
                            ✓ {t('row.used', { defaultValue: 'Used' })}
                          </span>
                        )}
                        {(p.deviceClass === 'mobile' || /android/i.test(p.os || '')) && (
                          <span
                            title={t('row.mobileTitle')}
                            className="shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-teal-500/12 text-teal-400 border border-teal-500/25"
                          >
                            <Smartphone className="w-3 h-3" /> {t('row.mobile')}
                          </span>
                        )}
                        {locks[p.id] && !locks[p.id].mine && (
                          <span
                            title={t('row.inUseBy', { member: locks[p.id].memberName || t('row.anotherMember') })}
                            className="shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-amber-500/12 text-amber-400 border border-amber-500/25"
                          >
                            <Lock className="w-3 h-3" /> {locks[p.id].memberName || t('row.inUse')}
                          </span>
                        )}
                        {p.twoFactorSeed && (
                          <button
                            type="button"
                            onClick={() => handleCopy2fa(p.id)}
                            title={t('row.copy2fa')}
                            className="relative shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-violet-500/12 text-violet-300 border border-violet-500/25 hover:bg-violet-500/20 transition"
                          >
                            {copied2fa === p.id ? <><Check className="w-3 h-3" /> {t('row.copied')}</> : <><KeyRound className="w-3 h-3" /> {t('row.twoFa')}</>}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-2">
                        {p.proxy && p.proxy.lastStatus && (
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ background: p.proxy.lastStatus === 'ok' ? '#10b981' : (p.proxy.lastStatus === 'fail' ? '#ef4444' : '#9ca3af') }}
                            title={`${t('row.proxyStatus')} ${p.proxy.lastStatus}${p.proxy.lastLatencyMs != null ? ` · ${p.proxy.lastLatencyMs}ms` : ''}${p.proxy.lastCountry ? ` · ${p.proxy.lastCountry}` : ''}`}
                          />
                        )}
                        {p.proxyInfoString ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium font-mono bg-blue-500/10 text-blue-400 border border-blue-500/20">
                            <Link2 className="w-3 h-3" />
                            {p.proxyInfoString.split(':')[0]}
                          </span>
                        ) : (p.systemProxyBehavior === 'PROFILE_PROXY' && !p.proxyId) ? (
                          // Its proxy was deleted (or a copy left out one the member may not use): launch
                          // refuses it until a proxy is assigned, so say so here instead of "Direct".
                          <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium bg-amber-500/10 text-amber-400 border border-amber-500/25" title={t('permNotes.proxyMissingTitle')}>
                            <AlertTriangle className="w-3 h-3" />
                            {t('permNotes.proxyMissing')}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium bg-secondary text-muted-foreground border border-border">
                            {t('row.direct')}
                          </span>
                        )}
                        {/* Only where the profile's proxy can rotate; a "use only" share too (main checks it) */}
                        {p.proxy && p.proxy.canRotate && (
                          <GuardedButton deny={perm.deny('proxies.manage') || perm.deny('profiles.launch')} size="sm" variant="ghost" className="px-2" onClick={() => handleRotateIp(p)} disabled={rotatingIpId === p.id} title={t('row.rotateIpTitle')} aria-label={t('row.rotateIp')}>
                            {rotatingIpId === p.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />}
                          </GuardedButton>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3.5 text-muted-foreground text-xs">
                      <div className="flex items-center gap-1.5 whitespace-nowrap">
                        <span title={formatDateTime(p.createdAt)}>{formatDate(p.createdAt)}</span>
                        <ProfileAgeBadge createdAt={p.createdAt} stat={warmStats[p.id]} formatAgo={relTime} />
                      </div>
                    </td>
                    <td className="px-2 py-3.5">
                      <CaptchaBadge score={captchaScores[p.id]} onClick={() => setCaptchaProfile({ id: p.id, title: p.title, canEdit: p.canEdit })} />
                    </td>
                    <td className="px-3 py-3.5 text-muted-foreground">
                      <button onClick={() => setActivityProfile({ id: p.id, title: p.title })} className="inline-flex items-center gap-2 hover:text-foreground transition text-xs" title={t('row.viewActivity')}>
                        <History className="h-3.5 w-3.5" />
                        <span title={p.lastUsedAt ? formatDateTime(p.lastUsedAt) : t('row.neverUsed')}>{p.lastUsedAt ? relTime(p.lastUsedAt) : t('relTime.never')}</span>
                        {p.launchCount ? <span className="text-[10px] bg-elevated border border-border px-1.5 py-0.5 rounded font-semibold ms-1">{p.launchCount}×</span> : null}
                      </button>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex justify-end gap-1">
                        {runningIds.has(p.id) ? (
                          <Button size="sm" variant="danger" onClick={() => handleBulkClose([p.id])} className="px-3" title={t('actions.stop')}>
                            <Square className="w-3.5 h-3.5 me-1" /> {t('actions.stop')}
                          </Button>
                        ) : (locks[p.id] && !locks[p.id].mine) ? (
                          <Button size="sm" variant="ghost" disabled className="px-3 opacity-60 cursor-not-allowed" title={t('actions.inUseTitle', { member: locks[p.id].memberName || t('row.anotherMember') })}>
                            <Lock className="w-3.5 h-3.5 me-1" /> {t('row.inUse')}
                          </Button>
                        ) : (
                          <GuardedButton deny={perm.deny('profiles.launch')} size="sm" className="bg-emerald-600 hover:bg-emerald-500 text-white shadow-glow shadow-emerald-500/20 px-3" onClick={() => handleLaunch(p.id)} title={t('actions.launch')}>
                            <Play className="w-3.5 h-3.5 me-1" /> {t('actions.launch')}
                          </GuardedButton>
                        )}

                        <div className="w-px h-6 bg-border mx-1 my-auto" />

                        <Button size="sm" variant="ghost" className="px-2" onClick={() => setEnvProfile(p)} title={t('actions.environmentOverview')}>
                          <Fingerprint className="w-4 h-4" />
                        </Button>
                        <GuardedButton deny={perm.denyRow('profiles.edit', p)} size="sm" variant="ghost" className="px-2" onClick={() => openEdit(p)} title={t('actions.editConfig')} aria-label={t('actions.editConfig')}>
                          <Settings2 className="w-4 h-4" />
                        </GuardedButton>
                        {/* Off only when both export and import are refused (always so for a "use only" share). */}
                        <GuardedButton deny={perm.denyCookieExport(p) && perm.denyCookieImport(p)} size="sm" variant="ghost" className="px-2" onClick={() => setCookieProfile({ id: p.id, title: p.title, canEdit: p.canEdit })} title={t('actions.manageCookies')} aria-label={t('actions.manageCookies')}>
                          <Cookie className="w-4 h-4" />
                        </GuardedButton>
                        <GuardedButton deny={perm.denyRow('proxies.manage', p)} size="sm" variant="ghost" className="px-2" onClick={() => setRotationProfile({ id: p.id, title: p.title })} title={t('actions.proxyRotation')} aria-label={t('actions.proxyRotation')}>
                          <Shuffle className="w-4 h-4" />
                        </GuardedButton>
                        <GuardedButton deny={perm.deny('profiles.create')} size="sm" variant="ghost" className="px-2" onClick={() => handleClone(p.id)} title={cloneTitle(p, 'actions.cloneSame')} aria-label={cloneTitle(p, 'actions.cloneSame')}>
                          <Copy className="w-4 h-4" />
                        </GuardedButton>
                        <GuardedButton deny={perm.deny('profiles.create')} size="sm" variant="ghost" className="px-2" onClick={() => handleClone(p.id, true)} title={cloneTitle(p, 'actions.cloneNew')} aria-label={cloneTitle(p, 'actions.cloneNew')}>
                          <Dices className="w-4 h-4" />
                        </GuardedButton>

                        <div className="w-px h-6 bg-border mx-1 my-auto" />

                        <GuardedButton deny={perm.denyRow('profiles.delete', p)} size="sm" variant="ghost" className="px-2.5 text-red-400 hover:text-red-300 hover:bg-red-500/10" onClick={() => handleDelete(p.id, p.title)} title={t('actions.moveToTrash')} aria-label={t('actions.moveToTrash')}>
                          <Trash2 className="w-4 h-4" />
                        </GuardedButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
        {filteredProfiles.length > 0 && (
          <div className="shrink-0 border-t border-border bg-card/95 px-4 py-2.5 rounded-b-xl">
            <Pager total={filteredProfiles.length} page={safePage} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} />
          </div>
        )}
      </Card>

      {preLaunch && (
        <PreLaunchCheckModal
          items={preLaunch.items}
          onDecide={preLaunch.resolve}
          canStopAsking={!perm.denyWorkspaceSettings()}
          // The fixes edit the profiles: off when none of them may be edited ("use only" shares).
          denyFix={perm.denyRow('profiles.edit', { canEdit: preLaunch.items.some((it) => it.profile.canEdit !== false) })}
        />
      )}
      {captchaProfile && (
        <CaptchaScoreModal
          profile={captchaProfile}
          running={runningIds.has(captchaProfile.id)}
          onClose={() => setCaptchaProfile(null)}
          onLeakCheck={() => { setLeakProfile(captchaProfile); setCaptchaProfile(null); }}
          onChanged={(id, fresh) => { if (fresh) setCaptchaScores((prev) => ({ ...prev, [id]: fresh })); loadData(); }}
          // What main refuses: profile fixes need edit access, the cookie switch is a workspace setting,
          // warm-up needs automation.run.
          denyProfileFix={perm.denyRow('profiles.edit', captchaProfile)}
          denyWorkspace={perm.denyWorkspaceSettings()}
          denyWarmUp={perm.deny('automation.run')}
        />
      )}
      {leakProfile && (
        <LeakCheckModal
          profileId={leakProfile.id}
          profileName={leakProfile.title}
          onClose={() => setLeakProfile(null)}
        />
      )}
      {cookieProfile && (
        <CookieManagerModal
          profileId={cookieProfile.id}
          profileName={cookieProfile.title}
          denyExport={perm.denyCookieExport(cookieProfile)}
          denyImport={perm.denyCookieImport(cookieProfile)}
          denyBulk={perm.deny('profiles.edit')}
          onClose={() => setCookieProfile(null)}
        />
      )}
      {rotationProfile && (
        <ProxyRotationModal
          profileId={rotationProfile.id}
          profileName={rotationProfile.title}
          onClose={() => setRotationProfile(null)}
          onSaved={loadData}
        />
      )}
      {envProfile && (
        <EnvironmentOverviewModal profile={envProfile} onClose={() => setEnvProfile(null)} />
      )}
      {previewDraft && (
        <EnvironmentOverviewModal profile={previewDraft} onClose={() => setPreviewDraft(null)} />
      )}
      {deleteTarget && (
        <DeleteProfileModal
          profile={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => { setDeleteTarget(null); loadData(); }}
        />
      )}
      {showTemplates && (
        <TemplatesModal onClose={() => setShowTemplates(false)} onProfilesChanged={loadData} />
      )}
      {showQuickGen && (
        <QuickGenerateModal osPlatforms={OS_PLATFORMS} groups={groups} proxies={allProxies} freeProxies={freeProxies} proxyGroups={proxyGroups} onClose={() => setShowQuickGen(false)} onGenerate={handleQuickGenerate} onCreateGroup={async (name) => { const g = await softglazeApi.groups.create({ name }); await loadData(); return g; }} />
      )}
      {showBrowserManager && (
        <BrowserManagerModal onClose={() => setShowBrowserManager(false)} onInstalled={refreshInstalledBrowsers} />
      )}
      {activityProfile && (
        <ActivityModal profileId={activityProfile.id} profileName={activityProfile.title} onClose={() => setActivityProfile(null)} />
      )}
      {showWindowMode && (
        <WindowModeModal ids={visibleSelectedIds()} onClose={() => setShowWindowMode(false)} onChanged={loadData} />
      )}
      {showMoveGroup && (
        <MoveGroupModal count={visibleSelectedIds().length} groups={groups} busy={bulkBusy} onClose={() => setShowMoveGroup(false)} onMove={handleMoveToGroup} />
      )}
      {showTagManager && (
        <TagManagerModal canEdit={!perm.deny('profiles.edit')} onClose={() => setShowTagManager(false)} onChanged={loadData} />
      )}
      {showTagModal && (
        <TagModal
          onClose={() => setShowTagModal(false)}
          count={selectedIds.size}
          tagInput={tagInput}
          setTagInput={setTagInput}
          allTags={allTags}
          bulkBusy={bulkBusy}
          onAssign={handleTagAssign}
        />
      )}
      {showRenameModal && (
        <RenameModal
          onClose={() => setShowRenameModal(false)}
          count={selectedIds.size}
          renamePrefix={renamePrefix}
          setRenamePrefix={setRenamePrefix}
          renameStart={renameStart}
          setRenameStart={setRenameStart}
          bulkBusy={bulkBusy}
          onRename={handleBulkRename}
        />
      )}
      {showReassignModal && (
        <ProxyReassignModal
          onClose={() => setShowReassignModal(false)}
          count={selectedIds.size}
          allProxies={allProxies}
          proxyGroups={proxyGroups}
          bulkBusy={bulkBusy}
          onApply={handleReassignProxy}
        />
      )}
      {showShareModal && (
        <ShareProfileModal profileIds={visibleSelectedIds()} onClose={() => setShowShareModal(false)} />
      )}
      {compareProfiles && (
        <CompareProfilesModal profiles={compareProfiles} onClose={() => setCompareProfiles(null)} />
      )}
      {showPresetName && (
        <NameDialog
          title={t('filters.savePresetTitle')}
          label={t('filters.savePresetPrompt')}
          saveLabel={t('filters.save')}
          cancelLabel={t('filters.cancel')}
          maxLength={40}
          onSave={saveCurrentPreset}
          onClose={() => setShowPresetName(false)}
        />
      )}
    </>
  );
}