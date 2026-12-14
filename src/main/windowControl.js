'use strict';
// Moving, minimising and raising another process's top-level window by process id (Windows only).
// Chromium profiles are driven over CDP instead (browserEngine.js); this is what Firefox profiles have,
// and the step that lets a raised Chromium window really come to the front: Windows only lets a process
// take the foreground when it was started by, or was handed the foreground by, the process that has it
// (the switcher window the user just clicked in), and this helper is started from that process.
const { spawn } = require('node:child_process');

const SW_MINIMIZE = 6;
const SW_RESTORE = 9;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;

const CSHARP = [
  'using System; using System.Runtime.InteropServices;',
  'public static class SgWin {',
  '  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
  '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);',
  '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
  '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
  '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);',
  '}'
].join('\n');

// Taskbar grouping: a window's System.AppUserModel.ID decides which taskbar button it belongs to. Set to
// the same value on several windows from outside (verified with two Chrome windows: two buttons became one
// button with two windows), it groups them. The same id for every profile window is APP_ID.
const APP_ID = 'SoftGlaze.Profiles';
const CSHARP_PROP = [
  'using System; using System.Runtime.InteropServices;',
  'public static class SgProp {',
  '  [StructLayout(LayoutKind.Sequential, Pack = 4)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }',
  '  [StructLayout(LayoutKind.Explicit)] public struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }',
  '  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  '  public interface IPropertyStore { int GetCount(out uint c); int GetAt(uint i, out PROPERTYKEY k); int GetValue(ref PROPERTYKEY k, out PROPVARIANT v); int SetValue(ref PROPERTYKEY k, ref PROPVARIANT v); int Commit(); }',
  '  [DllImport("shell32.dll")] public static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, out IPropertyStore ps);',
  '  [DllImport("ole32.dll")] public static extern int PropVariantClear(ref PROPVARIANT v);',
  '  public static bool SetAppId(IntPtr hwnd, string id) {',
  '    Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"); IPropertyStore ps;',
  '    if (SHGetPropertyStoreForWindow(hwnd, ref iid, out ps) != 0) return false;',
  '    PROPERTYKEY k = new PROPERTYKEY(); k.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"); k.pid = 5;',
  '    PROPVARIANT v = new PROPVARIANT(); v.vt = 31; v.p = Marshal.StringToCoTaskMemUni(id);',
  '    int hr = ps.SetValue(ref k, ref v); PropVariantClear(ref v);',
  '    return hr == 0 && ps.Commit() == 0;',
  '  }',
  '}'
].join('\n');

// ops: [{ pid, action: 'focus' | 'minimize' | 'restore' | 'move' | 'group', rect?: { x, y, width, height } }] in
// physical pixels. waitMs: how long to wait for a window that has not opened yet (a browser that was
// just started). Returns the PowerShell source (pure, so the tests can read it).
function buildScript(ops, { waitMs = 0 } = {}) {
  const needsProp = (Array.isArray(ops) ? ops : []).some((o) => o && o.action === 'group');
  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `Add-Type -TypeDefinition @"\n${CSHARP}\n"@`,
    ...(needsProp ? [`Add-Type -TypeDefinition @"\n${CSHARP_PROP}\n"@`] : []),
    '[void][SgWin]::SetProcessDPIAware()',
    'function Get-SgHandle($procId) {',
    '  $p = [Diagnostics.Process]::GetProcessById($procId)',
    '  if (-not $p) { return [IntPtr]::Zero }',
    `  for ($i = 0; $i -lt ${Math.max(0, Math.ceil(waitMs / 250))} -and $p.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 250; $p.Refresh() }`,
    '  return $p.MainWindowHandle',
    '}'
  ];
  for (const op of Array.isArray(ops) ? ops : []) {
    const pid = Number.parseInt(op && op.pid, 10);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    lines.push(`$h = Get-SgHandle ${pid}`, 'if ($h -ne [IntPtr]::Zero) {');
    if (op.action === 'minimize') lines.push(`  [void][SgWin]::ShowWindow($h, ${SW_MINIMIZE})`);
    else if (op.action === 'restore') lines.push(`  [void][SgWin]::ShowWindow($h, ${SW_RESTORE})`);
    else if (op.action === 'focus') lines.push(`  if ([SgWin]::IsIconic($h)) { [void][SgWin]::ShowWindow($h, ${SW_RESTORE}) }`, '  [void][SgWin]::BringWindowToTop($h)', '  [void][SgWin]::SetForegroundWindow($h)');
    else if (op.action === 'group') lines.push(`  [void][SgProp]::SetAppId($h, '${APP_ID}')`);
    else if (op.action === 'move' && op.rect) {
      const r = op.rect;
      const n = (v) => Math.round(Number(v));
      if ([r.x, r.y, r.width, r.height].every((v) => Number.isFinite(Number(v)))) {
        lines.push(`  if ([SgWin]::IsIconic($h)) { [void][SgWin]::ShowWindow($h, ${SW_RESTORE}) }`,
          `  [void][SgWin]::SetWindowPos($h, [IntPtr]::Zero, ${n(r.x)}, ${n(r.y)}, ${n(r.width)}, ${n(r.height)}, ${SWP_NOZORDER | SWP_NOACTIVATE})`);
      }
    }
    lines.push('}');
  }
  return lines.join('\n');
}

// Runs the operations; resolves { ok } and never rejects (a window that cannot be moved is not an error
// the user can act on). Does nothing off Windows.
function run(ops, opts = {}) {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, unsupported: true });
  const script = buildScript(ops, opts);
  if (!/\$h = Get-SgHandle/.test(script)) return Promise.resolve({ ok: true, empty: true });
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' });
    } catch (e) { resolve({ ok: false }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } resolve({ ok: false, timeout: true }); }, 30000 + (opts.waitMs || 0));
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ ok: code === 0 }); });
  });
}

module.exports = { buildScript, run, APP_ID, SW_MINIMIZE, SW_RESTORE };
