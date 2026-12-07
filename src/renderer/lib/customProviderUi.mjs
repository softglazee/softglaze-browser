// What the window needs to show and edit a custom provider: the catalog entry the Proxy providers page
// draws from main's view of a definition, and the form draft that maps to and from a definition.
// Main (customProviderRecipe.js) is the authority: it validates and stores; nothing here is trusted.
// applyPatternPreview mirrors main's applyPattern only to show an example; test/customProviderUi.test.js
// keeps the two equal.

export const TEMPLATES = ['gateway', 'api', 'list'];
export const AUTH_MODES = ['none', 'bearer', 'header', 'query', 'basic'];
export const PROTOCOL_CHOICES = ['HTTP', 'HTTPS', 'SOCKS5', 'SOCKS4'];
export const PLACEHOLDERS = ['user', 'country', 'country_lower', 'session', 'ttl', 'city', 'region'];
export const LOGO_ACCEPT = 'image/png,image/jpeg,image/webp,image/svg+xml';
export const LOGO_MAX_BYTES = 262144;
export const STEPS = ['identity', 'type', 'settings', 'test'];

// A value that lands in a username (main's cleanValue).
const cleanValue = (v) => String(v == null ? '' : v).trim().replace(/\s+/g, '_').replace(/[^A-Za-z0-9._~+@:-]/g, '');

export function applyPatternPreview(pattern, values = {}) {
  const v = {};
  for (const name of PLACEHOLDERS) v[name] = name === 'user' ? String(values[name] == null ? '' : values[name]).trim() : cleanValue(values[name]);
  const fill = (text) => text.replace(/\{([A-Za-z_]+)\}/g, (_a, n) => v[String(n).toLowerCase()] || '');
  const withSegments = String(pattern == null ? '' : pattern).replace(/\[([^[\]]*)\]/g, (_a, inner) => {
    const names = [...inner.matchAll(/\{([A-Za-z_]+)\}/g)].map((m) => m[1].toLowerCase());
    return names.some((n) => !v[n]) ? '' : fill(inner);
  });
  return fill(withSegments);
}

// The placeholders a pattern uses, lower-case.
export function patternUses(pattern) {
  return new Set([...String(pattern == null ? '' : pattern).matchAll(/\{([A-Za-z_]+)\}/g)].map((m) => m[1].toLowerCase()));
}

// The catalog entry (ProxyProviders PROVIDERS) for a custom provider. geoSync switches on exactly the pull
// options the template supports, so the pull form shows country, session, Keep same IP, How many and
// Protocol only where they do something.
export function customViewToProvider(view) {
  if (!view || typeof view !== 'object' || !/^custom-[a-z0-9]{6,16}$/.test(String(view.key || ''))) return null;
  const o = view.options || {};
  const gw = view.template === 'gateway' && view.gateway ? view.gateway : null;
  const creds = Array.isArray(view.credentials) ? view.credentials : [];
  const geoSync = {
    creds,
    count: true,
    // A list pull imports what the provider returns; How many only trims it.
    list: view.template !== 'gateway',
    noCountry: !o.country,
    geo: Boolean(o.geo),
    session: Boolean(o.session),
    noSession: !o.session,
    life: Boolean(o.life),
    maxLife: 1440,
    proto: Boolean(o.proto),
    gateway: false,
    ...(creds.includes('token') ? { labels: { token: view.template === 'list' ? 'customListLinkLabel' : 'customApiKeyLabel' } } : {})
  };
  return {
    key: view.key,
    name: String(view.name || ''),
    initials: String(view.initials || '').slice(0, 2) || '??',
    color: /^#[0-9a-f]{6}$/i.test(String(view.color || '')) ? view.color : '#64748b',
    referral: view.dashboardUrl || '',
    logo: typeof view.logo === 'string' && view.logo.startsWith('data:image/') ? view.logo : '',
    gateway: gw ? { host: gw.host, port: gw.httpPort || gw.socksPort, type: gw.httpPort ? 'HTTP' : 'SOCKS5', ...(gw.httpPort && gw.socksPort ? { socksPort: gw.socksPort } : {}) } : null,
    geoSync,
    custom: { id: view.id, template: view.template, note: view.note || '', canRotate: Boolean(view.canRotate), allowLocal: Boolean(view.allowLocal), allowHttp: Boolean(view.allowHttp), view }
  };
}

// ---- Form draft ----
export function emptyDraft(template = 'gateway') {
  return {
    id: '', name: '', note: '', dashboardUrl: '', logo: undefined, logoName: '', template,
    allowLocal: false, allowHttp: false,
    gw: { host: '', httpPort: '', socksPort: '', usernamePattern: '{user}-country-{country}[-session-{session}][-ttl-{ttl}]' },
    api: {
      url: '', method: 'GET', authMode: 'bearer', authName: '', body: '', format: 'json', arrayPath: 'data',
      host: 'host', port: 'port', username: 'username', password: 'password', protocol: '', country: '', expiry: '', id: '', line: '',
      defaultProtocol: 'HTTP', rotateUrl: '', rotateMethod: 'GET'
    },
    list: { defaultProtocol: 'HTTP' },
    cred: { username: '', password: '', token: '' }
  };
}

