/**
 * Main process.
 *
 * Owns the device, the filesystem and the engine. The window owns none of
 * those: it sends a request, receives plain data, and draws it.
 */
import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCatalog } from '@cleanyourphone/catalog';
import {
  AdbClient,
  AdbNotFoundError,
  buildInventory,
  buildPlan,
  buildReport,
  currentContext,
  existingAdb,
  jsonLinesSink,
  issueUrl,
  listSnapshots,
  Logger,
  journalPath,
  ProcessTransport,
  provisionAdb,
  ProvisionError,
  readJournal,
  resolveAdbPath,
  restorePackages,
  run,
  type Inventory,
  type Plan,
  type Progress,
  type RunResult,
  type Snapshot,
} from '@cleanyourphone/core';
import {
  IPC,
  type ConnectionState,
  type ProblemReport,
  type RunRequest,
  type UndoRequest,
  type UndoResult,
} from '../shared/ipc.ts';

/**
 * `__dirname` exists because the main process always runs as the bundled
 * CommonJS file. It is declared rather than imported so the TypeScript source
 * stays honest about where the value comes from.
 */
declare const __dirname: string | undefined;

/**
 * The application root — the directory holding our package.json.
 *
 * Derived from the bundle's own location (`<app>/dist`) rather than from
 * `app.getAppPath()`. getAppPath follows however Electron was launched: given
 * a script path it returns that script's directory, so running
 * `electron test/smoke-main.js` resolved every path under `test/` and the
 * window loaded nothing at all. The bundle's location is correct in
 * development, from an unpacked build, and from inside an asar archive.
 */
function appRoot(): string {
  if (typeof __dirname === 'string') return join(__dirname, '..');
  return app.getAppPath();
}

/**
 * The package catalogue's data directory. Shipped beside the application as a
 * resource rather than inside the bundle, so it stays readable and auditable
 * in an installed copy.
 */
function catalogDataDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'catalog-data')
    : join(appRoot(), '..', '..', 'packages', 'catalog', 'data');
}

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

/** Where we keep the copy of adb we fetch from Google on first run. */
function toolsDir(): string {
  return join(app.getPath('userData'), 'tools');
}

/**
 * The adb this run will use, resolved once and reused.
 *
 * Order matters: an explicit override always wins, then the copy we fetched
 * ourselves (a known, pinned version), then any adb already on the machine
 * (so we do not download sixteen megabytes onto a computer that has one), and
 * only then do we fetch it. The owner never installs anything by hand in any
 * of those branches.
 */
let adbPathPromise: Promise<string> | undefined;

let activeWindow: BrowserWindow | null = null;

function resolveAdb(): Promise<string> {
  const window = activeWindow;
  adbPathPromise ??= (async () => {
    const override = process.env['CLEANYOURPHONE_ADB'];
    if (override && existsSync(override)) return override;

    const ours = existingAdb(toolsDir());
    if (ours) return ours;

    try {
      return resolveAdbPath(currentContext());
    } catch {
      // Nothing on this machine. Fetch it, telling the window what is going on
      // because this is the one step that can take a noticeable moment.
      return provisionAdb({
        dir: toolsDir(),
        logger,
        onProgress: (progress) => {
          if (window && !window.isDestroyed()) {
            window.webContents.send(IPC.progress, {
              phase: 'preparing',
              done: 0,
              total: 1,
              message: progress.message,
            });
          }
        },
      });
    }
  })();
  return adbPathPromise;
}

/** Caches the inventory per device, so switching screens does not re-read the phone. */
const inventories = new Map<string, Inventory>();

/** An adb client for a device, provisioning adb first if this is the first run. */
async function clientFor(serial?: string): Promise<AdbClient> {
  return clientWith(await resolveAdb(), serial);
}

function clientWith(adbPath: string, serial?: string): AdbClient {
  return new AdbClient(
    new ProcessTransport(serial === undefined ? { adbPath, logger } : { adbPath, serial, logger }),
    logger,
  );
}

async function connect(): Promise<ConnectionState> {
  let client: AdbClient;
  try {
    client = await clientFor();
  } catch (error) {
    if (error instanceof AdbNotFoundError || error instanceof ProvisionError) {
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

  const inventory = await buildInventory(await clientFor(chosen.serial), { logger });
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
  const fresh = await buildInventory(await clientFor(serial), { logger });
  inventories.set(serial, fresh);
  return fresh;
}

async function loadPlan(serial: string, includeUnknown: boolean): Promise<Plan> {
  return buildPlan({
    inventory: await inventoryFor(serial),
    catalog: loadCatalog(catalogDataDir()),
    includeUnknown,
  });
}

async function performRun(request: RunRequest, window: BrowserWindow | null): Promise<RunResult> {
  const inventory = await inventoryFor(request.serial);
  const result = await run({
    client: await clientFor(request.serial),
    inventory,
    catalog: loadCatalog(catalogDataDir()),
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

  const client = await clientFor(request.serial);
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

/** Where this project lives, for the pre-filled issue link. */
const REPOSITORY = 'unusdon/cleanyourphone';

/**
 * Builds a problem report for a run and puts it on the clipboard.
 *
 * Someone whose phone misbehaves will usually not write a bug report from
 * memory; they will give up. This makes the useful thing a single click.
 */
async function reportProblem(runId?: string): Promise<ProblemReport> {
  const snapshots = listSnapshots(stateDir());
  const target = runId ? snapshots.find((s) => s.runId === runId) : snapshots[0];
  const chosen = target?.runId ?? runId;

  const events = chosen ? readJournal(journalPath(stateDir(), chosen)) : [];
  const labels = new Map<string, string>();
  for (const [id, entry] of loadCatalog(catalogDataDir()).entries) labels.set(id, entry.label);

  const report = buildReport({
    events,
    snapshot: target,
    appVersion: appVersion(),
    hostPlatform: process.platform,
    labels,
  });

  let copied = true;
  try {
    clipboard.writeText(report.markdown);
  } catch {
    // A clipboard that refuses must not lose the report: the window still
    // receives the text and can show it.
    copied = false;
  }

  logger.info('report.built', 'problem report prepared', {
    runId: chosen ?? null,
    events: events.length,
    copied,
  });

  return { markdown: report.markdown, url: issueUrl(REPOSITORY, report), copied };
}

function registerHandlers(getWindow: () => BrowserWindow | null): void {
  activeWindow = getWindow();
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

  ipcMain.handle(IPC.reportProblem, async (_event, runId?: string) => reportProblem(runId));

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
      readFileSync(join(appRoot(), 'package.json'), 'utf8'),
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
      preload: join(appRoot(), 'dist', 'preload', 'preload.cjs'),
      // The window renders only our own local files and needs no platform
      // access whatsoever, so it gets none.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.once('ready-to-show', () => window.show());
  activeWindow = window;

  // Nothing in this application should ever navigate anywhere, and any link the
  // interface offers belongs in the owner's own browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  void window.loadFile(join(appRoot(), 'dist', 'renderer', 'index.html'));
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
