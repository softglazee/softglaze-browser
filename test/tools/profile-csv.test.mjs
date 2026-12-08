// Run: node --test tests/tools/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLUMNS, FILE_HEADERS, csvField, toCsv, parseDelimited, generateNames, fillColumn, parseProxyLine, parseProxyList,
  attachProxies, validateRows, buildCsv, templateCsv, pasteBlock, emptyRow, normalizeOs, normalizeBrowser,
  normalizeProtocol, MAX_ROWS
} from '../../src/shared/tools/profile-csv-core.mjs';

const row = (o) => ({ ...emptyRow(), ...o });
const three = (extra = {}) => [row({ title: 'A', ...extra }), row({ title: 'B' }), row({ title: 'C' })];

test('csvField quotes commas, quotes and line breaks only', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('line1\nline2'), '"line1\nline2"');
  assert.equal(csvField('line1\r\nline2'), '"line1\r\nline2"');
  assert.equal(csvField(null), '');
  assert.equal(csvField(0), '0');
});

test('toCsv joins with CRLF and keeps unicode untouched', () => {
  const csv = toCsv([['Name', 'Note'], ['Müller', 'こんにちは, 世界'], ['اسم', 'ok']]);
  assert.equal(csv, 'Name,Note\r\nMüller,"こんにちは, 世界"\r\nاسم,ok');
});

test('parseDelimited reads quoted cells with tabs, quotes and line breaks', () => {
  const t = 'a\tb\n"x\ty"\t"he said ""yes"""\n"two\nlines"\tz\n';
  assert.deepEqual(parseDelimited(t), [['a', 'b'], ['x\ty', 'he said "yes"'], ['two\nlines', 'z']]);
  assert.deepEqual(parseDelimited('a,b\r\n1,2', ','), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseDelimited(''), []);
  assert.deepEqual(parseDelimited('only'), [['only']]);
  assert.deepEqual(parseDelimited('a\t\tc'), [['a', '', 'c']]);
});

test('csv round trip: build then parse gives back notes with commas, quotes and newlines', () => {
  const notes = 'Client "Acme", EU\nSecond line, with comma';
  const csv = buildCsv(three({ notes }));
  const table = parseDelimited(csv, ',');
  assert.deepEqual(table[0], FILE_HEADERS);
  assert.equal(table.length, 4);
  assert.equal(table[1][FILE_HEADERS.indexOf('Notes')], notes);
});

test('generateNames pads to the widest number, at least two digits', () => {
  assert.deepEqual(generateNames({ prefix: 'Shop', start: 1, count: 3 }), ['Shop-01', 'Shop-02', 'Shop-03']);
  const fifty = generateNames({ prefix: 'Shop', start: 1, count: 50 });
  assert.equal(fifty[0], 'Shop-01');
  assert.equal(fifty[49], 'Shop-50');
  const big = generateNames({ prefix: 'P', start: 1, count: 120 });
  assert.equal(big[0], 'P-001');
  assert.equal(big[119], 'P-120');
  assert.deepEqual(generateNames({ prefix: 'X', start: 8, count: 3, pad: 0, separator: '_' }), ['X_8', 'X_9', 'X_10']);
  assert.deepEqual(generateNames({ prefix: 'X', start: 1, count: 0 }), []);
  assert.equal(generateNames({ prefix: 'X', start: 1, count: 99999 }).length, MAX_ROWS);
});

test('fillColumn fills all or only empty cells', () => {
  const rows = [row({ group: 'Keep' }), row(), row()];
  assert.equal(fillColumn(rows, 'group', 'Shop', { onlyEmpty: true }), 2);
  assert.deepEqual(rows.map((r) => r.group), ['Keep', 'Shop', 'Shop']);
  assert.equal(fillColumn(rows, 'group', 'Shop'), 1);
});

test('parseProxyLine reads the usual formats', () => {
  assert.deepEqual(parseProxyLine('1.2.3.4:8080'), { ok: true, host: '1.2.3.4', port: 8080, user: '', pass: '', scheme: '', info: '1.2.3.4:8080' });
  const a = parseProxyLine('proxy.example.com:3100:bob:s3cret');
  assert.equal(a.info, 'proxy.example.com:3100:bob:s3cret');
  const b = parseProxyLine('bob:s3cret@proxy.example.com:3100');
  assert.equal(b.info, 'proxy.example.com:3100:bob:s3cret');
  const c = parseProxyLine('socks5://bob:s3cret@proxy.example.com:1080');
  assert.equal(c.scheme, 'SOCKS5');
  assert.equal(c.info, 'proxy.example.com:1080:bob:s3cret');
  assert.equal(parseProxyLine('socks4a://h.example:1080').scheme, 'SOCKS4');
  assert.equal(parseProxyLine('https://h.example:443').scheme, 'HTTPS');
  assert.equal(parseProxyLine('h.example:80:onlyuser').info, 'h.example:80:onlyuser');
});

