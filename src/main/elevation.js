'use strict';
// Is the app running as administrator? Windows only. Its profile browsers then run with administrator rights too
// (they are started with --do-not-de-elevate), so the app says so once it is on screen. Asked by the window after it
// shows, never at start: one hidden, asynchronous run of Windows' own whoami.
const path = require('node:path');

// The process's mandatory integrity level: High or System means elevated. The SIDs are the same in every Windows language.
const ELEVATED_SID = /S-1-16-(12288|16384)(?!\d)/;

function createElevationCheck({ platform = process.platform, execFile, env = process.env } = {}) {
  let answer = null; // one run per start of the app
  return function isElevated() {
    if (platform !== 'win32') return Promise.resolve(false);
    if (!answer) {
      answer = new Promise((resolve) => {
        const run = execFile || require('node:child_process').execFile;
        const exe = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'); // never one found on PATH
        try {
          // A check that fails says nothing: no notice is better than a wrong one.
          run(exe, ['/groups'], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, stdout) => resolve(!err && ELEVATED_SID.test(String(stdout || ''))));
        } catch (_) { resolve(false); }
      });
    }
    return answer;
  };
}

module.exports = { createElevationCheck };
