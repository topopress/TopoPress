import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// Keep a stable loopback port so localStorage (e.g. saved Company Logo) persists across launches.
// Falls back to an OS-assigned ephemeral port if 47832 is already in use.
const PREFERRED_PORT = 47832;

let mainWindow = null;
let embeddedServer = null;
let appOrigin = null;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

function buildApplicationMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Reload Map Workspace',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function startEmbeddedBackend() {
  process.env.TOPOPRESS_EMBEDDED = '1';
  process.env.NODE_ENV = 'production';

  const appPath = app.getAppPath();
  const distDir = path.join(appPath, 'dist');
  const { startServer } = await import('../dist-electron/server.mjs');

  try {
    return await startServer({
      host: '127.0.0.1',
      port: PREFERRED_PORT,
      distDir,
      production: true,
    });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'EADDRINUSE') {
      return await startServer({
        host: '127.0.0.1',
        port: 0,
        distDir,
        production: true,
      });
    }
    throw err;
  }
}

function isAllowedExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function createMainWindow(serverUrl) {
  appOrigin = new URL(serverUrl).origin;
  const iconPath = path.join(app.getAppPath(), 'electron', 'resources', 'icon.png');

  const win = new BrowserWindow({
    title: 'TopoPress',
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#f8f6f1',
    autoHideMenuBar: true,
    show: false,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url);
      if (target.origin === appOrigin || target.protocol === 'blob:') {
        return;
      }
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        shell.openExternal(url).catch(() => {});
      }
    } catch {
      event.preventDefault();
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  mainWindow = win;
  await win.loadURL(serverUrl);
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  buildApplicationMenu();
  try {
    const started = await startEmbeddedBackend();
    embeddedServer = started.server;
    await createMainWindow(started.url);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox(
      'TopoPress Startup Error',
      `TopoPress could not start its local map server.\n\n${message}`
    );
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (embeddedServer) {
    try {
      embeddedServer.close();
    } catch {
      // Ignore shutdown error
    }
    embeddedServer = null;
  }
});