test('parseProxyLine keeps colons in a password and uses the at form for logins with an at sign', () => {
  assert.equal(parseProxyLine('h.example:80:bob:pa:ss').pass, 'pa:ss');
  assert.equal(parseProxyLine('h.example:80:bob:pa:ss').info, 'h.example:80:bob:pa:ss');
  const at = parseProxyLine('bob@mail.com:p@ss@h.example:80');
  assert.equal(at.user, 'bob@mail.com');
  assert.equal(at.pass, 'p@ss');
  assert.equal(at.info, 'bob@mail.com:p@ss@h.example:80');
  const v6 = parseProxyLine('[2001:db8::1]:8080:bob:pw');
  assert.equal(v6.host, '[2001:db8::1]');
  assert.equal(v6.info, '[2001:db8::1]:8080:bob:pw');
});

test('parseProxyLine rejects bad lines with a reason', () => {
  assert.equal(parseProxyLine('').reason, 'empty');
  assert.equal(parseProxyLine('justahost').reason, 'format');
  assert.equal(parseProxyLine('h.example:abc').reason, 'format');
  assert.equal(parseProxyLine('h.example:70000').reason, 'port');
  assert.equal(parseProxyLine('h.example:0').reason, 'port');
  assert.equal(parseProxyLine('ftp://h.example:21').reason, 'scheme');
  assert.equal(parseProxyLine(':80').reason, 'host');
});

test('parseProxyList skips blank lines and reports rejects with line numbers', () => {
  const { proxies, rejects } = parseProxyList('1.1.1.1:80\n\nbad line\n2.2.2.2:81\r\n');
  assert.equal(proxies.length, 2);
  assert.deepEqual(rejects.map((r) => r.line), [3]);
});

test('attachProxies is round robin and reports how many rows share a proxy', () => {
  const rows = Array.from({ length: 5 }, (_, i) => row({ title: `P${i}` }));
  const { proxies } = parseProxyList('1.1.1.1:80\n2.2.2.2:81:u:p\nsocks5://3.3.3.3:1080');
  const r = attachProxies(rows, proxies, { defaultProtocol: 'HTTPS' });
  assert.deepEqual(rows.map((x) => x.proxy.split(':')[0]), ['1.1.1.1', '2.2.2.2', '3.3.3.3', '1.1.1.1', '2.2.2.2']);
  assert.deepEqual(rows.map((x) => x.protocol), ['HTTPS', 'HTTPS', 'SOCKS5', 'HTTPS', 'HTTPS']);
  assert.deepEqual(r, { attached: 5, perProxy: 2 });
  assert.deepEqual(attachProxies(rows, [], {}), { attached: 0, perProxy: 0 });
});

test('attachProxies can leave rows that already have a proxy', () => {
  const rows = [row({ proxy: 'keep.example:1' }), row(), row()];
  const { proxies } = parseProxyList('1.1.1.1:80\n2.2.2.2:81');
  attachProxies(rows, proxies, { onlyEmpty: true });
  assert.deepEqual(rows.map((x) => x.proxy), ['keep.example:1', '1.1.1.1:80', '2.2.2.2:81']);
});

test('value words follow the app', () => {
  assert.equal(normalizeOs('windows 11'), 'Windows');
  assert.equal(normalizeOs('Mac'), 'macOS');
  assert.equal(normalizeOs('Ubuntu'), 'Linux');
  assert.equal(normalizeOs('plan9'), null);
  assert.equal(normalizeBrowser('Chrome'), 'Chromium');
  assert.equal(normalizeBrowser('firefox'), 'Firefox');
  assert.equal(normalizeBrowser('Safari'), null);
  assert.equal(normalizeProtocol('socks5'), 'SOCKS5');
  assert.equal(normalizeProtocol('socks'), 'SOCKS5');
  assert.equal(normalizeProtocol('ftp'), null);
});

test('validateRows: a clean grid has no errors', () => {
  const v = validateRows(three({ os: 'Windows', browser: 'Chrome', proxy: '1.1.1.1:80:u:p', protocol: 'http', url: 'https://example.com' }));
  assert.deepEqual(v.errors, []);
  assert.equal(v.rows, 3);
});

test('validateRows: fewer than three rows is an error (the importer needs a header plus three rows)', () => {
  const v = validateRows([row({ title: 'A' }), row({ title: 'B' })]);
  assert.equal(v.errors[0].code, 'min_rows');
  assert.equal(v.errors[0].params.have, 2);
});

test('validateRows: blank rows are ignored and row numbers are the grid rows', () => {
  const rows = [row({ title: 'A' }), row(), row({ title: 'B' }), row({ notes: 'no name' }), row({ title: 'C' })];
  const v = validateRows(rows);
  assert.equal(v.rows, 4);
  const e = v.errors.find((x) => x.code === 'title_required');
  assert.deepEqual([e.row, e.col], [4, 'title']);
});

test('validateRows: names the row and column of each problem', () => {
  const rows = three();
  rows[1].os = 'Plan9';
  rows[2].browser = 'Safari';
  rows[0].protocol = 'ftp';
  rows[1].proxy = 'not a proxy';
  rows[2].url = 'example.com';
  const v = validateRows(rows);
  const got = v.errors.map((e) => `${e.row}:${e.col}:${e.code}`).sort();
  assert.deepEqual(got, ['1:protocol:protocol_unknown', '2:os:os_unknown', '2:proxy:proxy_format', '3:browser:browser_unknown', '3:url:url_invalid'].sort());
});

