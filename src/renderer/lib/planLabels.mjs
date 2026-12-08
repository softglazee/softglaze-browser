// Built-in plan names / billing periods and the starter macros are English data (main's
// DEFAULT_BILLING_PLANS, planCatalog periodLabel(), STARTER_MACROS, seeded once into the database).
// These helpers show them in the UI language. Anything else (a plan the Super Admin named, a macro
// someone renamed or edited) is shown exactly as stored. Pure: `t` is the namespace's t function.

// Plan name: only the built-in trial card is translated ("Pro" and "Enterprise" are product names).
export function planNameText(tb, name) {
  return String(name || '') === 'Free Trial' ? tb('planLabels.freeTrial') : name;
}

// Period as the catalog writes it: "month", "year", "week", "7 days", "3 months".
export function planPeriodText(tb, period) {
  const s = String(period == null ? '' : period).trim();
  if (s === 'month' || s === 'year' || s === 'week') return tb(`planLabels.${s}`);
  const m = /^(\d+) (days?|months?)$/.exec(s);
  if (m) return tb(m[2].startsWith('day') ? 'planLabels.days' : 'planLabels.months', { count: Number(m[1]) });
  return s;
}

// The five starter macros, by their seeded English name. A macro is shown translated only while its
// description is still the seeded one (a macro someone edited keeps their text).
export const STARTER_MACRO_KEYS = Object.freeze({
  'Warm & scroll': 'warmScroll',
  'Account sign-up filler': 'signup',
  'Login & wait': 'login',
  'Search & open result': 'search',
  'Read & dwell': 'read'
});

// enStarters: automation.json -> starterMacros of the English file (the seeded text).
export function starterMacroKey(macro, enStarters) {
  if (!macro) return null;
  const key = STARTER_MACRO_KEYS[macro.name];
  if (!key || !enStarters || !enStarters[key]) return null;
  // A newer seed text is accepted too: only an edited description opts out.
  const d = String(macro.description || '');
  return d === enStarters[key].description ? key : null;
}

export function macroNameText(ta, macro, enStarters) {
  const key = starterMacroKey(macro, enStarters);
  return key ? ta(`starterMacros.${key}.name`) : (macro && macro.name);
}

export function macroDescriptionText(ta, macro, enStarters) {
  const key = starterMacroKey(macro, enStarters);
  return key ? ta(`starterMacros.${key}.description`) : (macro && macro.description);
}