// A definition view (or an imported recipe's) -> a draft for the form. Credentials stay empty: the
// saved ones are never sent to the window, and blank means "keep what is saved".
export function draftFromView(view) {
  const d = emptyDraft(view.template || 'gateway');
  d.id = view.id || '';
  d.name = view.name || '';
  d.note = view.note || '';
  d.dashboardUrl = view.dashboardUrl || '';
  d.logo = undefined; // unchanged unless a new file is picked
  d.hasLogo = Boolean(view.logo);
  d.logoPreview = view.logo || '';
  d.allowLocal = Boolean(view.allowLocal);
  d.allowHttp = Boolean(view.allowHttp);
  if (view.gateway) {
    d.gw = {
      host: view.gateway.host || '', httpPort: view.gateway.httpPort ? String(view.gateway.httpPort) : '',
      socksPort: view.gateway.socksPort ? String(view.gateway.socksPort) : '', usernamePattern: view.gateway.usernamePattern || ''
    };
  }
  if (view.api) {
    const a = view.api; const f = a.fields || {};
    d.api = {
      url: a.url || '', method: a.method || 'GET', authMode: a.authMode || 'none', authName: a.authName || '', body: a.body || '',
      format: a.format || 'json', arrayPath: a.arrayPath || '',
      host: f.host || '', port: f.port || '', username: f.username || '', password: f.password || '', protocol: f.protocol || '',
      country: f.country || '', expiry: f.expiry || '', id: f.id || '', line: f.line || '',
      defaultProtocol: a.defaultProtocol || 'HTTP', rotateUrl: a.rotate ? a.rotate.url : '', rotateMethod: a.rotate ? a.rotate.method : 'GET'
    };
  }
  if (view.list) d.list = { defaultProtocol: view.list.defaultProtocol || 'HTTP' };
  return d;
}

// Draft -> the definition main validates. A logo that was not changed is left out (main keeps it).
export function draftToDefinition(draft) {
  const out = {
    name: draft.name, note: draft.note, dashboardUrl: draft.dashboardUrl, template: draft.template,
    allowLocal: draft.allowLocal, allowHttp: draft.allowHttp
  };
  if (draft.logo !== undefined) out.logo = draft.logo;
  if (draft.template === 'gateway') {
    out.gateway = { host: draft.gw.host, httpPort: draft.gw.httpPort, socksPort: draft.gw.socksPort, usernamePattern: draft.gw.usernamePattern };
  } else if (draft.template === 'api') {
    const a = draft.api;
    const fields = {};
    for (const k of ['host', 'port', 'username', 'password', 'protocol', 'country', 'expiry', 'id', 'line']) if (String(a[k] || '').trim()) fields[k] = a[k];
    out.api = {
      url: a.url, method: a.method, authMode: a.authMode, authName: a.authName, body: a.body, format: a.format,
      arrayPath: a.arrayPath, fields: a.format === 'json' ? fields : {}, defaultProtocol: a.defaultProtocol,
      rotate: String(a.rotateUrl || '').trim() ? { url: a.rotateUrl, method: a.rotateMethod } : null
    };
  } else {
    out.list = { defaultProtocol: draft.list.defaultProtocol };
  }
  return out;
}

// The credentials the draft's template asks for, as typed.
export function draftCredentials(draft) {
  if (draft.template === 'gateway') return { username: draft.cred.username, password: draft.cred.password };
  if (draft.template === 'api' && draft.api.authMode === 'none') return {};
  return { token: draft.cred.token };
}

// Which step a field belongs to, so an error from main can take the user to it.
export function stepOfField(field) {
  const f = String(field || '');
  if (f === 'name' || f === 'note' || f === 'logo' || f === 'dashboardUrl') return 0;
  if (f === 'template') return 1;
  return 2;
}

// Cheap checks before leaving a step; main repeats and extends them. -> { field, code } or null.
export function checkStep(draft, step) {
  if (step === 0) {
    if (!String(draft.name || '').trim()) return { field: 'name', code: 'NAME_REQUIRED' };
    if (String(draft.dashboardUrl || '').trim() && !/^https:\/\//i.test(draft.dashboardUrl.trim())) return { field: 'dashboardUrl', code: 'URL_NOT_HTTPS' };
  }
  if (step === 2) {
    if (draft.template === 'gateway') {
      if (!String(draft.gw.host).trim()) return { field: 'gateway.host', code: 'GW_HOST_INVALID' };
      if (!String(draft.gw.httpPort).trim() && !String(draft.gw.socksPort).trim()) return { field: 'gateway.httpPort', code: 'GW_NO_PORT' };
      if (!String(draft.gw.usernamePattern).trim()) return { field: 'gateway.usernamePattern', code: 'PATTERN_EMPTY' };
    } else if (draft.template === 'api') {
      if (!String(draft.api.url).trim()) return { field: 'api.url', code: 'URL_REQUIRED' };
      if (['header', 'query'].includes(draft.api.authMode) && !String(draft.api.authName).trim()) return { field: 'api.authName', code: 'AUTH_NAME_REQUIRED' };
      if (draft.api.format === 'json' && !String(draft.api.line).trim() && !String(draft.api.host).trim()) return { field: 'api.fields.host', code: 'API_FIELD_REQUIRED' };
    }
  }
  return null;
}

// A stable text of everything a test result depends on, so a changed form invalidates it.
export function draftFingerprint(draft) {
  return JSON.stringify([draftToDefinition({ ...draft, logo: undefined }), draftCredentials(draft)]);
}
