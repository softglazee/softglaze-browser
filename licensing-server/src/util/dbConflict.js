'use strict';
// Two requests changing the same rows at once. MariaDB 11.6+ (live runs 11.8) has innodb_snapshot_isolation on, so the
// second transaction fails with error 1020 "Record has changed since last read" instead of waiting; a deadlock or lock
// timeout can come too, and two inserts of one row with a fixed id end in P2002. All of them roll the transaction back
// whole, so running it again is safe: it then reads what the first one wrote.
const isWriteConflict = (e) => Boolean(e) && (e.code === 'P2002' || e.code === 'P2034' || e.code === 'GRANT_CHANGED' || /code: (1020|1205|1213)\b/.test(String(e.message || '')));

async function retryOnConflict(run, attempts = 5) {
  for (let i = 1; ; i += 1) {
    try { return await run(); } catch (e) {
      if (i >= attempts || !isWriteConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 10 * i + Math.floor(Math.random() * 20)));
    }
  }
}

module.exports = { isWriteConflict, retryOnConflict };
