/**
 * Main process.
 *
 * Owns the device, the filesystem and the engine. The window owns none of
 * those: it sends a request, receives plain data, and draws it.
 */
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '@cleanyourphone/catalog';
import {
  AdbClient,
  AdbNotFoundError,
  buildInventory,
  buildPlan,
  currentContext,
  jsonLinesSink,
  listSnapshots,
  Logger,
  ProcessTransport,
  resolveAdbPath,
  restorePackages,
  run,
  type Inventory,
  type Plan,
  type Progress,
  type RunResult,
  type Snapshot,
} from '@cleanyourphone/core';
import { IPC, type ConnectionState, type RunRequest, type UndoRequest, type UndoResult } from '../shared/ipc.ts';

const here = dirname(fileURLToPath(import.meta.url));

/** Where journals, restore points and logs live. */
function stateDir(): string {
  const override = process.env['CLEANYOURPHONE_STATE_DIR'];
  return override ?? join(app.getPath('userData'), 'state');
}

function buildLogger(): Logger {
  const dir = join(stateDir(), 'logs');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
  return new Logger({
    level: 'info',
    sink: jsonLinesSink((line) => {
      try {
        appendFileSync(path, line, 'utf8');
      } catch {
        // Losing a log line must never take the application down with it.
      }
    }),
  });
}

const logger = buildLogger();

/**
 * adb we ship ourselves, so an owner installs nothing. In a packaged build this
 * sits beside the application resources; in development it is absent and the
 * engine falls back to a system copy.
 */
function bundledAdbDir(): string | undefined {
  const packaged = join(process.resourcesPath ?? '', 'platform-tools');
  const local = join(here, '..', '..', 'vendor', 'platform-tools');
  return app.isPackaged ? packaged : local;
}

/** Caches the inventory per device, so switching screens does not re-read the phone. */
const inventories = new Map<string, Inventory>();

function clientFor(serial?: string): AdbClient {
  const adbPath = resolveAdbPath({ ...currentContext(), bundledDir: bundledAdbDir() });
  return new AdbClient(
    new ProcessTransport(serial === undefined ? { adbPath, logger } : { adbPath, serial, logger }),
    logger,
  );
}

async function connect(): Promise<ConnectionState> {
  let client: AdbClient;
  try {
    client = clientFor();
  } catch (error) {
    if (error instanceof AdbNotFoundError) {
      return { kind: 'problem', problem: { kind: 'no-adb', message: error.message } };
    }
    throw error;
  }

  let devices;
  try {
    devices = await client.devices();
  } catch (error) {
    return {
      kind: 'problem',
      problem: { kind: 'failed', message: error instanceof Error ? error.message : String(error) },
    };
  }

  if (devices.length === 0) return { kind: 'problem', problem: { kind: 'no-phone' } };

  const ready = devices.filter((device) => device.state === 'device');

  if (ready.length === 0) {
    const unauthorized = devices.find((device) => device.state === 'unauthorized');
    if (unauthorized) {
      return {
        kind: 'problem',
        problem: { kind: 'needs-permission', serial: unauthorized.serial },
      };
    }
    const first = devices[0];
    return {
      kind: 'problem',
      problem: {
        kind: 'not-ready',
        serial: first?.serial ?? 'unknown',
        state: first?.state ?? 'unknown',
      },
    };
  }

  if (ready.length > 1) {
    return {
      kind: 'problem',
      problem: {
        kind: 'several-phones',
        phones: ready.map((device) => ({ serial: device.serial, model: device.model ?? device.serial })),
      },
    };
  }

  const chosen = ready[0];
  if (!chosen) return { kind: 'problem', problem: { kind: 'no-phone' } };

  const inventory = await buildInventory(clientFor(chosen.serial), { logger });
  inventories.set(chosen.serial, inventory);

  return {
    kind: 'connected',
    phone: {
      serial: chosen.serial,
      manufacturer: inventory.props.manufacturer,
      model: inventory.props.model,
      androidRelease: inventory.props.androidRelease,
      sdk: inventory.props.sdk,
      oem: inventory.oem,
    },
  };
}

/** Re-reads the device when we have no cached picture of it. */
async function inventoryFor(serial: string): Promise<Inventory> {
  const cached = inventories.get(serial);
  if (cached) return cached;
  const fresh = await buildInventory(clientFor(serial), { logger });
  inventories.set(serial, fresh);
  return fresh;
}

