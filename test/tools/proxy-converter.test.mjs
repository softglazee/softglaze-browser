// node --test test/tools/proxy-converter.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProxyLine as P, parseList, convert, formatRow, isIPv6, isIPv4, validHost, validPort, EXAMPLE } from '../../src/shared/tools/proxy-converter.mjs';

const ok = (line, want, opts) => {
  const r = P(line, opts);
  assert.equal(r.ok, true, `${line} should be read, got ${JSON.stringify(r)}`);
  const { ok: _o, ...rest } = r;
  assert.deepEqual(rest, { protocol: null, username: '', password: '', ...want }, line);
};
const bad = (line, reason) => {
  const r = P(line);
  assert.equal(r.ok, false, `${line} should not be read, got ${JSON.stringify(r)}`);
  assert.equal(r.reason, reason, line);
};

test('host:port', () => {
  ok('1.2.3.4:8080', { host: '1.2.3.4', port: 8080 });
  ok('Proxy.Example.COM:3128', { host: 'proxy.example.com', port: 3128 });
  ok('localhost:80', { host: 'localhost', port: 80 });
  ok('  1.2.3.4:8080  ', { host: '1.2.3.4', port: 8080 });
});

test('host:port:user:pass', () => {
  ok('1.2.3.4:8080:alice:secret', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' });
  ok('1.2.3.4:8080:alice:', { host: '1.2.3.4', port: 8080, username: 'alice' });
  ok('1.2.3.4:8080:alice:pa:ss:word', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'pa:ss:word' });
  ok('proxy.example.com:8080:u:p', { host: 'proxy.example.com', port: 8080, username: 'u', password: 'p' });
});

test('user:pass:host:port', () => {
  ok('alice:secret:1.2.3.4:8080', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' });
  ok('alice:pa:ss:1.2.3.4:8080', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'pa:ss' });
  ok('alice:secret:proxy.example.com:3128', { host: 'proxy.example.com', port: 3128, username: 'alice', password: 'secret' });
});

test('user:pass@host:port and host:port@user:pass', () => {
  ok('alice:secret@1.2.3.4:8080', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' });
  ok('alice@1.2.3.4:8080', { host: '1.2.3.4', port: 8080, username: 'alice' });
  ok('1.2.3.4:8080@alice:secret', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' });
  ok('1.2.3.4:8080@alice', { host: '1.2.3.4', port: 8080, username: 'alice' });
});

test('a password may hold : or @', () => {
  ok('alice:p@ss@1.2.3.4:8080', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'p@ss' });
  ok('alice:p:ss@1.2.3.4:8080', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'p:ss' });
  ok('1.2.3.4:8080@alice:p@ss', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'p@ss' });
  ok('1.2.3.4:8080@alice:p:ss', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'p:ss' });
  ok('1.2.3.4:8080:alice:p@ss', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'p@ss' } );
});

test('schemes', () => {
  ok('http://1.2.3.4:8080', { protocol: 'http', host: '1.2.3.4', port: 8080 });
  ok('HTTPS://alice:s@1.2.3.4:8080/', { protocol: 'https', host: '1.2.3.4', port: 8080, username: 'alice', password: 's' });
  ok('socks4://1.2.3.4:1080', { protocol: 'socks4', host: '1.2.3.4', port: 1080 });
  ok('socks5://alice:s@1.2.3.4:1080', { protocol: 'socks5', host: '1.2.3.4', port: 1080, username: 'alice', password: 's' });
  ok('socks5h://alice:s@proxy.example.com:1080', { protocol: 'socks5h', host: 'proxy.example.com', port: 1080, username: 'alice', password: 's' });
  ok('socks5://1.2.3.4:1080:alice:s', { protocol: 'socks5', host: '1.2.3.4', port: 1080, username: 'alice', password: 's' });
  ok('socks://1.2.3.4:1080', { protocol: 'socks5', host: '1.2.3.4', port: 1080 });
  bad('ftp://1.2.3.4:21', 'scheme');
  bad('http://', 'format');
});

