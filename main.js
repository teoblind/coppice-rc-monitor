const { app, BrowserWindow, screen, Menu, Tray, nativeImage, shell, session, systemPreferences, Notification } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const os = require('os');

// Launch command that runs inside Terminal in the worktree cwd. Override via
// COPPICE_RC_LAUNCH_CMD env if your default invocation needs flags.
const LAUNCH_CMD = process.env.COPPICE_RC_LAUNCH_CMD || 'claude';

// REQUIRED. Point this at your own RC presence dashboard URL (see README + API.md).
// e.g. COPPICE_RC_DASHBOARD_URL='https://your-host/api/v1/rc-presence/dashboard?key=YOUR_KEY'
const DASHBOARD_URL = process.env.COPPICE_RC_DASHBOARD_URL || '';
if (!DASHBOARD_URL) {
  console.error('[coppice-rc-monitor] COPPICE_RC_DASHBOARD_URL is not set. See README for setup.');
}

let mainWindow = null;
let tray = null;

function createWindow() {
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  const w = 900;
  const h = 780;

  mainWindow = new BrowserWindow({
    width: w,
    height: h,
    x: sw - w - 24,
    y: sh - h - 24,
    title: 'RC Monitor',
    alwaysOnTop: true,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 },
    backgroundColor: '#f7f7f4',
    resizable: true,
    skipTaskbar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(DASHBOARD_URL);

  // Intercept coppice-rc:// link clicks inside the embedded dashboard so they
  // route through our protocol handler instead of erroring as a navigation.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('coppice-rc://')) {
      event.preventDefault();
      handleCoppiceRcUrl(url);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('coppice-rc://')) {
      handleCoppiceRcUrl(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.webContents.on('dom-ready', () => {
    mainWindow.webContents.insertCSS(`
      body { padding-top: 28px !important; }
      body::before {
        content: '';
        position: fixed;
        top: 0; left: 0; right: 0;
        height: 28px;
        background: rgba(247, 247, 244, 0.85);
        backdrop-filter: blur(10px);
        -webkit-app-region: drag;
        z-index: 9999;
        border-bottom: 1px solid #e8e6e1;
      }
      a, button, input, select, .toggle { -webkit-app-region: no-drag; }
    `);
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'Escape') {
      mainWindow.hide();
      event.preventDefault();
    }
    if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
      mainWindow.webContents.reload();
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

function buildTray() {
  const img = nativeImage.createFromBuffer(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAH0lEQVQ4T2NkYGD4z0AEYBxVSF6K6SFfh1B6pAYCABS2A7yQv2tpAAAAAElFTkSuQmCC',
    'base64'
  ));
  tray = new Tray(img.resize({ width: 16, height: 16 }));
  tray.setToolTip('Coppice RC Monitor');
  const menu = Menu.buildFromTemplate([
    { label: 'Show / Hide', click: () => {
      if (!mainWindow) return createWindow();
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    }},
    { label: 'Reload', click: () => mainWindow?.webContents.reload() },
    { label: 'Open in Browser', click: () => shell.openExternal(DASHBOARD_URL) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => {
    if (!mainWindow) return createWindow();
    mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
  });
}

app.whenReady().then(async () => {
  // Allow the page (rc-presence dashboard) to use the mic for voice-to-RC.
  // Without this, navigator.mediaDevices.getUserMedia({audio:true}) silently
  // fails inside the BrowserWindow because Electron blocks media by default.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media' || permission === 'microphone' || permission === 'audioCapture') {
      return callback(true);
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media' || permission === 'microphone' || permission === 'audioCapture';
  });
  // macOS additionally requires a TCC prompt the first time getUserMedia fires.
  // Pre-request so the OS sheet appears at app launch instead of mid-click.
  if (process.platform === 'darwin' && systemPreferences?.askForMediaAccess) {
    try { await systemPreferences.askForMediaAccess('microphone'); } catch {}
  }

  createWindow();
  buildTray();
  if (process.platform === 'darwin') app.dock?.hide();
  startNotificationPolling();
});

app.on('window-all-closed', (e) => { e.preventDefault(); });
app.on('activate', () => { if (!mainWindow) createWindow(); });

const POLL_INTERVAL_MS = 15000;
let lastBatSignalActive = false;
let primedNotificationState = false;
let notifiedMessageIds = new Set();
let pollTimer = null;

function getApiBase() {
  try {
    const u = new URL(DASHBOARD_URL);
    const key = u.searchParams.get('key') || '';
    const base = `${u.protocol}//${u.host}${u.pathname.replace(/\/dashboard\/?$/, '')}`;
    return { base, key };
  } catch {
    return { base: '', key: '' };
  }
}

function showNotification(opts) {
  if (!Notification.isSupported()) return;
  try {
    const n = new Notification(opts);
    n.on('click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
    n.show();
  } catch (e) {
    console.error('notification failed:', e.message);
  }
}

async function pollRcEvents() {
  const { base, key } = getApiBase();
  try {
    const [listRes, msgRes] = await Promise.all([
      fetch(`${base}/list?staleSeconds=600`, { headers: { 'x-office-key': key } }),
      fetch(`${base}/messages`, { headers: { 'x-office-key': key } }),
    ]);
    let batSignalActive = lastBatSignalActive;
    let coppiceNames = '';
    if (listRes && listRes.ok) {
      const data = await listRes.json();
      const rcs = data.rcs || [];
      const activeCoppice = rcs.filter(r => r.coppiceActive && (r.coppiceAgeSeconds == null || r.coppiceAgeSeconds < 600));
      batSignalActive = activeCoppice.length >= 2;
      coppiceNames = activeCoppice.map(c => c.displayName || c.slug || (c.rcId || '').slice(0, 8)).join(', ');
    }
    let newPending = [];
    if (msgRes && msgRes.ok) {
      const data = await msgRes.json();
      const messages = data.messages || [];
      const pending = messages.filter(m => m.status === 'pending');
      newPending = pending.filter(m => !notifiedMessageIds.has(m.id));
    }
    if (!primedNotificationState) {
      lastBatSignalActive = batSignalActive;
      for (const m of newPending) notifiedMessageIds.add(m.id);
      primedNotificationState = true;
      return;
    }
    if (batSignalActive && !lastBatSignalActive) {
      showNotification({
        title: 'BAT SIGNAL: multiple RCs editing Coppice',
        body: `${coppiceNames}. Coordinate before pushing.`,
        urgency: 'critical',
      });
    }
    lastBatSignalActive = batSignalActive;
    for (const m of newPending) {
      const from = m.fromSlug || '?';
      const to = m.toSlug || m.toRcId || '?';
      showNotification({
        title: `RC message: ${from} -> ${to}`,
        body: (m.body || '').slice(0, 140),
      });
      notifiedMessageIds.add(m.id);
    }
    if (notifiedMessageIds.size > 200) {
      notifiedMessageIds = new Set(Array.from(notifiedMessageIds).slice(-100));
    }
  } catch (e) {
    // Silent fail. Don't spam logs if VPS is down or network is flaky.
  }
}

function startNotificationPolling() {
  if (!Notification.isSupported()) {
    console.warn('Native notifications not supported on this platform; skipping polling.');
    return;
  }
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(pollRcEvents, POLL_INTERVAL_MS);
  setTimeout(pollRcEvents, 3000);
}

// ─── coppice-rc:// custom protocol ───────────────────────────────────────────
// Dashboard links of the form coppice-rc://open?slug=X&cwd=ABSOLUTE_PATH route
// here. We open Terminal at the worktree and run the user's launch command.
// Single-instance lock so only ONE running instance handles the URL.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    // On non-mac platforms, protocol URLs arrive as argv. Find any coppice-rc:// arg.
    const url = (argv || []).find(a => typeof a === 'string' && a.startsWith('coppice-rc://'));
    if (url) handleCoppiceRcUrl(url);
  });
}

app.setAsDefaultProtocolClient('coppice-rc');
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleCoppiceRcUrl(url);
});

function handleCoppiceRcUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'open') return;
    const slug = u.searchParams.get('slug') || '';
    let cwd = u.searchParams.get('cwd') || '';
    if (!cwd) return;
    // Expand $HOME / ~ in the cwd to the actual home dir.
    cwd = cwd.replace(/^\$HOME\b/, os.homedir()).replace(/^~\b/, os.homedir());
    openRcInTerminal(cwd, slug);
  } catch (e) {
    console.error('coppice-rc URL parse failed:', e.message);
  }
}

function openRcInTerminal(cwd, slug) {
  // Build the command Terminal.app should run: cd into the worktree then exec
  // the launch command. Use single-quoted escaping so paths with spaces work.
  const escCwd = cwd.replace(/'/g, `'\\''`);
  const escCmd = LAUNCH_CMD.replace(/'/g, `'\\''`);
  const inner = `cd '${escCwd}' && ${escCmd}`;
  // Escape for AppleScript double-quoted string: backslash + double-quote.
  const asEsc = inner.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const tabTitle = slug ? `RC ${slug}` : 'RC';
  // Open a new Terminal tab and run the command. Bring Terminal to front so
  // the user lands directly in the new claude session.
  const script = [
    'tell application "Terminal"',
    '  activate',
    `  set newTab to do script "${asEsc}"`,
    `  try`,
    `    set custom title of newTab to "${tabTitle}"`,
    `  end try`,
    'end tell',
  ].join('\n');
  spawn('osascript', ['-e', script], { detached: true, stdio: 'ignore' }).unref();
}
