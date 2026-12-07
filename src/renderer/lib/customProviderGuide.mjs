// Logic behind the "How this works" guide of the custom provider builder: which section opens for which
// step, the three-question helper that picks a type, the harmless example values, and the message a user
// can send to their provider. Plain data and pure functions, so test/customProviderGuide.test.js can check them.

export const GUIDE_URL = 'https://browser.softglaze.com/docs/custom-providers';

// The order the sections appear in. Each id has a title at guide.sections.<id>.title in customProvider.json.
export const GUIDE_SECTIONS = ['which', 'gateway', 'api', 'list', 'rotate', 'troubleshooting', 'safety', 'ask'];

// The section that matches the builder step the user is on (steps: 0 name, 1 type, 2 settings, 3 test).
export function sectionForStep(step, template) {
  if (step === 2) return template === 'api' ? 'api' : template === 'list' ? 'list' : 'gateway';
  if (step === 3) return 'troubleshooting';
  return 'which';
}

// The three questions, in the order they are asked. The first "yes" wins.
export const DECISION_QUESTIONS = ['gateway', 'api', 'list'];

// answers: { gateway, api, list }, each 'yes', 'no' or undefined (not answered yet).
// -> 'gateway' | 'api' | 'list' (the type to use), 'none' (all three answered no) or null (keep asking).
export function decideType(answers = {}) {
  for (const q of DECISION_QUESTIONS) {
    if (answers[q] === 'yes') return q;
    if (answers[q] !== 'no') return null;
  }
  return 'none';
}

// Harmless example values for the "Fill example" button. Every host is example.com, so a test against
// them fails clearly instead of reaching a real provider. Credentials are never filled in.
export const EXAMPLES = {
  gateway: {
    gw: { host: 'gate.example.com', httpPort: '8080', socksPort: '1080', usernamePattern: '{user}-country-{country}[-session-{session}][-ttl-{ttl}]' }
  },
  api: {
    api: {
      url: 'https://api.example.com/v1/proxies', method: 'GET', authMode: 'bearer', authName: '', body: '', format: 'json',
      arrayPath: 'data.proxies', host: 'ip', port: 'port', username: 'login', password: 'pass', protocol: 'type', country: 'country',
      expiry: '', id: 'id', line: '', defaultProtocol: 'HTTP', rotateUrl: 'https://api.example.com/v1/proxies/{id}/rotate', rotateMethod: 'POST'
    }
  },
  list: {
    list: { defaultProtocol: 'HTTP' },
    cred: { token: 'https://lists.example.com/export?key=YOUR_KEY' }
  }
};

// The draft with the example for its template applied. Everything else (name, logo, credentials of the
// other types) is kept as the user typed it.
export function applyExample(draft, template = draft.template) {
  const ex = EXAMPLES[template];
  if (!ex) return draft;
  const out = { ...draft, template };
  for (const group of Object.keys(ex)) out[group] = { ...draft[group], ...ex[group] };
  return out;
}

// True while the settings still point at example.com, i.e. the user has not replaced the example.
export function usesExampleValues(draft) {
  const t = draft.template;
  const text = t === 'gateway' ? [draft.gw.host] : t === 'api' ? [draft.api.url, draft.api.rotateUrl] : [draft.cred.token];
  return text.some((v) => /(^|[\/.@])example\.(com|org|net)\b/i.test(String(v || '')));
}

// The short message to send to the provider's support, as plain text. kind: 'gateway' | 'api' | 'list'.
export function providerRequestText(labels, kind) {
  const key = kind === 'api' ? 'api' : kind === 'list' ? 'list' : 'gateway';
  return [labels.greeting, '', labels[key], '', labels.thanks].join('\n');
}
