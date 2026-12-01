#!/usr/bin/env node
/**
 * Command line interface.
 *
 * The desktop app is the path for someone with no experience. This exists for
 * people who prefer a terminal, for scripting a fleet of devices, and because
 * it is the honest way to expose exactly what the engine will do before it
 * does it.
 */
import { mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCatalog } from '@cleanyourphone/catalog';
import {
  AdbClient,
  AdbNotFoundError,
  buildInventory,
  buildPlan,
  findUnfinishedRuns,
  jsonLinesSink,
  listSnapshots,
  Logger,
  ProcessTransport,
  readSnapshot,
  resolveAdbPath,
  restorePackages,
  run,
  type Plan,
  type Progress,
} from '@cleanyourphone/core';
import { parseArgs, USAGE, UsageError, type Args } from './args.ts';
import { renderPlan } from './render.ts';
import { selectUpToTier } from './select.ts';
import { defaultStateDir } from './state-dir.ts';

function write(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function writeError(line: string): void {
  process.stderr.write(`${line}\n`);
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  process.stdout.write(`${question} [y/N] `);
  const answer = await new Promise<string>((resolve) => {
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (chunk) => resolve(String(chunk).trim().toLowerCase()));
  });
  return answer === 'y' || answer === 'yes';
}

function buildLogger(args: Args, stateDir: string): Logger {
  mkdirSync(join(stateDir, 'logs'), { recursive: true });
  const logPath = join(stateDir, 'logs', `${new Date().toISOString().slice(0, 10)}.jsonl`);
  const toFile = jsonLinesSink((line) => appendFileSync(logPath, line, 'utf8'));
  return new Logger({
    level: args.verbose ? 'debug' : 'info',
    sink: args.verbose
      ? (record) => {
          toFile(record);
          writeError(`  ${record.event}: ${record.message}`);
        }
      : toFile,
  });
}

async function connect(args: Args): Promise<{ client: AdbClient; serial: string; logger: Logger; stateDir: string }> {
  const stateDir = defaultStateDir();
  const logger = buildLogger(args, stateDir);
  const adbPath = resolveAdbPath();

  const probe = new AdbClient(new ProcessTransport({ adbPath, logger }));
  const devices = await probe.devices();
  const ready = devices.filter((device) => device.state === 'device');

  if (devices.length === 0) {
    throw new Error(
      [
        'No phone found.',
        '',
        '  1. Connect the phone with a USB cable.',
        '  2. On the phone, turn on Developer options, then USB debugging.',
        '  3. Unlock the phone and accept the "Allow USB debugging?" prompt.',
      ].join('\n'),
    );
  }

  const unauthorized = devices.find((device) => device.state === 'unauthorized');
  if (ready.length === 0 && unauthorized) {
    throw new Error(
      'Your phone is connected but has not given permission yet. Unlock it and tap "Allow" on the USB debugging prompt, then try again.',
    );
  }

  if (ready.length === 0) {
    throw new Error(
      `Found a phone but it is not ready (state: ${devices[0]?.state ?? 'unknown'}). Unplug it, unlock it and plug it back in.`,
    );
  }

  const chosen = args.serial
    ? ready.find((device) => device.serial === args.serial)
    : ready[0];

  if (!chosen) {
    throw new Error(
      `No connected device with serial ${String(args.serial)}. Attached: ${ready
        .map((device) => device.serial)
        .join(', ')}`,
    );
  }

  if (ready.length > 1 && !args.serial) {
    throw new Error(
      `More than one phone is connected. Choose one with --serial:\n${ready
        .map((device) => `  ${device.serial}  ${device.model ?? ''}`)
        .join('\n')}`,
    );
  }

  return {
    client: new AdbClient(new ProcessTransport({ adbPath, serial: chosen.serial, logger }), logger),
    serial: chosen.serial,
    logger,
    stateDir,
  };
}

function describePlan(plan: Plan, args: Args): void {
  if (args.json) {
    write(JSON.stringify(plan, null, 2));
    return;
  }
  for (const line of renderPlan(plan)) write(line);
}

