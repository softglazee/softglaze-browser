'use strict';
// The one door to the Team Hub tables. The service writes plain SQL (times are epoch milliseconds), so
// it needs only four calls: all, get, run and insert. fromPrisma() adapts the app's Prisma client;
// fromNodeSqlite() adapts node:sqlite so the tests run the real migration and the real queries.

function plain(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = typeof v === 'bigint' ? Number(v) : v;
  return out;
}

function makeAdapter(exec) {
  return {
    async all(sql, params = []) { return (await exec.query(sql, params)).map(plain); },
    async get(sql, params = []) { return (await exec.query(sql, params)).map(plain)[0] || null; },
    async run(sql, params = []) { return exec.run(sql, params); },
    // INSERT ... RETURNING "id": the new row id without relying on one connection holding last_insert_rowid.
    async insert(sql, params = []) {
      const rows = await exec.query(`${sql} RETURNING "id"`, params);
      return Number(rows[0].id);
    }
  };
}

function fromPrisma(getPrisma) {
  const over = (client) => makeAdapter({
    query: (sql, params) => client.$queryRawUnsafe(sql, ...params),
    run: (sql, params) => client.$executeRawUnsafe(sql, ...params)
  });
  return {
    ...over({ $queryRawUnsafe: (...a) => getPrisma().$queryRawUnsafe(...a), $executeRawUnsafe: (...a) => getPrisma().$executeRawUnsafe(...a) }),
    // A write that touches several tables: all or nothing.
    async tx(fn) { return getPrisma().$transaction(async (client) => fn(over(client))); }
  };
}

function fromNodeSqlite(database) {
  const prep = (sql) => database.prepare(sql);
  const adapter = makeAdapter({
    query: (sql, params) => prep(sql).all(...params),
    run: (sql, params) => Number(prep(sql).run(...params).changes)
  });
  return {
    ...adapter,
    async tx(fn) {
      database.exec('BEGIN');
      try { const r = await fn(adapter); database.exec('COMMIT'); return r; } catch (e) { database.exec('ROLLBACK'); throw e; }
    }
  };
}

// A millisecond clock that never repeats a value, so "newer than the last time I read" is exact even
// when two writes land in the same millisecond.
function createClock(source = () => Date.now()) {
  let last = 0;
  return () => { const t = Number(source()); last = t > last ? t : last + 1; return last; };
}

module.exports = { fromPrisma, fromNodeSqlite, createClock };
