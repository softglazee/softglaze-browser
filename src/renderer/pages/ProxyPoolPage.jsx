import Select from '@/components/ui/Select.jsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import DiscussButton from '@/components/team/DiscussPanel.jsx';
import { Activity, Copy, Check, Edit, Loader2, Plus, RefreshCcw, Search, Trash2, Upload, ChevronDown, X, Globe, Wifi, ShieldCheck, ShieldOff, Server, Boxes, FolderPlus, Folder, Tag, FolderInput, AlertTriangle, Zap, Turtle } from 'lucide-react';

const CHECK_LEVEL_COLOR = { INFO: 'text-sky-300', SUCCESS: 'text-emerald-400', WARN: 'text-amber-400', ERROR: 'text-red-400' };
const GRADE_COLOR = { A: 'text-emerald-400', B: 'text-lime-400', C: 'text-amber-400', D: 'text-orange-400', F: 'text-red-400' };
function fmtDuration(ms) {
  if (ms == null) return '-';
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

import EmptyState from '@/components/EmptyState.jsx';
import { AreaChart } from '@/components/charts/Charts.jsx';
import { Clock, History, RotateCw, ArrowUpRight } from 'lucide-react';
import PageHeader from '@/components/PageHeader.jsx';
import { Gift } from 'lucide-react';
import Badge from '@/components/ui/Badge.jsx';
import Button from '@/components/ui/Button.jsx';
import GuardedButton, { DenyTip } from '@/components/ui/GuardedButton.jsx';
import { Card, CardContent } from '@/components/ui/Card.jsx';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog.jsx';
import Input from '@/components/ui/Input.jsx';
import NumberInput from '@/components/ui/NumberInput.jsx';
import Textarea from '@/components/ui/Textarea.jsx';
import Pager from '@/components/ui/Pager.jsx';
import CopyForProxyExtensionDialog from '@/components/CopyForProxyExtensionDialog.jsx';
import { PROVIDERS, loadCustomProviders, onProvidersChanged, useProvidersVersion } from '@/components/ProxyProviders.jsx';
import { softglazeApi } from '@/lib/softglazeApi.js';
import { usePermissions } from '@/lib/usePermissions.js';
import { blacklistOf, countBuckets, measuredMs, proxyHealthOf, residentialOf, sortByLatency, speedOf } from '@/lib/proxyBuckets.mjs';
import { formatDateTime } from '@/lib/utils.js';
import { providerTagLabel, pulledProviderNames } from '@/lib/providerTags.mjs';
import { PartnerDealsCard } from '@/components/FreePlan.jsx';
import { fmtDateTime } from '@/lib/intl.mjs';

const initialProxyForm = { id: null, name: '', type: 'HTTP', host: '', port: '', username: '', password: '' };

// The "auto group by provider" chips and filter name a tag as Proxy providers does (Decodo
// (Smartproxy), ARNPROXY, Node4, ...), with a shorter Apify and the manual "custom" tag. A tag no
// connector has any more (a removed provider) shows the vendor name its proxies were pulled with.
const PROVIDER_NAMES = { ...Object.fromEntries(PROVIDERS.map((p) => [p.key, p.name])), apify: 'Apify', custom: 'Custom' };
// Batch Add's optional Provider tag: ARNPROXY first (it has no connector, so a pasted list is how its
// proxies arrive), then every provider by name.
const BATCH_PROVIDERS = [...PROVIDERS].sort((a, b) => (a.key === 'arnproxy' ? -1 : b.key === 'arnproxy' ? 1 : a.name.localeCompare(b.name)));
// Custom providers load after this module does: the two tables above follow the catalog in place.
onProvidersChanged(() => {
  for (const k of Object.keys(PROVIDER_NAMES)) delete PROVIDER_NAMES[k];
  Object.assign(PROVIDER_NAMES, Object.fromEntries(PROVIDERS.map((p) => [p.key, p.name])), { apify: 'Apify', custom: 'Custom' });
  BATCH_PROVIDERS.splice(0, BATCH_PROVIDERS.length, ...[...PROVIDERS].sort((a, b) => (a.key === 'arnproxy' ? -1 : b.key === 'arnproxy' ? 1 : a.name.localeCompare(b.name))));
});
const GROUP_COLORS = ['#3b82f6', '#22c55e', '#ef4444', '#f59e0b', '#a855f7', '#ec4899', '#06b6d4', '#84cc16'];

// Relative time for the "Last check" card.
function timeAgo(ms, t) {
  if (!ms) return null;
  const diff = Date.now() - ms;
  if (!isFinite(diff) || diff < 0) return t('stats.justNow');
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return t('stats.justNow');
  if (mins < 60) return t('stats.minAgo', { n: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t('stats.hrAgo', { n: hrs });
  return t('stats.dayAgo', { n: Math.floor(hrs / 24) });
}

// Dependency-free SVG segmented bar; a muted track shows when there is no data.
function SegBar({ segments }) {
  const total = segments.reduce((a, s) => a + (s.value > 0 ? s.value : 0), 0);
  let x = 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: 'color-mix(in srgb, var(--muted-foreground) 16%, transparent)' }}>
      {total > 0 && (
        <svg viewBox="0 0 100 10" preserveAspectRatio="none" className="h-full w-full" aria-hidden="true">
          {segments.map((s, i) => {
            if (!(s.value > 0)) return null;
            const w = (s.value / total) * 100;
            const rect = <rect key={i} x={x} y="0" width={w} height="10" fill={s.color} />;
            x += w;
            return rect;
          })}
        </svg>
      )}
    </div>
  );
}

// Clickable cards render as a focusable <button> that sets the matching table filter.
// `accent` is an app token (var(--success), var(--chart-1), ...).
function MiniStat({ icon: Icon, label, value, sub, accent = 'var(--primary)', onClick, active, title }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={title}
      aria-pressed={onClick ? Boolean(active) : undefined}
      className={`w-full min-w-0 rounded-lg border bg-card p-3 text-start transition-colors ${onClick ? 'cursor-pointer hover:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-primary' : ''}`}
      style={{ borderColor: active ? accent : 'var(--border)' }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words text-[11px] font-medium leading-snug text-muted-foreground">{label}</p>
          <p className="mt-1 font-mono text-[22px] font-semibold leading-none tabular-nums text-foreground">{value}</p>
        </div>
        {/* Below sm the decorative icon gives its room to the label, which wraps whole words then. */}
        <span className="hidden sm:grid h-8 w-8 shrink-0 place-items-center rounded-md" style={{ color: accent, background: `color-mix(in srgb, ${accent} 14%, transparent)` }}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      {sub != null && <div className="mt-2 min-w-0 text-[11px] text-muted-foreground">{sub}</div>}
    </Tag>
  );
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="mb-2 block text-xs font-semibold uppercase tracking-wider text-muted">{label}</span>
      {children}
    </label>
  );
}

const CustomSelect = ({ value, onChange, className = '', children, disabled }) => (
  <div className={`relative flex items-center ${className}`}>
    <Select
      value={value}
      onChange={onChange}
      disabled={disabled}
      className="w-full appearance-none bg-background border border-border rounded ps-3 pe-9 py-2 text-foreground text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary transition disabled:opacity-50 text-ellipsis overflow-hidden whitespace-nowrap cursor-pointer hover:border-muted-dark"
    >
      {children}
    </Select>
  </div>
);

