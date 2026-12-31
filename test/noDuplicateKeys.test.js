'use strict';
// An object written with the same key twice keeps only the last one, without any error. On 31 Dec 2026 a second
// `system: {...}` in the preload and in softglazeApi.js removed system.getInfo, and the Profiles page crashed.
// Every object literal in src and licensing-server/src is checked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(js|jsx|cjs|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

function duplicateKeys(ast, source) {
  const found = [];
  const line = (pos) => source.slice(0, pos).split('\n').length;
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'ObjectExpression') {
      const seen = new Map();
      for (const p of node.properties) {
        if (p.type !== 'Property' || p.computed) continue;
        const name = String(p.key.type === 'Identifier' ? p.key.name : p.key.value);
        const slot = `${p.kind === 'init' ? 'value' : p.kind}:${name}`;
        if (seen.has(slot)) found.push(`${name} (lines ${line(seen.get(slot))} and ${line(p.start)})`);
        seen.set(slot, p.start);
      }
    }
    for (const k of Object.keys(node)) if (k !== 'parent') visit(node[k]);
  };
  visit(ast);
  return found;
}

test('no object in the source has the same key twice', async () => {
  const { parseSync } = await import('rolldown/utils');
  const parse = (name, code) => {
    const r = parseSync(name, code, { lang: 'jsx' });
    assert.equal(r.errors.length, 0, `${name} could not be read: ${r.errors[0] && r.errors[0].message}`);
    return r.program;
  };
  assert.deepEqual(duplicateKeys(parse('x.js', 'const a = { b: 1, c: { d: 1 }, b: 2 };'), 'const a = { b: 1, c: { d: 1 }, b: 2 };'), ['b (lines 1 and 1)']);
  const problems = [];
  let checked = 0;
  for (const f of [...files(path.join(ROOT, 'src')), ...files(path.join(ROOT, 'licensing-server', 'src'))]) {
    const code = fs.readFileSync(f, 'utf8');
    checked++;
    for (const d of duplicateKeys(parse(f, code), code)) problems.push(`${path.relative(ROOT, f)}: ${d}`);
  }
  assert.ok(checked > 100);
  assert.deepEqual(problems, []);
});

test('the page still has the system functions it calls', () => {
  for (const rel of ['src/preload/preload.js', 'src/renderer/lib/softglazeApi.js']) {
    const s = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    const blocks = s.match(/^ {2}system: (?:Object\.freeze\()?\{[\s\S]*?^ {2}\}/gm) || [];
    assert.equal(blocks.length, 1, rel);
    for (const fn of ['getInfo', 'listBrowsers', 'humanType', 'elevation']) assert.match(blocks[0], new RegExp(`\\b${fn}:`), `${rel}: ${fn}`);
  }
});
