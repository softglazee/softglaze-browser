'use strict';
// Every plan gets every SoftGlaze AI tool with no daily limit, so no locale may sell AI actions as a paid upgrade reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'src', 'renderer', 'i18n', 'locales');
const langs = fs.readdirSync(DIR).filter((l) => fs.existsSync(path.join(DIR, l, 'plan.json')));

test('plan.json in all 18 locales does not sell unlimited AI actions', () => {
  assert.equal(langs.length, 18);
  for (const l of langs) {
    const plan = JSON.parse(fs.readFileSync(path.join(DIR, l, 'plan.json'), 'utf8'));
    const text = fs.readFileSync(path.join(DIR, l, 'plan.json'), 'utf8');
    const pro = /"pro": "([^"]*\{\{price\}\}[^"]*)"/.exec(text);
    const free = /"currentFreeBody": "([^"]*)"/.exec(text);
    assert.ok(pro && free, `${l}: keys present`);
    assert.ok(pro[1].includes('{{price}}'), `${l}: price placeholder kept`);
    for (const s of [pro[1], free[1]]) {
      assert.doesNotMatch(s, /unlimited AI|AI actions|KI-Aktionen|acciones de IA|actions IA|AI एक्शन|aksi AI|AIアクション|akcje AI|ações de IA|действия ИИ|การดำเนินการ AI|yapay zekâ işlemi|дії ШІ|AI ایکشنز|thao tác AI|AI 操作|إجراءات ذكاء/i, `${l}: ${s}`);
    }
  }
});