function reportProgress(args: Args): ((progress: Progress) => void) | undefined {
  if (args.json) return undefined;
  let lastMessage = '';
  return (progress) => {
    if (progress.message !== lastMessage) {
      write(progress.message);
      lastMessage = progress.message;
    }
  };
}

async function commandDoctor(args: Args): Promise<number> {
  const { client, serial } = await connect(args);
  const inventory = await buildInventory(client, {});
  const unfinished = findUnfinishedRuns(defaultStateDir());

  if (args.json) {
    write(
      JSON.stringify(
        {
          serial,
          props: inventory.props,
          oem: inventory.oem,
          users: inventory.users,
          packages: inventory.packages.size,
          unfinishedRuns: unfinished.map((item) => item.runId),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  write('Connection is working.');
  write();
  write(`  Phone:    ${inventory.props.manufacturer} ${inventory.props.model}`);
  write(`  Android:  ${inventory.props.androidRelease} (API ${inventory.props.sdk})`);
  write(`  Maker:    ${inventory.oem}`);
  write(`  Apps:     ${inventory.packages.size} installed or retained`);
  write(`  Profiles: ${inventory.users.map((user) => `${user.id} (${user.name})`).join(', ')}`);
  if (inventory.oem === 'unknown') {
    write();
    write('  We do not recognise this manufacturer, so we have no tailored list for it.');
    write('  Only universal entries will appear. Adding your phone is genuinely useful:');
    write('  see CONTRIBUTING.md.');
  }
  if (unfinished.length > 0) {
    write();
    write(`  ${unfinished.length} earlier run did not finish. Use "cleanyourphone undo" to put it back.`);
  }
  return 0;
}

async function commandList(args: Args): Promise<number> {
  const { client } = await connect(args);
  const inventory = await buildInventory(client, {});
  const plan = buildPlan({ inventory, catalog: loadCatalog(), includeUnknown: args.all });
  describePlan(plan, args);
  return 0;
}

async function commandClean(args: Args): Promise<number> {
  const { client, serial, logger, stateDir } = await connect(args);
  const inventory = await buildInventory(client, { logger });
  const catalog = loadCatalog();
  const plan = buildPlan({ inventory, catalog, includeUnknown: args.all });

  const selection = selectUpToTier(plan, args.allow);

  if (selection.length === 0) {
    write('Nothing to remove. Your phone is already clean, as far as we can tell.');
    return 0;
  }

  write(`Phone: ${inventory.props.manufacturer} ${inventory.props.model} (Android ${inventory.props.androidRelease})`);
  write();
  write(`About to remove ${selection.length} item(s):`);
  for (const id of selection) {
    const item = plan.items.find((candidate) => candidate.packageId === id);
    write(`  • ${item?.label ?? id}`);
  }
  write();
  write('A restore point is saved first. "cleanyourphone undo" puts everything back.');
  write();

  if (!args.dryRun && !args.yes) {
    const proceed = await confirm('Go ahead?');
    if (!proceed) {
      write('Nothing was changed.');
      return 0;
    }
  }

  const progress = reportProgress(args);
  const result = await run({
    client,
    inventory,
    catalog,
    selection,
    stateDir,
    serial,
    allowTier: args.allow,
    dryRun: args.dryRun,
    logger,
    ...(progress ? { onProgress: progress } : {}),
  });

  if (args.json) {
    write(JSON.stringify(result, null, 2));
  } else {
    write();
    if (result.dryRun) {
      write(`Dry run: ${result.removed.length} item(s) would have been removed. Nothing was changed.`);
    } else if (result.status === 'rolled-back') {
      write('Something looked wrong, so everything was put back.');
      write(`  ${result.health.detail}`);
      if (result.rollback && result.rollback.failed.length > 0) {
        write('  These could not be put back automatically:');
        for (const failure of result.rollback.failed) write(`    ${failure.packageId}: ${failure.reason}`);
      }
    } else {
      write(`Removed ${result.removed.length} item(s).`);
      if (result.failed.length > 0) {
        write(`${result.failed.length} could not be removed:`);
        for (const failure of result.failed) write(`  ${failure.packageId}: ${failure.reason}`);
      }
      if (result.refused.length > 0) {
        write(`${result.refused.length} were blocked for safety and not attempted.`);
      }
      write();
      write(`Undo any time with:  cleanyourphone undo --run ${result.runId}`);
    }
  }

  return result.status === 'rolled-back' ? 1 : 0;
}

async function commandUndo(args: Args): Promise<number> {
  const { client, logger, stateDir } = await connect(args);
  const snapshots = listSnapshots(stateDir);
  const target = args.runId
    ? snapshots.find((snapshot) => snapshot.runId === args.runId)
    : snapshots[0];

  if (!target) {
    write(
      args.runId
        ? `No restore point found for run ${args.runId}.`
        : 'No restore point found — there is nothing to undo.',
    );
    return 1;
  }

  const inventory = await buildInventory(client, { logger, user: target.user });
  const nowInstalled = new Set(
    [...inventory.packages.values()].filter((facts) => facts.installed).map((facts) => facts.id),
  );
  const missing = target.installed.filter((id) => !nowInstalled.has(id));

  if (missing.length === 0) {
    write('Everything from that restore point is already on the phone. Nothing to do.');
    return 0;
  }

  write(`Restore point from ${target.takenAt} (${target.device.model}).`);
  write(`${missing.length} item(s) to put back.`);
  if (!args.yes) {
    const proceed = await confirm('Put them back?');
    if (!proceed) {
      write('Nothing was changed.');
      return 0;
    }
  }

  const outcome = await restorePackages({
    client,
    user: target.user,
    packages: missing,
    logger,
    onProgress: (done, total) => {
      if (!args.json) write(`Putting back ${done} of ${total}…`);
    },
  });

  if (args.json) {
    write(JSON.stringify(outcome, null, 2));
  } else {
    write(`Put back ${outcome.restored.length} item(s).`);
    if (outcome.failed.length > 0) {
      write(`${outcome.failed.length} could not be put back:`);
      for (const failure of outcome.failed) write(`  ${failure.packageId}: ${failure.reason}`);
      write();
      write('These can be reinstalled from the Play Store.');
    }
  }
  return outcome.failed.length > 0 ? 1 : 0;
}

function commandRuns(args: Args): number {
  const stateDir = defaultStateDir();
  const snapshots = listSnapshots(stateDir);
  const unfinished = new Set(findUnfinishedRuns(stateDir).map((item) => item.runId));

  if (args.json) {
    write(JSON.stringify({ snapshots, unfinished: [...unfinished] }, null, 2));
    return 0;
  }
  if (snapshots.length === 0) {
    write('No previous runs.');
    return 0;
  }
  write('Previous runs, newest first:');
  for (const snapshot of snapshots) {
    const flag = unfinished.has(snapshot.runId) ? '  (did not finish)' : '';
    write(`  ${snapshot.takenAt}  ${snapshot.device.model}  ${snapshot.installed.length} apps${flag}`);
    write(`      undo with: cleanyourphone undo --run ${snapshot.runId}`);
  }
  return 0;
}

async function main(argv: string[]): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    writeError(error instanceof UsageError ? error.message : String(error));
    return 2;
  }

  if (args.help || args.command === 'help' || args.command === '--help') {
    write(USAGE);
    return 0;
  }

  try {
    switch (args.command) {
      case 'doctor':
        return await commandDoctor(args);
      case 'list':
        return await commandList(args);
      case 'clean':
        return await commandClean(args);
      case 'undo':
        return await commandUndo(args);
      case 'runs':
        return commandRuns(args);
      default:
        writeError(`Unknown command "${args.command}".\n`);
        write(USAGE);
        return 2;
    }
  } catch (error) {
    if (error instanceof AdbNotFoundError) {
      writeError(error.message);
      return 3;
    }
    writeError(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const exitCode = await main(process.argv.slice(2));
process.exitCode = exitCode;
