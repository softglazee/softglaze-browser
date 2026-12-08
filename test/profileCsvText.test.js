'use strict';
// Tools > Bulk profile CSV builder > Import now: the CSV built in the window goes through the real importer parser
// from memory (importParser.parseWorkbookFile with { text, minRows: 2 }), so one profile is enough and the columns
// are the ones the exporter writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parseWorkbookFile } = require('../src/main/importParser');

const core = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'shared', 'tools', 'profile-csv-core.mjs')).href);

test('a built CSV with one profile parses from text; a file path is never read', async () => {
  const c = await core();
  const rows = [{ ...c.emptyRow(), title: 'Shop-01', group: 'Shop', os: 'macOS', browser: 'Firefox', proxy: 'socks5://u:p@203.0.113.9:1080', url: 'https://example.com' }];
  assert.deepEqual(c.validateRows(rows, { minRows: 1 }).errors, []);
  assert.ok(c.validateRows(rows).errors.some((e) => e.code === 'min_rows'), 'a saved file still needs 3');
  const parsed = parseWorkbookFile('softglaze-profile-builder.csv', { text: c.buildCsv(rows), minRows: 2 });
  assert.equal(parsed.filePath, null);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.errors.length, 0);
  const it = parsed.items[0];
  assert.equal(it.title, 'Shop-01');
  assert.equal(it.os, 'macOS');
  assert.match(JSON.stringify(it), /203\.0\.113\.9/);
});

test('three profiles parse the same way, and a header only sheet is refused', async () => {
  const c = await core();
  const rows = ['A', 'B', 'C'].map((t) => ({ ...c.emptyRow(), title: `P-${t}` }));
  assert.equal(parseWorkbookFile('x.csv', { text: c.buildCsv(rows), minRows: 2 }).items.length, 3);
  assert.throws(() => parseWorkbookFile('x.csv', { text: 'Profile Title\n', minRows: 2 }), /enough rows/);
  assert.throws(() => parseWorkbookFile('x.csv', { text: 'x'.repeat(26 * 1024 * 1024), minRows: 2 }), /too large/);
});