test('separated by tab, comma, semicolon, pipe or space', () => {
  const w = { host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' };
  ok('1.2.3.4\t8080\talice\tsecret', w);
  ok('1.2.3.4,8080,alice,secret', w);
  ok('1.2.3.4;8080;alice;secret', w);
  ok('1.2.3.4|8080|alice|secret', w);
  ok('1.2.3.4 8080 alice secret', w);
  ok('1.2.3.4   8080   alice   secret', w);
  ok('alice,secret,1.2.3.4,8080', w);
  ok('1.2.3.4 8080', { host: '1.2.3.4', port: 8080 });
  ok('1.2.3.4,8080,alice,', { host: '1.2.3.4', port: 8080, username: 'alice' });
  bad('1.2.3.4 8080 alice', 'format');
  bad('1.2.3.4 8080 a b c', 'format');
});

test('IPv6 in brackets', () => {
  ok('[::1]:8080', { host: '::1', port: 8080 });
  ok('[2001:db8::1]:8080:alice:secret', { host: '2001:db8::1', port: 8080, username: 'alice', password: 'secret' });
  ok('alice:secret:[2001:db8::1]:8080', { host: '2001:db8::1', port: 8080, username: 'alice', password: 'secret' });
  ok('alice:secret@[2001:db8::1]:8080', { host: '2001:db8::1', port: 8080, username: 'alice', password: 'secret' });
  ok('[2001:db8::1]:8080@alice:secret', { host: '2001:db8::1', port: 8080, username: 'alice', password: 'secret' });
  ok('socks5://alice:secret@[2001:db8::1]:1080', { protocol: 'socks5', host: '2001:db8::1', port: 1080, username: 'alice', password: 'secret' });
  ok('[::ffff:1.2.3.4]:80', { host: '::ffff:1.2.3.4', port: 80 });
  bad('::1:8080', 'ipv6');
  bad('2001:db8::1:8080', 'ipv6');
  bad('[::1:8080', 'format');
  bad('[zzzz::1]:8080', 'host');
  bad('[::1]:99999', 'port');
});

test('ports out of range or not numbers', () => {
  bad('1.2.3.4:0', 'port');
  bad('1.2.3.4:65536', 'port');
  bad('1.2.3.4:99999', 'port');
  bad('1.2.3.4:123456', 'port');
  bad('1.2.3.4:abc', 'port');
  bad('1.2.3.4:', 'port');
  bad('alice:secret:1.2.3.4:70000', 'port');
  bad('alice:secret@1.2.3.4:70000', 'port');
  ok('1.2.3.4:65535', { host: '1.2.3.4', port: 65535 });
  ok('1.2.3.4:1', { host: '1.2.3.4', port: 1 });
});

test('bad hosts', () => {
  bad('999.1.1.1:80', 'host');
  bad('1.2.3:80', 'host');
  bad('-bad.example.com:80', 'host');
  bad('bad_host.example.com:80', 'host');
  bad('exa mple.com:80:u:p', 'format');
  bad(':80', 'host');
});

test('lines that are not proxies', () => {
  bad('hello', 'format');
  bad('hello world', 'format');
  bad('not a proxy line', 'format');
  bad('1.2.3.4', 'format');
  bad('1.2.3.4:80:alice', 'format');
  bad('a'.repeat(700) + ':80', 'too_long');
  bad('@1.2.3.4:80', 'format');
  bad('', 'empty');
  bad('   ', 'empty');
});

test('both four-part orders fit: the clear host wins, or the line is refused', () => {
  // host.example.com:8080:other.example.com:3128 reads as host first (the common order)
  ok('a.example.com:8080:b.example.com:3128', { host: 'a.example.com', port: 8080, username: 'b.example.com', password: '3128' });
  // user:1234:host.example.com:8080 has a plain word first and a dotted host third: host last
  ok('user:1234:host.example.com:8080', { host: 'host.example.com', port: 8080, username: 'user', password: '1234' });
  bad('abc:1234:def:8080', 'ambiguous');
  bad('abc:80@def:90', 'ambiguous');
  ok('abc:80@def.example.com:90', { host: 'def.example.com', port: 90, username: 'abc', password: '80' });
});

test('quotes, trailing commas, BOM', () => {
  ok('"1.2.3.4:8080",', { host: '1.2.3.4', port: 8080 });
  ok("'1.2.3.4:8080'", { host: '1.2.3.4', port: 8080 });
  ok('\uFEFF1.2.3.4:8080', { host: '1.2.3.4', port: 8080 });
  ok('1.2.3.4:8080:alice:secret,', { host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' });
});

test('percent decoding is opt in', () => {
  ok('socks5://alice:p%40ss@1.2.3.4:1080', { protocol: 'socks5', host: '1.2.3.4', port: 1080, username: 'alice', password: 'p%40ss' });
  ok('socks5://alice:p%40ss@1.2.3.4:1080', { protocol: 'socks5', host: '1.2.3.4', port: 1080, username: 'alice', password: 'p@ss' }, { decode: true });
  ok('alice:100%@1.2.3.4:80', { host: '1.2.3.4', port: 80, username: 'alice', password: '100%' }, { decode: true });
});

test('host and port helpers', () => {
  assert.ok(isIPv4('255.255.255.255'));
  assert.ok(!isIPv4('256.1.1.1'));
  assert.ok(isIPv6('::'));
  assert.ok(isIPv6('fe80::1'));
  assert.ok(isIPv6('1:2:3:4:5:6:7:8'));
  assert.ok(!isIPv6('1:2:3:4:5:6:7:8:9'));
  assert.ok(!isIPv6('1::2::3'));
  assert.ok(validHost('a.b.c.example.com'));
  assert.ok(!validHost('example.123'));
  assert.ok(validPort(80) && !validPort(0) && !validPort(65536) && !validPort('80a'));
});

test('parseList: blank lines, comments, header, line numbers', () => {
  const text = 'host,port,username,password\n\n# note\n1.2.3.4:80\n// other note\nnope\r\n5.6.7.8:81\n';
  const r = parseList(text);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows.map((x) => x.line), [4, 7]);
  assert.deepEqual(r.errors, [{ line: 6, text: 'nope', reason: 'format' }]);
  assert.equal(r.ignored, 3);
  assert.equal(r.total, 3);
  const r2 = parseList('# note\n1.2.3.4:80', { skipComments: false });
  assert.equal(r2.errors.length, 1);
  assert.equal(r2.errors[0].line, 1);
});

test('formatRow in every text format', () => {
  const row = { protocol: 'socks5', host: '1.2.3.4', port: 1080, username: 'alice', password: 'p:w' };
  assert.equal(formatRow(row, 'hostport'), '1.2.3.4:1080');
  assert.equal(formatRow(row, 'hostportuserpass'), '1.2.3.4:1080:alice:p:w');
  assert.equal(formatRow(row, 'userpasshostport'), 'alice:p:w:1.2.3.4:1080');
  assert.equal(formatRow(row, 'userpass@hostport'), 'alice:p:w@1.2.3.4:1080');
  assert.equal(formatRow(row, 'hostport@userpass'), '1.2.3.4:1080@alice:p:w');
  assert.equal(formatRow(row, 'url'), 'socks5://alice:p:w@1.2.3.4:1080');
  assert.equal(formatRow(row, 'url', { encode: true }), 'socks5://alice:p%3Aw@1.2.3.4:1080');
  assert.equal(formatRow(row, 'tsv'), '1.2.3.4\t1080\talice\tp:w');
  assert.equal(formatRow(row, 'hostport', { prefixScheme: true }), 'socks5://1.2.3.4:1080');
  const v6 = { ...row, host: '2001:db8::1' };
  assert.equal(formatRow(v6, 'hostportuserpass'), '[2001:db8::1]:1080:alice:p:w');
  const bare = { protocol: 'http', host: '1.2.3.4', port: 80, username: '', password: '' };
  assert.equal(formatRow(bare, 'hostportuserpass'), '1.2.3.4:80');
  assert.equal(formatRow(bare, 'url'), 'http://1.2.3.4:80');
  assert.equal(formatRow({ ...bare, username: 'u' }, 'userpass@hostport'), 'u@1.2.3.4:80');
  assert.equal(formatRow({ ...bare, username: 'u' }, 'hostportuserpass'), '1.2.3.4:80:u:');
});

test('convert: the headline case, ip:port:user:pass to user:pass@ip:port', () => {
  const r = convert('1.2.3.4:8080:alice:secret\n5.6.7.8:3128:bob:hunter2', { format: 'userpass@hostport' });
  assert.equal(r.text, 'alice:secret@1.2.3.4:8080\nbob:hunter2@5.6.7.8:3128');
  assert.equal(r.counts.read, 2);
  assert.equal(r.counts.skipped, 0);
});

test('convert: round trip through every format keeps every field', () => {
  const src = 'socks5://alice:p:w@1.2.3.4:1080\nhttp://bob:x@5.6.7.8:8080\nhttps://9.9.9.9:443';
  const rows = convert(src, { format: 'json' }).rows;
  for (const f of ['url', 'tsv']) {
    const back = convert(convert(src, { format: f }).text, { format: 'json', defaultProtocol: 'http' }).rows;
    if (f === 'url') assert.deepEqual(back.map(strip), rows.map(strip));
    else assert.deepEqual(back.map((r) => [r.host, r.port, r.username, r.password]), rows.map((r) => [r.host, r.port, r.username, r.password]));
  }
  for (const f of ['hostportuserpass', 'userpass@hostport', 'hostport@userpass']) {
    const t = convert(src, { format: f, prefixScheme: true }).text;
    const back = convert(t, { format: 'json' }).rows;
    assert.deepEqual(back.map(strip), rows.map(strip), f);
  }
  const csv = convert(src, { format: 'csv' }).text;
  assert.deepEqual(convert(csv, { format: 'json' }).rows.map(strip), rows.map(strip));
});
const strip = (r) => [r.protocol, r.host, r.port, r.username, r.password];

test('convert: defaults, forced protocol, filter', () => {
  const src = 'http://1.1.1.1:80\n2.2.2.2:81\nsocks5://3.3.3.3:82';
  assert.equal(convert(src, { format: 'url' }).text, 'http://1.1.1.1:80\nhttp://2.2.2.2:81\nsocks5://3.3.3.3:82');
  assert.equal(convert(src, { format: 'url', defaultProtocol: 'socks5' }).text, 'http://1.1.1.1:80\nsocks5://2.2.2.2:81\nsocks5://3.3.3.3:82');
  assert.equal(convert(src, { format: 'url', forceProtocol: 'https' }).text, 'https://1.1.1.1:80\nhttps://2.2.2.2:81\nhttps://3.3.3.3:82');
  const f = convert(src, { format: 'hostport', filter: 'socks5' });
  assert.equal(f.text, '3.3.3.3:82');
  assert.equal(f.counts.filtered, 2);
});

test('convert: duplicates counted, removed only when asked, same host with another login kept', () => {
  const src = '1.1.1.1:80:a:b\n1.1.1.1:80:a:b\nhttp://a:b@1.1.1.1:80\n1.1.1.1:80:c:d\n1.1.1.1:80:A:b';
  const on = convert(src, { format: 'hostportuserpass', dedupe: true });
  assert.equal(on.counts.duplicates, 2);
  assert.equal(on.counts.output, 3);
  const off = convert(src, { format: 'hostportuserpass', dedupe: false });
  assert.equal(off.counts.duplicates, 2);
  assert.equal(off.counts.removed, 0);
  assert.equal(off.counts.output, 5);
});

test('convert: sort by host (numeric for IPs), port, protocol', () => {
  const src = '10.0.0.10:80\n10.0.0.9:90\nsocks5://10.0.0.2:70\nhttps://zeta.example.com:60\nalpha.example.com:50';
  assert.equal(convert(src, { format: 'hostport', sort: 'host' }).text, '10.0.0.2:70\n10.0.0.9:90\n10.0.0.10:80\nalpha.example.com:50\nzeta.example.com:60');
  assert.equal(convert(src, { format: 'hostport', sort: 'port' }).text.split('\n')[0], 'alpha.example.com:50');
  assert.equal(convert(src, { format: 'url', sort: 'protocol' }).text.split('\n')[0].startsWith('http://'), true);
});

test('convert: JSON and CSV', () => {
  const r = convert('al"ice:a,b@1.2.3.4:80', { format: 'csv' });
  assert.equal(r.text, 'protocol,host,port,username,password\r\nhttp,1.2.3.4,80,"al""ice","a,b"');
  assert.equal(r.ext, 'csv');
  const j = convert('1.2.3.4:80:u:p', { format: 'json' });
  assert.deepEqual(JSON.parse(j.text), [{ protocol: 'http', host: '1.2.3.4', port: 80, username: 'u', password: 'p' }]);
  assert.equal(j.ext, 'json');
  assert.equal(convert('', { format: 'json' }).text, '[]');
  assert.equal(convert('', { format: 'csv' }).text, 'protocol,host,port,username,password');
});

test('convert: counts and lines written without a login', () => {
  const r = convert('1.1.1.1:80\n2.2.2.2:81:u:p\nbad', { format: 'hostportuserpass' });
  assert.equal(r.text, '1.1.1.1:80\n2.2.2.2:81:u:p');
  assert.equal(r.counts.noCredentials, 1);
  assert.equal(r.counts.skipped, 1);
  assert.equal(r.errors[0].line, 3);
  assert.equal(convert('1.1.1.1:80', { format: 'hostport' }).counts.noCredentials, 0);
});

test('convert: URL credentials option', () => {
  const t = 'a:p@ss@1.2.3.4:80';
  assert.equal(convert(t, { format: 'url' }).text, 'http://a:p@ss@1.2.3.4:80');
  assert.equal(convert(t, { format: 'url', credentials: 'encode' }).text, 'http://a:p%40ss@1.2.3.4:80');
  assert.equal(convert('socks5://a:p%40ss@1.2.3.4:80', { format: 'hostportuserpass', credentials: 'decode' }).text, '1.2.3.4:80:a:p@ss');
});

test('the example reads as intended', () => {
  const r = convert(EXAMPLE, { format: 'url' });
  assert.equal(r.counts.skipped, 2);
  assert.equal(r.counts.duplicates, 1);
  assert.equal(r.counts.read, 11);
  assert.equal(r.counts.ignored, 1);
});

test('large list stays fast', () => {
  const lines = [];
  for (let i = 0; i < 100000; i++) lines.push(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}:8080:user${i}:pass${i}`);
  const t = Date.now();
  const r = convert(lines.join('\n'), { format: 'userpass@hostport', sort: 'host' });
  assert.equal(r.counts.read, 100000);
  // A budget, not a benchmark: it catches a quadratic slowdown (minutes), while a slow shared CI
  // machine running the whole suite (the Intel macOS runner took 4.7 s) still passes.
  assert.ok(Date.now() - t < 10000);
});

test('empty and odd input', () => {
  assert.equal(convert('').counts.total, 0);
  assert.equal(convert('\n\n  \n').text, '');
  assert.equal(convert(null).text, '');
  const r = convert('1.2.3.4:80\n'.repeat(3), { dedupe: true, format: 'hostport' });
  assert.equal(r.text, '1.2.3.4:80');
  assert.equal(r.counts.duplicates, 2);
});