async function loadPlan(serial: string, includeUnknown: boolean): Promise<Plan> {
  return buildPlan({ inventory: await inventoryFor(serial), catalog: loadCatalog(), includeUnknown });
}

async function performRun(request: RunRequest, window: BrowserWindow | null): Promise<RunResult> {
  const inventory = await inventoryFor(request.serial);
  const result = await run({
    client: clientFor(request.serial),
    inventory,
    catalog: loadCatalog(),
    selection: request.packageIds,
    stateDir: stateDir(),
    serial: request.serial,
    // The window can only ever ask for what it was shown, and everything it is
    // shown has already been through the guard. The tier ceiling here is a
    // second limit, not the only one.
    allowTier: 'expert',
    dryRun: request.dryRun,
    logger,
    onProgress: (progress: Progress) => {
      if (window && !window.isDestroyed()) window.webContents.send(IPC.progress, progress);
    },
  });

  // The device has changed, so the cached picture of it is now wrong.
  inventories.delete(request.serial);
  return result;
}

async function performUndo(request: UndoRequest): Promise<UndoResult> {
  const snapshots = listSnapshots(stateDir());
  const target = request.runId
    ? snapshots.find((snapshot) => snapshot.runId === request.runId)
    : snapshots[0];

  if (!target) {
    return { restored: [], failed: [], alreadyComplete: true };
  }

  const client = clientFor(request.serial);
  const inventory = await buildInventory(client, { logger, user: target.user });
  inventories.set(request.serial, inventory);

  const installed = new Set(
    [...inventory.packages.values()].filter((facts) => facts.installed).map((facts) => facts.id),
  );
  const missing = target.installed.filter((id) => !installed.has(id));

  if (missing.length === 0) return { restored: [], failed: [], alreadyComplete: true };

  const outcome = await restorePackages({
    client,
    user: target.user,
    packages: missing,
    logger,
  });

  inventories.delete(request.serial);
  return { ...outcome, alreadyComplete: false };
}

function registerHandlers(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(IPC.connect, async (): Promise<ConnectionState> => {
    try {
      return await connect();
    } catch (error) {
      logger.error('ipc.connect', 'connecting failed', {
        message: error instanceof Error ? error.message : String(error),
      });
      return {
        kind: 'problem',
        problem: { kind: 'failed', message: error instanceof Error ? error.message : String(error) },
      };
    }
  });

  ipcMain.handle(IPC.loadPlan, async (_event, serial: string, includeUnknown: boolean) =>
    loadPlan(serial, includeUnknown),
  );

  ipcMain.handle(IPC.run, async (_event, request: RunRequest) => performRun(request, getWindow()));

  ipcMain.handle(IPC.undo, async (_event, request: UndoRequest) => performUndo(request));

  ipcMain.handle(IPC.listRestorePoints, async (): Promise<Snapshot[]> => listSnapshots(stateDir()));

  ipcMain.handle(IPC.appVersion, async (): Promise<string> => appVersion());
}

/**
 * Our own version.
 *
 * `app.getVersion()` reports Electron's version when the application is run
 * from a directory rather than a packaged bundle, which would show a developer
 * a number that has nothing to do with this project.
 */
function appVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(here, '..', '..', 'package.json'), 'utf8'),
    ) as { version?: string };
    if (manifest.version) return manifest.version;
  } catch {
    // Fall through to whatever Electron believes.
  }
  return app.getVersion();
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 720,
    minHeight: 560,
    title: 'Clean Your Phone',
    backgroundColor: '#11131a',
    show: false,
    webPreferences: {
      preload: join(here, '..', 'preload', 'preload.cjs'),
      // The window renders only our own local files and needs no platform
      // access whatsoever, so it gets none.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.once('ready-to-show', () => window.show());

  // Nothing in this application should ever navigate anywhere, and any link the
  // interface offers belongs in the owner's own browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  void window.loadFile(join(here, '..', 'renderer', 'index.html'));
  return window;
}

// One instance only: two copies issuing adb commands to the same phone at the
// same time is a recipe for a half-applied run.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let window: BrowserWindow | null = null;

  app.on('second-instance', () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  void app.whenReady().then(() => {
    registerHandlers(() => window);
    window = createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) window = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
