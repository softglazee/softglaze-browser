// Posts library helpers (framework-free, so node:test covers them).

export const METRICS = ['views', 'likes', 'comments', 'shares', 'saves', 'reach'];

// 1234 -> "1.2K" in the person's language; null/undefined -> "–".
export function formatCount(n, locale = 'en') {
  if (n == null || !Number.isFinite(Number(n))) return '–';
  try { return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n)); } catch (_) { return String(n); }
}

// The numbers of a row that exist, in a fixed order: [{ key, value }].
export function shownMetrics(stats) {
  return METRICS.filter((k) => stats && stats[k] != null).map((k) => ({ key: k, value: stats[k] }));
}

// What to say instead of numbers: 'numbers' | 'unread' | an error code (NOT_AVAILABLE, AUTH, GONE, ...).
export function statsState(stats) {
  if (!stats) return 'unread';
  if (stats.any) return 'numbers';
  if (stats.error) return stats.error;
  return stats.at ? 'NOT_AVAILABLE' : 'unread';
}

// values -> SVG path "M x,y L ..." for a sparkline inside w x h (a flat series draws a mid line).
export function sparkPath(values, w = 120, h = 32, pad = 2) {
  const v = (Array.isArray(values) ? values : []).map((x) => (Number.isFinite(Number(x)) ? Number(x) : 0));
  if (!v.length) return '';
  const max = Math.max(...v);
  const min = Math.min(...v);
  const span = max - min;
  const x = (i) => (v.length === 1 ? w / 2 : pad + (i / (v.length - 1)) * (w - pad * 2));
  const y = (val) => (span === 0 ? h / 2 : h - pad - ((val - min) / span) * (h - pad * 2));
  return v.map((val, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(val).toFixed(1)}`).join(' ');
}

// totals.series -> [{ x: 'MM-DD', y }] for the area chart (key = a metric).
export function chartData(series, key = 'views') {
  return (Array.isArray(series) ? series : []).map((s) => ({ x: String(s.day).slice(5), y: Number(s.totals && s.totals[key]) || 0 }));
}

// Rows for the totals tables: { name, views, likes, comments, shares } sorted by views.
export function tableRows(map) {
  return Object.entries(map || {}).map(([name, t]) => ({ name, ...t })).sort((a, b) => (b.views - a.views) || String(a.name).localeCompare(String(b.name)));
}

// The text the copy buttons put on the clipboard for one row. 'label' = label + newline + link, anything else = the link only.
export function copyText(row, mode) {
  if (!row || !row.link) return '';
  return mode === 'label' ? `${row.label}\n${row.link}` : row.link;
}