// SOCKS4 saves and works in Firefox profiles; Chromium profiles refuse it at launch (DNS leak).
function Socks4Note({ text }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

export default function ProxyPoolPage() {
  const { t } = useTranslation('proxies');
  // The custom providers' names and Batch Add entries: load them, and redraw when they change.
  useProvidersVersion();
  useEffect(() => { loadCustomProviders(); }, []);
  // Adding, editing, deleting, rotating and grouping proxies need proxies.manage (main). The workspace
  // rotation policy and the check schedule also need the Owner or an Admin; renaming or deleting a
  // proxy group needs one the member manages (group.canManage).
  const perm = usePermissions();
  const denyManage = perm.deny('proxies.manage');
  const denyPolicy = perm.denyWorkspaceProxy();
  // Deleting a proxy that profiles used: they keep "Profile proxy" with none and do not launch until
  // one is assigned (main), so say how many.
  const [poolNotice, setPoolNotice] = useState('');
  const [proxies, setProxies] = useState([]);
  const [search, setSearch] = useState('');
  const [proxyOpen, setProxyOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [proxyForm, setProxyForm] = useState(initialProxyForm);
  const [batchRaw, setBatchRaw] = useState('');
  const [batchType, setBatchType] = useState('HTTP');
  const [batchProvider, setBatchProvider] = useState('');
  const [batchResult, setBatchResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [checkResults, setCheckResults] = useState({});
  const [checkingId, setCheckingId] = useState(null);
  const [rotatingId, setRotatingId] = useState(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [copiedId, setCopiedId] = useState(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  // "Copy for SoftGlaze Proxy": the ids fixed when the dialog opened; null = closed.
  const [extensionCopyIds, setExtensionCopyIds] = useState(null);
  const [view, setView] = useState('custom'); // 'custom' | 'history' | 'groups'
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'verified' | 'failed' (driven by the stat cards)
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [testingAll, setTestingAll] = useState(false);
  const [testSummary, setTestSummary] = useState(null);
  // Live streamed checker: progress + counts + ETA + running log.
  const [checkRun, setCheckRun] = useState(null);
  const [showCheckLog, setShowCheckLog] = useState(true); // collapse the log to keep the table large
  const checkLogRef = useRef(null);
  const loadProxiesRef = useRef(null);
  const [blacklistFilter, setBlacklistFilter] = useState('all'); // 'all' | 'clean' | 'blacklisted'
  const [speedFilter, setSpeedFilter] = useState('all'); // 'all' | 'fast' | 'slow' (by measured latency)
  const [proxyPolicy, setProxyPolicy] = useState('each-launch');
  // Proxy categories/groups + the active filter ('all' | 'none' | <groupId> | 'provider:<key>').
  const [groups, setGroups] = useState([]);
  const [activeGroup, setActiveGroup] = useState('all');
  const [groupModal, setGroupModal] = useState(null); // { id?, name, color } when creating/editing
  const [assignOpen, setAssignOpen] = useState(false);
  // Auto-grouping by verified geo (Country / State / City).
  const [autoGroupLevel, setAutoGroupLevel] = useState('country');
  const [autoGrouping, setAutoGrouping] = useState(false);
  const [autoGroupMsg, setAutoGroupMsg] = useState('');
  const [sortBy, setSortBy] = useState('default'); // 'default' | 'fastest' | 'slowest'
  const [policyDetail, setPolicyDetail] = useState({ failoverMaxLatencyMs: 0, latencyTopN: 3 });
  const [scheduler, setScheduler] = useState({ enabled: false, minutes: 30 });
  const [historyProxy, setHistoryProxy] = useState(null);
  const [historyData, setHistoryData] = useState(null); // null = loading; [] = none
  // Recent results per proxy as pass/fail pips, so a proxy that later failed stands out.
  const [healthCards, setHealthCards] = useState([]);

  const loadHealthCards = useCallback(async () => {
    if (!softglazeApi.proxies.recentHealth) return;
    try {
      const rows = await softglazeApi.proxies.recentHealth({ perProxy: 10, maxProxies: 40 });
      setHealthCards(Array.isArray(rows) ? rows : []);
    } catch (e) { /* non-fatal - cards just stay as they were */ }
  }, []);

  useEffect(() => {
    softglazeApi.settings.getProxyPolicy()
      .then((p) => { if (p && p.default) { setProxyPolicy(p.default); setPolicyDetail({ failoverMaxLatencyMs: Number(p.failoverMaxLatencyMs) || 0, latencyTopN: Math.max(1, Number(p.latencyTopN) || 3) }); } })
      .catch(() => {});
    softglazeApi.settings.getProxyScheduler()
      .then((s) => { if (s) setScheduler({ enabled: Boolean(s.enabled), minutes: Number(s.minutes) || 30 }); })
      .catch(() => {});
  }, []);

  const isEditing = Boolean(proxyForm.id);

  // Distinct providers present in the pool (for the "auto group by provider" chips).
  const providerCounts = useMemo(() => {
    const m = {};
    for (const p of proxies) { if (p.provider) m[p.provider] = (m[p.provider] || 0) + 1; }
    return m;
  }, [proxies]);
  const pulledNames = useMemo(() => pulledProviderNames(proxies), [proxies]);
  const providerLabel = (key) => providerTagLabel(key, PROVIDER_NAMES, pulledNames);

  // Client-side filter: search, active category and the stat-card status filter.
  const filteredProxies = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proxies.filter((p) => {
      if (q) {
        const hay = `${p.name || ''} ${p.host || ''} ${p.username || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (statusFilter !== 'all' && proxyHealthOf(p, checkResults) !== statusFilter) return false;
      if (blacklistFilter !== 'all' && blacklistOf(p, checkResults) !== blacklistFilter) return false;
      if (speedFilter !== 'all' && speedOf(p, checkResults) !== speedFilter) return false;
      if (activeGroup === 'all') return true;
      if (activeGroup === 'none') return !p.proxyGroupId;
      if (typeof activeGroup === 'string' && activeGroup.startsWith('provider:')) return p.provider === activeGroup.slice(9);
      return String(p.proxyGroupId) === String(activeGroup);
    });
  }, [proxies, search, activeGroup, statusFilter, blacklistFilter, speedFilter, checkResults]);

  // Live ref to the filtered set so the selection-prune effect can read the current view
  // without depending on checkResults (which would clear the selection mid-health-check).
  const filteredIdsRef = useRef(null);
  filteredIdsRef.current = filteredProxies;

  // Latency sort (live check result wins over the stored snapshot; unknown sinks last).
  const sortedProxies = useMemo(() => {
    if (sortBy === 'default') return filteredProxies;
    return sortByLatency(filteredProxies, checkResults, sortBy === 'slowest');
  }, [filteredProxies, sortBy, checkResults]);

  // Geo breakdown of the whole pool by verified country (for the toggle-able panel).
  const geoBreakdown = useMemo(() => {
    const m = {};
    for (const p of proxies) { const c = p.lastCountry || t('geo.unknown'); m[c] = (m[c] || 0) + 1; }
    return Object.entries(m).map(([country, count]) => ({ country, count })).sort((a, b) => b.count - a.count);
  }, [proxies]);

  // Blocklist tallies for the filter chips (a fresh check wins over the stored value).
  const bucketCounts = useMemo(() => countBuckets(proxies, checkResults), [proxies, checkResults]);
  const blCounts = { clean: bucketCounts.clean, listed: bucketCounts.blacklisted };

  // Speed tallies for the Fast/Slow filter chips (fresh check wins over the snapshot).
  const spdCounts = { fast: bucketCounts.fast, slow: bucketCounts.slow };

  // Never-checked proxies (fresh imports). Health, speed and blacklist filters treat them as unknown
  // and hide them, so "Check new" checks exactly this set.
  const uncheckedIds = useMemo(
    () => proxies.filter((p) => !p.lastStatus && !checkResults[p.id]).map((p) => p.id),
    [proxies, checkResults]
  );

  const pageCount = pageSize === Infinity ? 1 : Math.max(1, Math.ceil(sortedProxies.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pagedProxies = pageSize === Infinity ? sortedProxies : sortedProxies.slice((safePage - 1) * pageSize, safePage * pageSize);
  // Reset to page 1 whenever the filter/sort set changes out from under us.
  useEffect(() => { setPage(1); }, [search, activeGroup, statusFilter, blacklistFilter, speedFilter, pageSize, sortBy]);

  // When the filter changes, drop selected ids that are no longer visible, so a delete never hits
  // hidden rows. Keyed on filter inputs, not checkResults, so a live check keeps the selection.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set((filteredIdsRef.current || []).map((p) => p.id));
      const next = new Set();
      prev.forEach((id) => { if (visible.has(id)) next.add(id); });
      return next.size === prev.size ? prev : next;
    });
  }, [search, activeGroup, statusFilter, blacklistFilter, speedFilter]);

  const toggleStatusFilter = (s) => setStatusFilter((cur) => (cur === s ? 'all' : s));

  // One label for both the "Delete all <scope>" button and its confirm, so they always agree.
  function deleteFilteredScopeLabel() {
    if (statusFilter !== 'all') return t(`deleteFiltered.scope.${statusFilter}`);
    if (blacklistFilter !== 'all') return t(`blacklistFilter.${blacklistFilter}`);
    if (speedFilter !== 'all') return t(`speedFilter.${speedFilter}`);
    if (activeGroup !== 'all') return t('deleteFiltered.scope.filtered');
    if (search.trim()) return t('deleteFiltered.scope.matching');
    return t('deleteFiltered.scope.all');
  }

  // Delete every proxy currently matched by the active filter/search.
  async function handleDeleteFiltered() {
    const ids = filteredProxies.map((p) => p.id);
    if (ids.length === 0) return;
    const scopeLabel = deleteFilteredScopeLabel();
    if (!window.confirm(t('deleteFiltered.confirm', { count: ids.length, scope: scopeLabel }))) return;
    setBulkDeleting(true);
    setError('');
    try {
      const res = await softglazeApi.proxies.bulkDelete(ids);
      clearSelection();
      // Group counts (sidebar chips) change with every delete, so refresh them too.
      await Promise.all([loadProxies(), loadGroups()]);
      noteProfilesNeedProxy(res);
    } catch (err) {
      setError(err.message || t('errors.deleteProxies'));
    } finally {
      setBulkDeleting(false);
    }
  }

  const allSelected = filteredProxies.length > 0 && filteredProxies.every((p) => selectedIds.has(p.id));
  const someSelected = selectedIds.size > 0 && !allSelected;

  const groupsLoadedRef = useRef(false);
  const loadGroups = useCallback(async () => {
    try { const g = await softglazeApi.proxyGroups.list(); groupsLoadedRef.current = true; setGroups(Array.isArray(g) ? g : []); }
    catch (e) { /* groups are optional UI sugar - never block the pool */ }
  }, []);

  const loadProxies = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      // Fetch the full pool once; search + category filtering happen client-side so
      // the sidebar counts stay accurate and switching categories never refetches.
      const list = await softglazeApi.proxies.list({ scope: 'paid' });
      setProxies(Array.isArray(list) ? list : []);
      // Drop any selected ids that no longer exist after a reload.
      setSelectedIds((prev) => {
        const live = new Set((Array.isArray(list) ? list : []).map((p) => p.id));
        const next = new Set();
        prev.forEach((id) => { if (live.has(id)) next.add(id); });
        return next;
      });
    } catch (err) {
      setError(err.message || t('errors.loadProxies'));
    } finally {
      setLoading(false);
    }
  }, []);

  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedIds(() => (allSelected ? new Set() : new Set(filteredProxies.map((p) => p.id))));
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  async function handleCopy(proxy) {
    const endpoint = `${proxy.host}:${proxy.port}`;
    try {
      await navigator.clipboard.writeText(endpoint);
      setCopiedId(proxy.id);
      setTimeout(() => setCopiedId((cur) => (cur === proxy.id ? null : cur)), 1200);
    } catch (err) {
      setError(t('errors.copyClipboard'));
    }
  }

  async function handleBulkDelete() {
    // Delete only selected proxies visible under the current filter, as a backstop to the prune effect.
    const visible = new Set(filteredProxies.map((p) => p.id));
    const ids = Array.from(selectedIds).filter((id) => visible.has(id));
    if (ids.length === 0) return;
    if (!window.confirm(t('bulkDelete.confirm', { count: ids.length }))) return;
    setBulkDeleting(true);
    setError('');
    try {
      const res = await softglazeApi.proxies.bulkDelete(ids);
      clearSelection();
      await Promise.all([loadProxies(), loadGroups()]);
      noteProfilesNeedProxy(res);
    } catch (err) {
      setError(err.message || t('errors.deleteSelected'));
    } finally {
      setBulkDeleting(false);
    }
  }

  // Copy the selected proxies that are visible under the current filter, like Delete selected.
  function openExtensionCopy() {
    const visible = new Set(filteredProxies.map((p) => p.id));
    const ids = Array.from(selectedIds).filter((id) => visible.has(id));
    if (ids.length) setExtensionCopyIds(ids);
  }

  // Deep-check the current selection (streamed, concurrent, with progress + log).
  async function handleBulkCheck() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    await startStreamCheck(ids);
  }

  // Kick off a streamed deep-check run. `ids` = a specific selection, or null/[] = all.
  async function startStreamCheck(ids) {
    setError('');
    setCheckingAll(true);
    setCheckRun({ running: true, runId: null, done: 0, total: (ids && ids.length) ? ids.length : proxies.length, percent: 0, ok: 0, fail: 0, etaMs: null, totalMs: null, logs: [] });
    try {
      const res = await softglazeApi.proxies.checkStream(ids && ids.length ? { ids } : {});
      setCheckRun((prev) => (prev ? { ...prev, runId: res && res.runId ? res.runId : null, total: res && typeof res.total === 'number' ? res.total : prev.total } : prev));
    } catch (err) {
      setError(err.message || t('errors.bulkTest'));
      setCheckingAll(false);
      setCheckRun((prev) => (prev ? { ...prev, running: false } : null));
    }
  }
  async function stopStreamCheck() {
    try { await softglazeApi.proxies.stopCheck(checkRun && checkRun.runId ? { runId: checkRun.runId } : {}); }
    catch (err) { /* the run ends on its own if the message is lost */ }
  }

  useEffect(() => { loadProxies(); loadGroups(); loadHealthCards(); }, [loadProxies, loadGroups, loadHealthCards]);
  // An auto group disappears with its last proxy. Don't stay on a filter for a group that is gone.
  useEffect(() => {
    if (activeGroup === 'all' || activeGroup === 'none' || String(activeGroup).startsWith('provider:')) return;
    if (groupsLoadedRef.current && !groups.some((g) => String(g.id) === String(activeGroup))) setActiveGroup('all');
  }, [groups, activeGroup]);
  useEffect(() => { loadProxiesRef.current = loadProxies; }, [loadProxies]);

  // Per-proxy 'result' events also update the row; on finish, reload to show persisted health and geo.
  useEffect(() => {
    if (!softglazeApi.proxies.onCheckProgress) return undefined;
    const off = softglazeApi.proxies.onCheckProgress((data) => {
      if (!data) return;
      setCheckRun((prev) => {
        const base = prev || { logs: [] };
        const logs = data.message ? [...base.logs.slice(-400), { level: data.level, message: data.message, ts: data.ts }] : base.logs;
        return {
          ...base,
          runId: data.runId ?? base.runId ?? null,
          running: !data.finished,
          done: data.done ?? base.done ?? 0,
          total: data.total ?? base.total ?? 0,
          percent: data.percent ?? base.percent ?? 0,
          ok: data.ok ?? base.ok ?? 0,
          fail: data.fail ?? base.fail ?? 0,
          etaMs: data.etaMs ?? (data.finished ? 0 : base.etaMs ?? null),
          totalMs: data.totalMs ?? base.totalMs ?? null,
          logs
        };
      });
      if (data.phase === 'result' && data.proxyId != null && data.result) {
        setCheckResults((prev) => ({ ...prev, [data.proxyId]: data.result }));
        applyGeoName(data.proxyId, data.result);
      }
      // A check run can auto-file proxies into geo groups, so refresh the group counts too.
      if (data.finished) { setCheckingAll(false); if (loadProxiesRef.current) loadProxiesRef.current(); loadGroups(); loadHealthCards(); }
    });
    return () => { try { off && off(); } catch (e) { /* ignore */ } };
  }, []);

  useEffect(() => { if (checkLogRef.current) checkLogRef.current.scrollTop = checkLogRef.current.scrollHeight; }, [checkRun && checkRun.logs && checkRun.logs.length]);

  // Auto-close the checker after the run ends (results persist to health history); a new run cancels it.
  useEffect(() => {
    if (!checkRun || checkRun.running) return undefined;
    const id = setTimeout(() => setCheckRun(null), 5000);
    return () => clearTimeout(id);
  }, [checkRun && checkRun.running, checkRun && checkRun.runId]);

  function updateProxyForm(key, value) {
    setProxyForm((current) => ({ ...current, [key]: value }));
  }

  // Pasting "host:port:user:pass" into Host fills every field, as on the Add Profile page.
  function handleProxyPaste(event) {
    const text = ((event.clipboardData && event.clipboardData.getData('text')) || '').trim();
    const parts = text.split(':');
    if (parts.length >= 2 && parts.length <= 4) {
      event.preventDefault();
      setProxyForm((current) => ({
        ...current,
        host: parts[0] || '',
        port: parts[1] || '',
        username: parts[2] || '',
        password: parts[3] || ''
      }));
    }
  }

  function openCreate() {
    setProxyForm(initialProxyForm);
    setProxyOpen(true);
  }

  function openEdit(proxy) {
    setProxyForm({ id: proxy.id, name: proxy.name || '', type: proxy.type || 'HTTP', host: proxy.host || '', port: String(proxy.port || ''), username: proxy.username || '', password: proxy.hasPassword ? '••••••••' : '' });
    setProxyOpen(true);
  }

  async function handleSaveProxy(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      // Never send the masked placeholder back: it would overwrite the stored password and break auth.
      const payload = { name: proxyForm.name, type: proxyForm.type, host: proxyForm.host, port: proxyForm.port, username: proxyForm.username, password: proxyForm.password === '••••••••' ? undefined : proxyForm.password };
      if (isEditing) await softglazeApi.proxies.update({ id: proxyForm.id, ...payload });
      else await softglazeApi.proxies.create(payload);
      setProxyForm(initialProxyForm);
      setProxyOpen(false);
      await loadProxies();
    } catch (err) {
      setError(err.message || t('errors.saveProxy'));
    } finally {
      setSaving(false);
    }
  }

  async function handleBatchAdd(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setBatchResult(null);
    try {
      // A chosen provider tags the rows (and names them "<Provider> • host:port"), so they group and
      // count under it like pulled ones.
      const tag = PROVIDERS.find((p) => p.key === batchProvider);
      const result = await softglazeApi.proxies.batchAdd({ raw: batchRaw, type: batchType, ...(tag ? { provider: tag.key, namePrefix: tag.name } : {}) });
      setBatchResult(result);
      await Promise.all([loadProxies(), loadGroups()]);
    } catch (err) {
      setError(err.message || t('errors.batchAdd'));
    } finally {
      setSaving(false);
    }
  }

  async function handleCheck(proxy) {
    setCheckingId(proxy.id);
    try {
      const result = await softglazeApi.proxies.check({ id: proxy.id });
      setCheckResults((prev) => ({ ...prev, [proxy.id]: result }));
      applyGeoName(proxy.id, result);
    } catch (err) {
      setCheckResults((prev) => ({ ...prev, [proxy.id]: { success: false, error: err.message } }));
    } finally {
      setCheckingId(null);
    }
  }

  // Ask the vendor for a fresh exit IP on this proxy (DataImpulse sticky sessions, or any
  // proxy with a rotation link), then re-check it so the new IP shows straight away.
  async function handleRotate(proxy) {
    setRotatingId(proxy.id);
    setError('');
    try {
      const r = await softglazeApi.proxies.rotateIp({ id: proxy.id });
      if (r && r.ok === false) throw new Error(t('errors.rotateStatus', { status: r.status, defaultValue: 'The rotation request returned HTTP {{status}}.' }));
      // Give the vendor a moment to hand the port a new session before checking it.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await handleCheck(proxy);
    } catch (err) {
      setError(err.message || t('errors.rotate', 'Could not rotate the IP.'));
    } finally {
      setRotatingId(null);
    }
  }

  async function handleCheckAll() {
    await startStreamCheck(null);
  }

  // Check only never-checked proxies, so fresh imports join the health and speed filters.
  async function handleCheckNew() {
    if (uncheckedIds.length === 0) return;
    await startStreamCheck(uncheckedIds);
  }

  // Concurrent bulk health test (worker-capped in main). Reflects the persisted
  // health back into the inline status after it finishes.
  async function handleTestAllFast() {
    setTestingAll(true);
    setError('');
    try {
      const summary = await softglazeApi.proxies.testAll();
      setTestSummary(summary);
      const list = await softglazeApi.proxies.list({ scope: 'paid' });
      const rows = Array.isArray(list) ? list : [];
      setProxies(rows);
      const next = {};
      for (const p of rows) {
        if (p.lastStatus) next[p.id] = { success: p.lastStatus === 'ok', country: p.lastCountry, latencyMs: p.lastLatencyMs, error: p.lastError || null };
      }
      setCheckResults(next);
    } catch (err) {
      setError(err.message || t('errors.bulkTest'));
    } finally {
      setTestingAll(false);
    }
  }

  async function applyProxyPolicy(mode) {
    setProxyPolicy(mode);
    try { await softglazeApi.settings.setProxyPolicy({ default: mode }); }
    catch (err) { setError(err.message || t('errors.savePolicy')); }
  }
  async function applyPolicyParam(patch) {
    setPolicyDetail((d) => ({ ...d, ...patch }));
    try { await softglazeApi.settings.setProxyPolicy(patch); }
    catch (err) { setError(err.message || t('errors.savePolicy')); }
  }
  async function applyScheduler(next) {
    setScheduler(next);
    try { await softglazeApi.settings.setProxyScheduler(next); }
    catch (err) { setError(err.message || t('errors.saveSchedule')); }
  }
  async function openHistory(proxy) {
    setHistoryProxy(proxy);
    setHistoryData(null);
    try { const ev = await softglazeApi.proxies.healthHistory(proxy.id); setHistoryData(Array.isArray(ev) ? ev : []); }
    catch (e) { setHistoryData([]); }
  }

  // ---- Proxy groups ----
  async function saveGroup() {
    const m = groupModal;
    if (!m) return;
    const name = (m.name || '').trim();
    if (!name) { setError(t('errors.enterGroupName')); return; }
    try {
      if (m.id) await softglazeApi.proxyGroups.update({ id: m.id, name, color: m.color });
      else await softglazeApi.proxyGroups.create({ name, color: m.color });
      setGroupModal(null);
      await loadGroups();
    } catch (err) { setError(err.message || t('errors.saveGroup')); }
  }

  async function removeGroup(g) {
    if (!window.confirm(t('groups.deleteConfirm', { name: g.name }))) return;
    try {
      await softglazeApi.proxyGroups.delete(g.id);
      if (String(activeGroup) === String(g.id)) setActiveGroup('all');
      await Promise.all([loadGroups(), loadProxies()]);
    } catch (err) { setError(err.message || t('errors.deleteGroup')); }
  }

  async function assignSelectedToGroup(groupId) {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    try {
      await softglazeApi.proxyGroups.assign(ids, groupId);
      setAssignOpen(false);
      clearSelection();
      await Promise.all([loadGroups(), loadProxies()]);
    } catch (err) { setError(err.message || t('errors.moveProxies')); }
  }

  // Group proxies by verified Country/State/City from the health check; run Test All first for geo.
  async function handleAutoGroup() {
    setAutoGrouping(true); setError(''); setAutoGroupMsg('');
    try {
      const r = await softglazeApi.proxies.autoGroup(autoGroupLevel);
      await Promise.all([loadGroups(), loadProxies()]);
      setAutoGroupMsg(t('autoGroup.result', { count: r?.createdGroups ?? 0, assigned: r?.assigned ?? 0 }));
    } catch (e) {
      setError(e.message || t('errors.autoGroup'));
    } finally {
      setAutoGrouping(false);
    }
  }

  function renderStatus(proxy) {
    const id = proxy.id;
    if (checkingId === id) return <span className="text-xs text-muted">{t('status.checking')}</span>;
    const r = checkResults[id];
    if (r) {
      if (r.success) {
        const ms = r.latencyMs;
        const grade = r.health && r.health.grade;
        return (
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium">
            <span className="text-emerald-400">{r.ip || '?'}{r.country ? ` · ${r.country}` : ''}{typeof ms === 'number' ? ` · ${ms}ms` : ''}</span>
            {grade && <span className={`font-bold ${GRADE_COLOR[grade] || 'text-foreground'}`} title={r.health.label ? `${t('checker.health')}: ${r.health.label} (${r.health.score})` : undefined}>{grade}</span>}
          </span>
        );
      }
      return <span className="text-xs font-medium text-red-400" title={r.error || t('status.failed')}>{t('status.failed')}{r.error ? `: ${String(r.error).slice(0, 40)}` : ''}</span>;
    }
    // No fresh check this session - fall back to the persisted snapshot so a
    // previously-checked proxy still shows its last known result instead of "-".
    if (proxy.lastStatus === 'ok') {
      const ms = typeof proxy.lastLatencyMs === 'number' ? proxy.lastLatencyMs : null;
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
          <span className="text-emerald-400/90">{proxy.lastCountry || t('status.ok')}{ms != null ? ` · ${ms}ms` : ''}</span>
        </span>
      );
    }
    if (proxy.lastStatus === 'fail') return <span className="text-xs font-medium text-red-400/90" title={proxy.lastError || t('status.failed')}>{t('status.failed')}{proxy.lastError ? `: ${String(proxy.lastError).slice(0, 40)}` : ''}</span>;
    return <span className="text-xs text-muted-dark">-</span>;
  }

  // Speed and blocklist badges; a fresh check wins over the stored snapshot.
  function renderSpeedCell(proxy) {
    const s = speedOf(proxy, checkResults);
    if (s === 'unknown') return <span className="text-muted-dark text-xs">-</span>;
    const ms = measuredMs(proxy, checkResults);
    const fast = s === 'fast';
    return (
      <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${fast ? 'bg-sky-500/12 text-sky-400' : 'bg-orange-500/12 text-orange-400'}`} title={ms != null ? `${ms}ms` : undefined}>
        {fast ? <Zap className="h-3 w-3" /> : <Turtle className="h-3 w-3" />}
        {fast ? t('speedFilter.fast') : t('speedFilter.slow')}
        {ms != null && <span className="opacity-70 font-normal">{ms}ms</span>}
      </span>
    );
  }
  function renderBlacklistCell(proxy) {
    const b = blacklistOf(proxy, checkResults);
    if (b === 'unknown') return <span className="text-muted-dark text-xs">-</span>;
    const listed = b === 'blacklisted';
    // Spamhaus PBL only: a residential range, not a listing. Still clean; the badge says why.
    const residential = !listed && residentialOf(proxy, checkResults);
    return (
      <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${listed ? 'bg-amber-500/12 text-amber-400' : 'bg-emerald-500/12 text-emerald-400'}`} title={residential ? t('checker.residentialTip') : undefined}>
        {listed ? <AlertTriangle className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
        {listed ? t('blacklistFilter.blacklisted') : (residential ? t('checker.residential') : t('blacklistFilter.clean'))}
        {residential && <span className="sr-only">{`: ${t('checker.residentialTip')}`}</span>}
      </span>
    );
  }

  const chipCls = (key) => `inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium border transition-colors cursor-pointer ${String(activeGroup) === String(key) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-dark'}`;

  // Mirror the backend's name enrichment so a checked proxy shows its geo immediately
  // (e.g. "NOVADA • US Kirkland, Washington 98033") without a full reload.
  function applyGeoName(id, result) {
    if (!result || !result.success) return;
    const cc = String(result.country || '').toUpperCase();
    const place = [result.city, result.region].filter(Boolean).join(', ');
    const head = [cc, place].filter(Boolean).join(' ');
    const geo = `${head}${result.zip ? ` ${result.zip}` : ''}`.trim();
    if (!geo) return;
    setProxies((prev) => prev.map((p) => (p.id === id
      ? { ...p, name: `${String(p.name || '').split(' • ')[0].trim() || t('table.defaultProxyName')} • ${geo}` }
      : p)));
  }

  async function handleDelete(proxy) {
    if (!window.confirm(t('delete.confirm', { name: proxy.name }))) return;
    setError('');
    try {
      const res = await softglazeApi.proxies.delete(proxy.id);
      await Promise.all([loadProxies(), loadGroups()]);
      noteProfilesNeedProxy(res);
    } catch (err) {
      setError(err.message || t('errors.deleteProxy'));
    }
  }

  function noteProfilesNeedProxy(res) {
    const n = Number(res && res.profilesNeedProxy) || 0;
    setPoolNotice(n > 0 ? t('delete.profilesNeedProxy', { count: n }) : '');
  }

  // Verified/failed use the filter's health resolution so card counts match the rows;
  // the rest is the never-checked bucket, so all three sum to the total.
  const verifiedCount = bucketCounts.verified;
  const failedCount = bucketCounts.failed;
  const uncheckedCount = Math.max(0, proxies.length - verifiedCount - failedCount);
  const verifiedPct = proxies.length ? Math.round((verifiedCount / proxies.length) * 100) : 0;
  // Protocol mix: HTTP vs SOCKS (any SOCKS4/5), everything else counted as "other".
  const httpCount = proxies.filter((p) => String(p.type || '').toUpperCase().startsWith('HTTP')).length;
  const socksCount = proxies.filter((p) => String(p.type || '').toUpperCase().startsWith('SOCKS')).length;
  const otherTypeCount = Math.max(0, proxies.length - httpCount - socksCount);
  // Distinct verified countries (geoBreakdown keys 'Unknown' for un-located proxies) + the leader.
  const unknownGeo = t('geo.unknown');
  const locatedCountries = geoBreakdown.filter((g) => g.country && g.country !== unknownGeo);
  const countriesCovered = locatedCountries.length;
  const topCountry = locatedCountries[0] || null;
  // Freshest check across the whole pool (persisted lastCheckedAt), for the "Last check" card.
  const lastCheckedMs = proxies.reduce((max, p) => {
    const ts = p.lastCheckedAt ? new Date(p.lastCheckedAt).getTime() : 0;
    return ts > max ? ts : max;
  }, 0);
  const lastCheckedLabel = lastCheckedMs ? timeAgo(lastCheckedMs, t) : null;
  const filtersActive = view === 'custom' && statusFilter === 'all' && blacklistFilter === 'all' && speedFilter === 'all' && !search.trim();
  const mutedTrack = 'color-mix(in srgb, var(--muted-foreground) 32%, transparent)';

  return (
    <div className="flex flex-col h-full space-y-4 pb-1">
      <PageHeader
        eyebrow={t('header.eyebrow')}
        title={t('header.title')}
        description={t('header.description')}
        actions={
          view === 'custom' ? (
            <>
              <div className="flex items-center gap-2 me-1">
                <span className="text-[11px] font-medium text-muted-foreground">{t('rotation.label')}</span>
                <DenyTip deny={denyPolicy}>
                <Select
                  value={proxyPolicy}
                  onChange={(e) => applyProxyPolicy(e.target.value)}
                  disabled={Boolean(denyPolicy)}
                  className="h-9 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground disabled:opacity-60"
                  title={denyPolicy ? undefined : t('rotation.tooltip')}
                >
                  <option value="each-launch">{t('rotation.eachLaunch')}</option>
                  <option value="sticky">{t('rotation.sticky')}</option>
                  <option value="failover">{t('rotation.failover')}</option>
                  <option value="latency-optimized">{t('rotation.latencyOptimized')}</option>
                </Select>
                </DenyTip>
                {proxyPolicy === 'failover' && (
                  <DenyTip deny={denyPolicy}>
                    <NumberInput min={0} fallback={0} value={policyDetail.failoverMaxLatencyMs} disabled={Boolean(denyPolicy)} onCommit={(n) => applyPolicyParam({ failoverMaxLatencyMs: n })} title={denyPolicy ? undefined : t('rotation.failoverMaxTooltip')} placeholder={t('rotation.maxMsPlaceholder')} className="h-9 w-24 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground disabled:opacity-60" />
                  </DenyTip>
                )}
                {proxyPolicy === 'latency-optimized' && (
                  <DenyTip deny={denyPolicy}>
                    <NumberInput min={1} fallback={1} value={policyDetail.latencyTopN} disabled={Boolean(denyPolicy)} onCommit={(n) => applyPolicyParam({ latencyTopN: n })} title={denyPolicy ? undefined : t('rotation.topNTooltip')} placeholder={t('rotation.topNPlaceholder')} className="h-9 w-20 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground disabled:opacity-60" />
                  </DenyTip>
                )}
              </div>
              <Button variant="secondary" onClick={handleTestAllFast} disabled={testingAll || proxies.length === 0} title={t('actions.testAllTooltip')}>
                {testingAll ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                {t('actions.testAll')}{testSummary ? ` · ${t('actions.testAllSummary', { ok: testSummary.ok, total: testSummary.total })}` : ''}
              </Button>
              <Button variant="secondary" onClick={handleCheckAll} disabled={checkingAll || proxies.length === 0}>
                {checkingAll ? <Loader2 className="h-4 w-4 animate-spin" /> : <Activity className="h-4 w-4" />}
                {t('actions.checkAll')}
              </Button>
              <Button variant="secondary" onClick={handleCheckNew} disabled={checkingAll || uncheckedIds.length === 0} title={t('actions.checkNewTooltip', 'Check only the newly added, never-checked proxies.')}>
                {checkingAll ? <Loader2 className="h-4 w-4 animate-spin" /> : <Activity className="h-4 w-4" />}
                {t('actions.checkNew', 'Check new')}{uncheckedIds.length ? ` · ${uncheckedIds.length}` : ''}
              </Button>
              <Button variant="secondary" onClick={loadProxies}>
                <RefreshCcw className="h-4 w-4" />
                {t('actions.refresh')}
              </Button>
              <GuardedButton deny={denyManage} variant="secondary" onClick={() => setBatchOpen(true)}>
                <Upload className="h-4 w-4" />
                {t('actions.batchAdd')}
              </GuardedButton>
              <GuardedButton deny={denyManage} variant="primary" onClick={openCreate}>
                <Plus className="h-4 w-4" />
                {t('actions.newProxy')}
              </GuardedButton>
            </>
          ) : null
        }
      />
      {/* Free plan only: offers from our own server, opened in the system browser (PartnerDealsCard hides itself otherwise). */}
      <PartnerDealsCard className="mb-6 max-w-3xl" />

      {/* Auto-closes ~5 s after the run; per-proxy results persist to health history */}
      {checkRun && (
        <div className="mb-4 rounded-2xl border border-border-strong bg-card p-4 space-y-3 animate-scale-in">
          <div className="flex items-center gap-3 flex-wrap">
            {checkRun.running
              ? <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              : <ShieldCheck className="h-4 w-4 text-emerald-400" />}
            <span className="text-sm font-semibold text-foreground">{checkRun.running ? t('checker.running') : t('checker.done')}</span>
            <span className="text-[12px] text-muted-foreground">{checkRun.done}/{checkRun.total} · {checkRun.percent}%</span>
            <span className="text-[12px] text-emerald-400">{t('checker.healthy', { n: checkRun.ok })}</span>
            <span className="text-[12px] text-red-400">{t('checker.failed', { n: checkRun.fail })}</span>
            {checkRun.running && checkRun.etaMs != null && <span className="text-[12px] text-muted-foreground">{t('checker.eta')} {fmtDuration(checkRun.etaMs)}</span>}
            {!checkRun.running && checkRun.totalMs != null && <span className="text-[12px] text-muted-foreground">{fmtDuration(checkRun.totalMs)}</span>}
            <div className="ms-auto flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowCheckLog((v) => !v)} title={showCheckLog ? t('checker.hideLog') : t('checker.showLog')}>
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showCheckLog ? '' : '-rotate-90'}`} /> {showCheckLog ? t('checker.hideLog') : t('checker.showLog')}
              </Button>
              {checkRun.running
                ? <Button size="sm" variant="secondary" onClick={stopStreamCheck}><X className="h-3.5 w-3.5" /> {t('checker.stop')}</Button>
                : <Button size="sm" variant="ghost" onClick={() => setCheckRun(null)}><X className="h-3.5 w-3.5" /> {t('checker.dismiss')}</Button>}
            </div>
          </div>
          <div className="h-2.5 w-full rounded-full bg-elevated overflow-hidden">
            <div className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-[width] duration-300" style={{ width: `${Math.max(2, checkRun.percent)}%` }} />
          </div>
          {showCheckLog && (
            <div ref={checkLogRef} className="max-h-52 overflow-y-auto rounded-lg bg-[#0b0f17] border border-border/60 p-2.5 font-mono text-[11px] leading-relaxed">
              {(!checkRun.logs || checkRun.logs.length === 0)
                ? <p className="text-muted-foreground/60">{t('checker.idle')}</p>
                : checkRun.logs.map((l, i) => (
                  <div key={i} className="whitespace-pre-wrap break-words">
                    <span className={CHECK_LEVEL_COLOR[l.level] || 'text-foreground'}>[{l.level || 'INFO'}]</span>{' '}
                    <span className="text-foreground/90">{l.message}</span>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
      {/* The tabs wrap inside the bar in a narrow window (375 px), so the page never scrolls sideways. */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-elevated/60 border border-border w-fit max-w-full">
        {[
          { key: 'custom', label: t('tabs.custom'), icon: Server },
          { key: 'history', label: t('tabs.history', 'Check history'), icon: History },
          { key: 'groups', label: t('tabs.groups', 'Groups & countries'), icon: Folder }
        ].map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-[13px] font-semibold transition-colors ${view === key ? 'bg-card text-foreground shadow-sm border border-border' : 'text-muted-foreground hover:text-foreground'}`}
          >
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>
      <Link to="/proxy-providers" className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-[13px] font-semibold border border-border bg-card text-muted-foreground hover:text-foreground hover:border-border-strong transition-colors">
        <Boxes className="w-4 h-4" /> {t('tabs.providers')} <ArrowUpRight className="w-3.5 h-3.5" />
      </Link>
      {/* Free public proxies have their own page and never show in this pool */}
      <Link to="/free-proxies" title={t('free.buttonTooltip')} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-[13px] font-semibold border border-border bg-card text-muted-foreground hover:text-foreground hover:border-border-strong transition-colors">
        <Gift className="w-4 h-4" /> {t('free.button')} <ArrowUpRight className="w-3.5 h-3.5" />
      </Link>
      </div>

      {/* Clickable cards set the table filter; Countries and Last check open the Groups view */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
        <MiniStat
          icon={Boxes}
          label={t('stats.totalProxies')}
          value={proxies.length}
          accent="var(--chart-1)"
          active={filtersActive}
          title={t('stats.totalTip')}
          onClick={() => { setStatusFilter('all'); setBlacklistFilter('all'); setSpeedFilter('all'); setSearch(''); setView('custom'); }}
          sub={(
            <div className="space-y-1.5">
              <SegBar segments={[
                { value: verifiedCount, color: 'var(--success)' },
                { value: failedCount, color: 'var(--destructive)' },
                { value: uncheckedCount, color: mutedTrack }
              ]} />
              <span className="block break-words">{t('stats.splitSub', { verified: verifiedCount, unchecked: uncheckedCount })}</span>
            </div>
          )}
        />
        <MiniStat
          icon={ShieldCheck}
          label={t('stats.verified')}
          value={verifiedCount}
          accent="var(--success)"
          active={view === 'custom' && statusFilter === 'verified'}
          title={t('stats.verifiedTip')}
          onClick={() => { toggleStatusFilter('verified'); setView('custom'); }}
          sub={(
            <div className="space-y-1.5">
              <SegBar segments={[
                { value: verifiedCount, color: 'var(--success)' },
                { value: Math.max(0, proxies.length - verifiedCount), color: mutedTrack }
              ]} />
              <span className="block break-words">{view === 'custom' && statusFilter === 'verified' ? t('stats.filtering') : t('stats.pctOfPool', { pct: verifiedPct })}</span>
            </div>
          )}
        />
        <MiniStat
          icon={ShieldOff}
          label={t('stats.failed')}
          value={failedCount}
          accent="var(--destructive)"
          active={view === 'custom' && statusFilter === 'failed'}
          title={t('stats.failedTip')}
          onClick={() => { toggleStatusFilter('failed'); setView('custom'); }}
          sub={<span className="block break-words">{view === 'custom' && statusFilter === 'failed' ? t('stats.filtering') : t('stats.uncheckedSub', { count: uncheckedCount })}</span>}
        />
        {/* Protocol mix is informational; there is no type filter */}
        <MiniStat
          icon={Wifi}
          label={t('stats.protocols')}
          value={<span>{httpCount}<span className="text-muted-foreground"> / {socksCount}</span></span>}
          accent="var(--chart-4)"
          title={t('stats.protocolsTip')}
          sub={(
            <div className="space-y-1.5">
              <SegBar segments={[
                { value: httpCount, color: 'var(--chart-1)' },
                { value: socksCount, color: 'var(--chart-4)' },
                { value: otherTypeCount, color: mutedTrack }
              ]} />
              <span className="block break-words">{t('stats.protocolsSub', { http: httpCount, socks: socksCount })}</span>
            </div>
          )}
        />
        <MiniStat
          icon={Globe}
          label={t('stats.countries')}
          value={countriesCovered}
          accent="var(--chart-2)"
          title={t('stats.countriesTip')}
          onClick={() => setView('groups')}
          sub={<span className="block break-words">{topCountry ? t('stats.topCountry', { country: topCountry.country, count: topCountry.count }) : t('stats.countriesEmpty')}</span>}
        />
        <MiniStat
          icon={Clock}
          label={t('stats.lastCheck')}
          value={lastCheckedLabel || '-'}
          accent="var(--chart-3)"
          title={t('stats.lastCheckTip')}
          onClick={() => setView('groups')}
          sub={<span className="block break-words">{scheduler.enabled ? t('stats.autoEvery', { n: scheduler.minutes }) : t('stats.autoOff')}</span>}
        />
      </div>

      {error && <div className="mb-4 rounded border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">{error}</div>}
      {poolNotice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-400">
          <span className="flex-1">{poolNotice}</span>
          <button type="button" onClick={() => setPoolNotice('')} className="shrink-0 text-amber-400/80 hover:text-amber-300" aria-label={t('delete.dismissNotice')}><X className="h-4 w-4" /></button>
        </div>
      )}



      {/* An amber card means verified before, failed on a later check */}
      {view === 'history' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
              <History className="w-4 h-4" /> {t('historyCards.title', 'Recent check history')}
              <span className="text-[11px] font-normal text-muted-foreground">({healthCards.length})</span>
            </div>
            {healthCards.some((c) => c.regressed) && (
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-400">
                <AlertTriangle className="w-3 h-3" />
                {t('historyCards.regressedCount', { count: healthCards.filter((c) => c.regressed).length, defaultValue: '{{count}} verified then failed' })}
              </span>
            )}
          </div>
          {healthCards.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">{t('historyCards.empty', 'No checks yet. Run Check All or Test All on the Proxies page and the results show up here.')}</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
              {healthCards.map((c) => (
                <button
                  key={c.proxyId}
                  onClick={() => openHistory({ id: c.proxyId, name: c.name, host: c.host, port: c.port })}
                  title={t('historyCards.openDetail', 'Open full history')}
                  className={`text-start rounded-xl border p-3 bg-card hover:border-primary/60 transition-colors ${c.regressed ? 'border-amber-500/45' : 'border-border'}`}
                >
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${c.lastStatus === 'ok' ? 'bg-emerald-400' : 'bg-red-400'}`} />
                    <span className="text-[12px] font-semibold text-foreground truncate">{c.name || `${c.host}:${c.port}`}</span>
                  </div>
                  <div className="text-[10px] text-muted-foreground truncate mb-2">{c.host}:{c.port}</div>
                  <div className="flex items-center gap-1 mb-2">
                    {c.checks.map((ck, i) => (
                      <span
                        key={i}
                        title={`${ck.status === 'ok' ? 'OK' : 'FAIL'}${ck.latencyMs != null ? ` · ${ck.latencyMs}ms` : ''}`}
                        className={`h-3.5 w-2 rounded-sm ${ck.status === 'ok' ? 'bg-emerald-500/80' : 'bg-red-500/80'}`}
                      />
                    ))}
                  </div>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="text-emerald-400">{c.okCount}✓</span>
                    <span className="text-red-400">{c.failCount}✕</span>
                    <span className="text-muted-foreground">{c.lastLatencyMs != null ? `${c.lastLatencyMs}ms` : '-'}</span>
                  </div>
                  {c.regressed && (
                    <div className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-amber-400">
                      <AlertTriangle className="w-2.5 h-2.5 shrink-0" /> {t('historyCards.regressed', 'Verified before, failed later')}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Clicking a group or provider opens the proxy list filtered to it */}
      {view === 'groups' && (
        <div className="flex flex-col gap-4">
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
              <span className="text-sm font-semibold text-foreground">{t('groupsPage.groupsTitle', 'Groups and countries')}</span>
              <div className="flex items-center gap-2 flex-wrap">
                <Select value={autoGroupLevel} onChange={(e) => setAutoGroupLevel(e.target.value)} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground" title={t('autoGroup.granularityTooltip')}>
                  <option value="country">{t('autoGroup.country')}</option>
                  <option value="state">{t('autoGroup.state')}</option>
                  <option value="city">{t('autoGroup.city')}</option>
                </Select>
                <DenyTip deny={denyManage}>
                  <button onClick={handleAutoGroup} disabled={autoGrouping || proxies.length === 0 || Boolean(denyManage)} title={denyManage ? undefined : t('autoGroup.buttonTooltip')} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium border border-dashed border-border text-muted-foreground hover:text-foreground hover:border-primary transition-colors disabled:opacity-50">
                    {autoGrouping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Boxes className="w-3.5 h-3.5" />} {t('autoGroup.button')}
                  </button>
                </DenyTip>
                <DenyTip deny={denyManage}>
                  <button disabled={Boolean(denyManage)} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium border border-dashed border-border text-muted-foreground hover:text-foreground hover:border-primary transition-colors disabled:opacity-50" onClick={() => setGroupModal({ name: '', color: GROUP_COLORS[groups.length % GROUP_COLORS.length] })}>
                    <FolderPlus className="w-3.5 h-3.5" /> {t('groups.newGroup')}
                  </button>
                </DenyTip>
              </div>
            </div>
            {autoGroupMsg && <div className="mb-2 text-[11px] text-emerald-400">{autoGroupMsg}</div>}
            <div className="flex flex-wrap items-center gap-2">
              <button className={chipCls('all')} onClick={() => { setActiveGroup('all'); setView('custom'); }}>
                <Boxes className="w-3.5 h-3.5" /> {t('filters.all')} <span className="opacity-60">{proxies.length}</span>
              </button>
              <button className={chipCls('none')} onClick={() => { setActiveGroup('none'); setView('custom'); }}>
                <Folder className="w-3.5 h-3.5" /> {t('filters.ungrouped')} <span className="opacity-60">{proxies.filter((p) => !p.proxyGroupId).length}</span>
              </button>
              {groups.map((g) => (
                <div
                  key={g.id}
                  onClick={() => { setActiveGroup(g.id); setView('custom'); }}
                  title={t('groupsPage.openGroup', 'Show these proxies')}
                  className={`group/chip inline-flex items-center gap-1.5 h-8 ps-2.5 pe-2 rounded-lg text-[12px] font-medium border transition-colors cursor-pointer ${String(activeGroup) === String(g.id) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-dark'}`}
                >
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: g.color || '#3b82f6' }} />
                  {g.name} <span className="opacity-60">{g.proxyCount ?? 0}</span>
                  {/* Rename and delete only on a group the member manages (main refuses the others). */}
                  {!perm.denyGroup('proxies.manage', g) && <>
                    <button onClick={(e) => { e.stopPropagation(); setGroupModal({ id: g.id, name: g.name, color: g.color || '#3b82f6' }); }} className="opacity-0 group-hover/chip:opacity-100 ms-1 p-0.5 rounded hover:bg-card text-muted hover:text-foreground" title={t('groups.renameRecolor')} aria-label={t('groups.renameRecolor')}><Edit className="w-3 h-3" /></button>
                    <button onClick={(e) => { e.stopPropagation(); removeGroup(g); }} className="opacity-0 group-hover/chip:opacity-100 p-0.5 rounded hover:bg-red-500/10 text-muted hover:text-red-400" title={t('groups.deleteGroup')} aria-label={t('groups.deleteGroup')}><X className="w-3 h-3" /></button>
                  </>}
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between mb-3">
                <span className="text-sm font-semibold text-foreground">{t('geo.byCountry')}</span>
                <span className="text-[11px] text-muted-foreground">{t('geo.summary', { countries: geoBreakdown.length, proxies: proxies.length })}</span>
              </div>
              {geoBreakdown.length === 0 ? (
                <div className="text-[12px] text-muted-foreground">{t('groupsPage.noGeo', 'Run Check All on the Proxies page to detect each proxy\'s country.')}</div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {geoBreakdown.slice(0, 15).map((g) => (
                    <div key={g.country} className="flex items-center gap-2">
                      <span className="w-28 shrink-0 text-[12px] text-muted-foreground truncate" title={g.country}>{g.country}</span>
                      <div className="flex-1 h-2 rounded-full bg-secondary overflow-hidden">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${proxies.length ? Math.round((g.count / proxies.length) * 100) : 0}%` }} />
                      </div>
                      <span className="w-10 text-end text-[12px] text-foreground tabular-nums">{g.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-card p-4 flex flex-col gap-4">
              <div>
                <div className="text-sm font-semibold text-foreground mb-3">{t('filters.byProvider')}</div>
                {Object.keys(providerCounts).length === 0 ? (
                  <div className="text-[12px] text-muted-foreground">{t('groupsPage.noProviders', 'No provider proxies yet. Pull some from Proxy Providers.')}</div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(providerCounts).map(([prov, cnt]) => (
                      <button key={prov} className={chipCls(`provider:${prov}`)} onClick={() => { setActiveGroup(`provider:${prov}`); setView('custom'); }}>
                        <Tag className="w-3 h-3" /> {providerLabel(prov)} <span className="opacity-60">{cnt}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="pt-3 border-t border-border">
                <div className="text-sm font-semibold text-foreground mb-2">{t('groupsPage.scheduleTitle', 'Automatic health checks')}</div>
                <label className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground" title={denyPolicy || t('scheduler.tooltip')}>
                  <input type="checkbox" checked={scheduler.enabled} disabled={Boolean(denyPolicy)} onChange={(e) => applyScheduler({ ...scheduler, enabled: e.target.checked })} className="accent-primary" />
                  <Clock className="w-3.5 h-3.5" /> {t('scheduler.autoCheckEvery')}
                  <NumberInput min={1} fallback={30} value={scheduler.minutes} disabled={Boolean(denyPolicy)} onCommit={(n) => applyScheduler({ ...scheduler, minutes: n })} className=
"h-7 w-14 rounded border border-border bg-card px-1.5 text-[12px] text-foreground" /> {t('scheduler.min')}
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {view === 'custom' && (<>
      {/* Filters chosen on the Groups, History or country sub-pages land here */}
      <div className="mb-3 flex items-center gap-2 flex-wrap">
        <div className="relative max-w-sm flex-1 min-w-[220px]">
          <Input icon={Search} value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('search.placeholder')} />
        </div>
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground" title={t('filterBar.statusTip', 'Check status')}>
          <option value="all">{t('filterBar.statusAll', 'Any status')}</option>
          <option value="verified">{t('stats.verified')} ({verifiedCount})</option>
          <option value="failed">{t('stats.nonVerified')} ({failedCount})</option>
        </Select>
        <Select value={blacklistFilter} onChange={(e) => setBlacklistFilter(e.target.value)} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground" title={t('blacklistFilter.cleanTip')}>
          <option value="all">{t('filterBar.blocklistAll', 'Any blocklist')}</option>
          <option value="clean">{t('blacklistFilter.clean')} ({blCounts.clean})</option>
          <option value="blacklisted">{t('blacklistFilter.blacklisted')} ({blCounts.listed})</option>
        </Select>
        <Select value={speedFilter} onChange={(e) => setSpeedFilter(e.target.value)} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground" title={t('speedFilter.fastTip')}>
          <option value="all">{t('filterBar.speedAll', 'Any speed')}</option>
          <option value="fast">{t('speedFilter.fast')} ({spdCounts.fast})</option>
          <option value="slow">{t('speedFilter.slow')} ({spdCounts.slow})</option>
        </Select>
        <Select value={String(activeGroup).startsWith('provider:') ? 'all' : String(activeGroup)} onChange={(e) => setActiveGroup(e.target.value)} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground max-w-[220px]" title={t('filterBar.groupTip', 'Group or country')}>
          <option value="all">{t('filterBar.groupAll', 'All groups')} ({proxies.length})</option>
          <option value="none">{t('filters.ungrouped')} ({proxies.filter((p) => !p.proxyGroupId).length})</option>
          {groups.map((g) => <option key={g.id} value={String(g.id)}>{g.name} ({g.proxyCount ?? 0})</option>)}
        </Select>
        {Object.keys(providerCounts).length > 0 && (
          <Select value={String(activeGroup).startsWith('provider:') ? String(activeGroup) : ''} onChange={(e) => setActiveGroup(e.target.value || 'all')} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground max-w-[200px]" title={t('filters.byProvider')}>
            <option value="">{t('filterBar.providerAll', 'All providers')}</option>
            {Object.entries(providerCounts).map(([prov, cnt]) => <option key={prov} value={`provider:${prov}`}>{providerLabel(prov)} ({cnt})</option>)}
          </Select>
        )}
        <Select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="h-8 rounded-lg border border-border bg-card px-2 text-[12px] text-foreground" title={t('sort.tooltip')}>
          <option value="default">{t('sort.default')}</option>
          <option value="fastest">{t('sort.fastest')}</option>
          <option value="slowest">{t('sort.slowest')}</option>
        </Select>
        {(statusFilter !== 'all' || activeGroup !== 'all' || blacklistFilter !== 'all' || speedFilter !== 'all' || search.trim()) && (
          <button type="button" onClick={() => { setStatusFilter('all'); setActiveGroup('all'); setBlacklistFilter('all'); setSpeedFilter('all'); setSearch(''); }} className="h-8 px-2.5 rounded-lg text-[12px] text-muted-foreground hover:text-foreground border border-transparent hover:border-border">
            {t('filterBar.reset', 'Reset filters')}
          </button>
        )}
        {(statusFilter !== 'all' || activeGroup !== 'all' || blacklistFilter !== 'all' || speedFilter !== 'all' || search.trim()) && filteredProxies.length > 0 && (
          <GuardedButton deny={denyManage} size="sm" variant="danger" onClick={handleDeleteFiltered} disabled={bulkDeleting} title={t('deleteFiltered.tooltip')}>
            {bulkDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            {t('deleteFiltered.button', { scope: deleteFilteredScopeLabel(), count: filteredProxies.length })}
          </GuardedButton>
        )}
      </div>

      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded border border-primary/40 bg-primary/10 px-4 py-2.5 text-sm">
          <span className="font-medium text-foreground">{t('selection.count', { count: selectedIds.size })}</span>
          <div className="w-px h-5 bg-border" />
          <Button size="sm" variant="secondary" onClick={handleBulkCheck} disabled={checkingAll || bulkDeleting}>
            {checkingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />} {t('selection.checkSelected')}
          </Button>
          <div className="relative">
            <GuardedButton deny={denyManage} size="sm" variant="secondary" onClick={() => setAssignOpen((v) => !v)} disabled={bulkDeleting}>
              <FolderInput className="h-3.5 w-3.5" /> {t('selection.moveToGroup')} <ChevronDown className="h-3.5 w-3.5" />
            </GuardedButton>
            {assignOpen && (
              <div className="absolute z-20 mt-1 w-56 max-h-64 overflow-y-auto rounded-lg border border-border bg-card shadow-xl py-1">
                {groups.length === 0 && <div className="px-3 py-2 text-[12px] text-muted">{t('selection.noGroupsYet')}</div>}
                {groups.map((g) => (
                  <button key={g.id} onClick={() => assignSelectedToGroup(g.id)} className="w-full flex items-center gap-2 px-3 py-1.5 text-[12.5px] text-foreground hover:bg-secondary text-start">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: g.color || '#3b82f6' }} /> {g.name}
                  </button>
                ))}
                <div className="my-1 h-px bg-border" />
                <button onClick={() => assignSelectedToGroup(null)} className="w-full flex items-center gap-2 px-3 py-1.5 text-[12.5px] text-muted-foreground hover:bg-secondary text-start">
                  <X className="w-3.5 h-3.5" /> {t('selection.removeFromGroup')}
                </button>
              </div>
            )}
          </div>
          <Button size="sm" variant="secondary" onClick={openExtensionCopy} disabled={bulkDeleting} title={t('selection.copyForExtensionTooltip')}>
            <Copy className="h-3.5 w-3.5" /> {t('selection.copyForExtension')}
          </Button>
          <GuardedButton deny={denyManage} size="sm" variant="danger" onClick={handleBulkDelete} disabled={bulkDeleting}>
            {bulkDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} {t('selection.deleteSelected')}
          </GuardedButton>
          <Button size="sm" variant="ghost" onClick={clearSelection} className="ms-auto px-2.5" title={t('selection.clearTooltip')}>
            <X className="h-4 w-4" /> {t('selection.clear')}
          </Button>
        </div>
      )}

      <Card className="bg-surface border-border flex flex-col shadow-xl flex-1 rounded">
        <CardContent className="p-0 overflow-auto flex-1 rounded">
          {loading ? (
            <div className="p-12 text-sm text-muted text-center flex flex-col items-center gap-3">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              {t('table.loading')}
            </div>
          ) : filteredProxies.length === 0 ? (
            <div className="p-12">
              <EmptyState title={t('table.emptyTitle')} description={t('table.emptyDescription')} />
            </div>
          ) : (
            <div className="w-full">
              <table className="w-full min-w-[1180px] border-collapse text-start text-sm whitespace-nowrap">
                <thead className="bg-surface text-muted text-xs uppercase tracking-wider font-semibold border-b border-border sticky top-0 z-10 shadow-sm">
                  <tr>
                    <th className="px-5 py-4 w-10">
                      <input
                        type="checkbox"
                        aria-label={t('table.selectAll')}
                        className="h-4 w-4 cursor-pointer accent-primary align-middle"
                        checked={allSelected}
                        ref={(el) => { if (el) el.indeterminate = someSelected; }}
                        onChange={toggleSelectAll}
                      />
                    </th>
                    <th className="px-5 py-4">{t('table.colName')}</th>
                    <th className="px-5 py-4">{t('table.colType')}</th>
                    <th className="px-5 py-4">{t('table.colEndpoint')}</th>
                    <th className="px-5 py-4">{t('table.colUsername')}</th>
                    <th className="px-5 py-4">{t('table.colGroup')}</th>
                    <th className="px-5 py-4">{t('table.colProfiles')}</th>
                    <th className="px-5 py-4">{t('table.colCreated')}</th>
                    <th className="px-5 py-4">{t('table.colSpeed')}</th>
                    <th className="px-5 py-4">{t('table.colBlocklist')}</th>
                    <th className="px-5 py-4">{t('table.colStatus')}</th>
                    <th className="px-5 py-4 text-end">{t('table.colActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {pagedProxies.map((proxy) => (
                    <tr key={proxy.id} className={`group/row transition-colors ${selectedIds.has(proxy.id) ? 'bg-primary/5' : 'hover:bg-card/50'}`}>
                      <td className="px-5 py-4">
                        <input
                          type="checkbox"
                          aria-label={t('table.selectRow', { name: proxy.name })}
                          className="h-4 w-4 cursor-pointer accent-primary align-middle"
                          checked={selectedIds.has(proxy.id)}
                          onChange={() => toggleSelect(proxy.id)}
                        />
                      </td>
                      <td className="px-5 py-4 font-medium text-foreground">
                        <div className="flex items-center gap-2">
                          <span className="truncate">{proxy.name}</span>
                          <span className="flex items-center gap-0.5 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 transition-opacity">
                            <button type="button" onClick={() => handleCheck(proxy)} disabled={checkingId === proxy.id} title={t('rowActions.testProxy')} className="p-1 rounded hover:bg-card text-muted hover:text-foreground disabled:opacity-50">
                              {checkingId === proxy.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                            </button>
                            {proxy.canRotate && (
                              <DenyTip deny={denyManage}>
                                <button type="button" onClick={() => handleRotate(proxy)} disabled={rotatingId === proxy.id || Boolean(denyManage)} title={denyManage ? undefined : t('rowActions.rotateIp', 'Rotate IP')} aria-label={t('rowActions.rotateIp', 'Rotate IP')} className="p-1 rounded hover:bg-card text-muted hover:text-foreground disabled:opacity-50">
                                  {rotatingId === proxy.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
                                </button>
                              </DenyTip>
                            )}
                            <DiscussButton type="proxy" id={proxy.id} />
                            <button type="button" onClick={() => openHistory(proxy)} title={t('rowActions.healthHistory')} className="p-1 rounded hover:bg-card text-muted hover:text-foreground">
                              <History className="h-3.5 w-3.5" />
                            </button>
                            <DenyTip deny={denyManage}>
                              <button type="button" onClick={() => openEdit(proxy)} disabled={Boolean(denyManage)} title={denyManage ? undefined : t('rowActions.editProxy')} aria-label={t('rowActions.editProxy')} className="p-1 rounded hover:bg-card text-muted hover:text-foreground disabled:opacity-50"><Edit className="h-3.5 w-3.5" /></button>
                              <button type="button" onClick={() => handleDelete(proxy)} disabled={Boolean(denyManage)} title={denyManage ? undefined : t('rowActions.deleteProxy')} aria-label={t('rowActions.deleteProxy')} className="p-1 rounded hover:bg-red-500/10 text-muted hover:text-red-400 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /></button>
                            </DenyTip>
                          </span>
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        <Badge variant={String(proxy.type || '').startsWith('SOCKS') ? 'amber' : 'blue'}>{proxy.type}</Badge>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-1.5">
                          <code className="rounded bg-background border border-border px-2 py-1 text-xs font-mono text-muted-foreground">
                            {proxy.host}:{proxy.port}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopy(proxy)}
                            title={t('rowActions.copyEndpoint')}
                            className="text-muted hover:text-foreground transition-colors p-1 rounded hover:bg-card"
                          >
                            {copiedId === proxy.id ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </td>
                      <td className="px-5 py-4 text-muted">{proxy.username || '-'}</td>
                      <td className="px-5 py-4">
                        {proxy.groupName ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: proxy.groupColor || '#3b82f6' }} /> {proxy.groupName}
                          </span>
                        ) : <span className="text-muted-dark">-</span>}
                      </td>
                      <td className="px-5 py-4">
                        {(() => {
                          const names = proxy.profileNames || [];
                          const count = proxy.profileCount ?? names.length;
                          if (names.length > 0) {
                            return (
                              <span className="text-foreground text-xs" title={names.join(', ')}>
                                {names.slice(0, 2).join(', ')}{names.length > 2 ? ` +${names.length - 2}` : ''}
                              </span>
                            );
                          }
                          if (count > 0) return <span className="text-foreground text-xs">{t('table.profileCount', { count })}</span>;
                          return <span className="text-muted-dark">-</span>;
                        })()}
                      </td>
                      <td className="px-5 py-4 text-muted text-xs">{formatDateTime(proxy.createdAt)}</td>
                      <td className="px-5 py-4">{renderSpeedCell(proxy)}</td>
                      <td className="px-5 py-4">{renderBlacklistCell(proxy)}</td>
                      <td className="px-5 py-4">{renderStatus(proxy)}</td>
                      <td className="px-5 py-4">
                        <div className={`flex justify-end gap-1.5 transition-opacity ${checkingId === proxy.id || rotatingId === proxy.id ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100'}`}>
                          {proxy.canRotate && (
                            <GuardedButton deny={denyManage} size="sm" variant="secondary" onClick={() => handleRotate(proxy)} disabled={rotatingId === proxy.id || checkingId === proxy.id} title={t('rowActions.rotateIpTitle', 'Get a new exit IP on this proxy')} className="px-3">
                              {rotatingId === proxy.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5 me-1" />} {t('rowActions.rotateIp', 'Rotate IP')}
                            </GuardedButton>
                          )}
                          <Button size="sm" variant="secondary" onClick={() => handleCheck(proxy)} disabled={checkingId === proxy.id} title={t('rowActions.testProxy')} className="px-3">
                            {checkingId === proxy.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5 me-1" />} {t('rowActions.check')}
                          </Button>
                          <GuardedButton deny={denyManage} size="sm" variant="ghost" onClick={() => openEdit(proxy)} className="px-2.5" aria-label={t('rowActions.editProxy')}>
                            <Edit className="h-4 w-4" />
                          </GuardedButton>
                          <GuardedButton deny={denyManage} size="sm" variant="ghost" onClick={() => handleDelete(proxy)} className="px-2.5 text-red-400 hover:text-red-300 hover:bg-red-500/10" aria-label={t('rowActions.deleteProxy')}>
                            <Trash2 className="h-4 w-4" />
                          </GuardedButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
        {!loading && filteredProxies.length > 0 && (
          <div className="shrink-0 border-t border-border bg-card/95 px-4 py-2.5 rounded-b">
            <Pager total={filteredProxies.length} page={safePage} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} />
          </div>
        )}
      </Card>
      </>)}

      <Dialog open={!!historyProxy} onOpenChange={(o) => { if (!o) { setHistoryProxy(null); setHistoryData(null); } }}>
        <DialogContent title={t('history.dialogTitle')} className="rounded border-border bg-card">
          <DialogHeader>
            <DialogTitle>{t('history.title')}</DialogTitle>
            <DialogDescription>{historyProxy ? (historyProxy.name || `${historyProxy.host}:${historyProxy.port}`) : ''}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {historyData === null ? (
              <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>
            ) : historyData.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{t('history.empty')}</p>
            ) : (
              <div className="space-y-4">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2">{t('history.latencyOverTime')}</p>
                  <AreaChart data={historyData.filter((e) => typeof e.latencyMs === 'number').map((e) => ({ x: fmtDateTime(e.ts), y: e.latencyMs }))} height={160} />
                </div>
                <div className="flex gap-4 text-[12px] text-muted-foreground">
                  <span><span className="text-emerald-400 font-semibold">{historyData.filter((e) => e.status === 'ok').length}</span> {t('history.ok')}</span>
                  <span><span className="text-red-400 font-semibold">{historyData.filter((e) => e.status === 'fail').length}</span> {t('history.fail')}</span>
                  <span>{t('history.checks', { count: historyData.length })}</span>
                </div>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setHistoryProxy(null); setHistoryData(null); }}>{t('history.close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={proxyOpen} onOpenChange={setProxyOpen}>
        <DialogContent title={isEditing ? t('form.dialogTitleEdit') : t('form.dialogTitleCreate')} className="rounded border-border bg-card">
          <form onSubmit={handleSaveProxy}>
            <DialogHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <DialogTitle>{isEditing ? t('form.titleEdit') : t('form.titleCreate')}</DialogTitle>
                {isEditing && <DiscussButton type="proxy" id={proxyForm.id} variant="labeled" />}
              </div>
              <DialogDescription>
                {isEditing ? t('form.descriptionEdit') : t('form.descriptionCreate')}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="grid gap-5">
              <p className="text-xs text-primary italic bg-primary/10 border border-primary/20 px-3 py-2 rounded">💡 {t('form.tipPrefix')} <span className="font-mono">host:port:user:pass</span> {t('form.tipSuffix')}</p>
              <div className="grid gap-4 lg:grid-cols-2">
                <Field label={t('form.proxyName')}>
                  <Input value={proxyForm.name} onChange={(event) => updateProxyForm('name', event.target.value)} placeholder={t('form.proxyNamePlaceholder')} required />
                </Field>
                <Field label={t('form.type')}>
                  <CustomSelect value={proxyForm.type} onChange={(event) => updateProxyForm('type', event.target.value)}>
                    <option value="HTTP">HTTP</option>
                    <option value="HTTPS">HTTPS</option>
                    <option value="SOCKS5">SOCKS5</option>
                    <option value="SOCKS4">SOCKS4</option>
                  </CustomSelect>
                </Field>
              </div>
              {proxyForm.type === 'SOCKS4' && <Socks4Note text={t('form.socks4Note')} />}
              <div className="grid gap-4 lg:grid-cols-[1fr_160px]">
                <Field label={t('form.host')}>
                  <Input value={proxyForm.host} onChange={(event) => updateProxyForm('host', event.target.value)} onPaste={handleProxyPaste} placeholder="127.0.0.1" required />
                </Field>
                <Field label={t('form.port')}>
                  <Input value={proxyForm.port} onChange={(event) => updateProxyForm('port', event.target.value)} placeholder="8080" required />
                </Field>
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <Field label={t('form.username')}>
                  <Input value={proxyForm.username} onChange={(event) => updateProxyForm('username', event.target.value)} placeholder={t('form.optional')} />
                </Field>
                <Field label={t('form.password')}>
                  <Input type="password" value={proxyForm.password} onChange={(event) => updateProxyForm('password', event.target.value)} placeholder={t('form.optional')} />
                </Field>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setProxyOpen(false)} disabled={saving}>{t('form.cancel')}</Button>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? t('form.saving') : isEditing ? t('form.saveChanges') : t('form.createProxy')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <CopyForProxyExtensionDialog
        open={extensionCopyIds != null}
        ids={extensionCopyIds}
        onOpenChange={(o) => { if (!o) setExtensionCopyIds(null); }}
      />

      <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
        <DialogContent title={t('batch.dialogTitle')} className="rounded border-border bg-card">
          <form onSubmit={handleBatchAdd}>
            <DialogHeader>
              <DialogTitle>{t('batch.title')}</DialogTitle>
              <DialogDescription>{t('batch.descriptionPrefix')} <code className="font-mono text-muted-foreground">host:port:username:password</code>.</DialogDescription>
            </DialogHeader>
            <DialogBody className="grid gap-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label={t('batch.defaultType')}>
                  <CustomSelect value={batchType} onChange={(event) => setBatchType(event.target.value)}>
                    <option value="HTTP">HTTP</option>
                    <option value="HTTPS">HTTPS</option>
                    <option value="SOCKS5">SOCKS5</option>
                    <option value="SOCKS4">SOCKS4</option>
                  </CustomSelect>
                </Field>
                <Field label={t('batch.providerLabel')}>
                  <CustomSelect value={batchProvider} onChange={(event) => setBatchProvider(event.target.value)}>
                    <option value="">{t('batch.providerNone')}</option>
                    {BATCH_PROVIDERS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                  </CustomSelect>
                </Field>
              </div>
              <p className="-mt-3 text-xs text-muted">{t('batch.providerHint')}</p>
              {batchType === 'SOCKS4' && <Socks4Note text={t('form.socks4Note')} />}
              <Field label={t('batch.proxyLines')}>
                <Textarea
                  value={batchRaw}
                  onChange={(event) => setBatchRaw(event.target.value)}
                  rows={10}
                  placeholder={`1.2.3.4:8080:user:pass\n5.6.7.8:9000:user2:pass2`}
                  className="font-mono text-sm bg-background border-border"
                  required
                />
              </Field>
              {batchResult ? (
                <div className="rounded border border-border bg-background p-4 text-sm">
                  <div className="font-medium text-foreground mb-2">{t('batch.resultTitle')}</div>
                  <div className="grid gap-2 text-muted sm:grid-cols-4 font-mono text-xs">
                    <div>{t('batch.total')}: {batchResult.total}</div>
                    <div className="text-emerald-400">{t('batch.created')}: {batchResult.created?.length ?? 0}</div>
                    <div className="text-amber-400">{t('batch.skipped')}: {batchResult.skipped?.length ?? 0}</div>
                    <div className="text-red-400">{t('batch.errors')}: {batchResult.errors?.length ?? 0}</div>
                  </div>
                  {batchResult.errors?.length ? (
                    <div className="mt-3 max-h-32 overflow-y-auto rounded border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300 font-mono">
                      {batchResult.errors.map((item) => (
                        <div key={`${item.line}-${item.raw}`}>{t('batch.lineError', { line: item.line, message: item.message })}</div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setBatchOpen(false)} disabled={saving}>{t('batch.close')}</Button>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? t('batch.importing') : t('batch.addProxies')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(groupModal)} onOpenChange={(o) => { if (!o) setGroupModal(null); }}>
        <DialogContent title={groupModal?.id ? t('groupModal.dialogTitleEdit') : t('groupModal.dialogTitleNew')} className="rounded border-border bg-card">
          <form onSubmit={(e) => { e.preventDefault(); saveGroup(); }}>
            <DialogHeader>
              <DialogTitle>{groupModal?.id ? t('groupModal.titleEdit') : t('groupModal.titleNew')}</DialogTitle>
              <DialogDescription>{t('groupModal.description')}</DialogDescription>
            </DialogHeader>
            <DialogBody className="grid gap-5">
              <Field label={t('groupModal.groupName')}>
                <Input value={groupModal?.name || ''} onChange={(e) => setGroupModal((m) => ({ ...m, name: e.target.value }))} placeholder={t('groupModal.groupNamePlaceholder')} autoFocus required />
              </Field>
              <Field label={t('groupModal.color')}>
                <div className="flex flex-wrap gap-2">
                  {GROUP_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setGroupModal((m) => ({ ...m, color: c }))}
                      className={`w-7 h-7 rounded-full transition-transform ${groupModal?.color === c ? 'ring-2 ring-offset-2 ring-offset-card ring-white scale-110' : 'hover:scale-110'}`}
                      style={{ background: c }}
                      aria-label={t('groupModal.colorLabel', { color: c })}
                    />
                  ))}
                </div>
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setGroupModal(null)}>{t('groupModal.cancel')}</Button>
              <Button type="submit" variant="primary">{groupModal?.id ? t('groupModal.saveChanges') : t('groupModal.createGroup')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}