test('validateRows: warnings for duplicates, folder characters, instruction words and orphan protocol', () => {
  const rows = [row({ title: 'for example, a shop' }), row({ title: 'Shop' }), row({ title: 'shop' }), row({ title: 'a/b', protocol: 'HTTP' })];
  const v = validateRows(rows);
  assert.deepEqual(v.errors, []);
  const codes = v.warnings.map((w) => `${w.row}:${w.code}`);
  assert.ok(codes.includes('1:title_instruction'));
  assert.ok(codes.includes('3:title_duplicate'));
  assert.ok(codes.includes('4:title_chars'));
  assert.ok(codes.includes('4:protocol_without_proxy'));
});

test('validateRows: an instruction phrase only matters before the first real profile', () => {
  const v = validateRows([row({ title: 'Shop' }), row({ title: 'Example, for example' }), row({ title: 'C' })]);
  assert.equal(v.warnings.filter((w) => w.code === 'title_instruction').length, 0);
});

test('buildCsv: headers match the app, proxy rows are Custom, others Direct', () => {
  const rows = [
    row({ title: 'Shop-01', group: 'Shop', os: 'win', browser: 'chrome', proxy: 'socks5://bob:pw@h.example:1080', url: 'https://example.com' }),
    row({ title: 'Shop-02', proxy: 'h2.example:80', protocol: 'https' }),
    row({ title: 'Shop-03', user: 'me@example.com', pass: 'p,w"1' })
  ];
  const t = parseDelimited(buildCsv(rows), ',');
  const H = (name) => FILE_HEADERS.indexOf(name);
  assert.equal(t[0].join('|'), 'Profile Title|Group Name|Notes|Operating System|Browser Core|Proxy Method|Proxy Protocol|Proxy Info|Account Username|Account Password|Open The Specified URL');
  assert.equal(t[1][H('Operating System')], 'Windows');
  assert.equal(t[1][H('Browser Core')], 'Chromium');
  assert.equal(t[1][H('Proxy Method')], 'Custom');
  assert.equal(t[1][H('Proxy Protocol')], 'SOCKS5');
  assert.equal(t[1][H('Proxy Info')], 'h.example:1080:bob:pw');
  assert.equal(t[2][H('Proxy Protocol')], 'HTTPS');
  assert.equal(t[3][H('Proxy Method')], 'Direct');
  assert.equal(t[3][H('Proxy Protocol')], '');
  assert.equal(t[3][H('Account Password')], 'p,w"1');
});

test('buildCsv keeps unicode names and skips blank rows', () => {
  const csv = buildCsv([row({ title: 'متجر-01' }), row(), row({ title: '店铺-02' }), row({ title: 'Ünï-03' })]);
  const t = parseDelimited(csv, ',');
  assert.deepEqual(t.slice(1).map((r) => r[0]), ['متجر-01', '店铺-02', 'Ünï-03']);
});

test('templateCsv has the headers and three starter rows, and passes validation', () => {
  const t = parseDelimited(templateCsv(), ',');
  assert.equal(t.length, 4);
  assert.deepEqual(t[0], FILE_HEADERS);
  assert.deepEqual(t.slice(1).map((r) => r[0]), ['Shop-01', 'Shop-02', 'Shop-03']);
  assert.equal(t[1][FILE_HEADERS.indexOf('Proxy Method')], 'Direct');
});

test('pasteBlock fills cells from a spreadsheet block and adds rows', () => {
  const grid = [emptyRow()];
  const r = pasteBlock(grid, 'Shop-01\tShops\nShop-02\tShops\nShop-03\t', 0, 0);
  assert.equal(r.rows, 3);
  assert.equal(grid.length, 3);
  assert.deepEqual(grid.map((g) => [g.title, g.group]), [['Shop-01', 'Shops'], ['Shop-02', 'Shops'], ['Shop-03', '']]);
});

test('pasteBlock starts at the chosen cell and ignores columns past the end', () => {
  const grid = [emptyRow(), emptyRow()];
  pasteBlock(grid, 'a\tb\tc', 1, COLUMNS.length - 2);
  assert.equal(grid[1].user, 'a');
  assert.equal(grid[1].pass, 'b');
});

test('pasteBlock uses a header row to place columns', () => {
  const grid = [emptyRow()];
  pasteBlock(grid, 'Account Username\tProfile Title\nme@x.com\tShop-01', 0, 0);
  assert.equal(grid[0].title, 'Shop-01');
  assert.equal(grid[0].user, 'me@x.com');
});

test('pasteBlock stops at the row cap', () => {
  const grid = [];
  const big = Array.from({ length: MAX_ROWS + 5 }, (_, i) => `n${i}`).join('\n');
  const r = pasteBlock(grid, big, 0, 0);
  assert.equal(grid.length, MAX_ROWS);
  assert.equal(r.cut, true);
});
