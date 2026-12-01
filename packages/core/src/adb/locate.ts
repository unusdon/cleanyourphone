/**
 * Finding adb.
 *
 * The desktop app ships its own copy so that an owner never installs anything.
 * The CLI is used by people who may already have one, so it looks in the
 * obvious places before giving up — and when it gives up it says exactly what
 * to do rather than printing a stack trace.
 *
 * The platform and environment are parameters rather than reads of the ambient
 * process, so that the Windows and Linux search paths are testable from any
 * machine instead of only on the machine they target.
 */
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { posix, win32 } from 'node:path';

export class AdbNotFoundError extends Error {
  constructor(readonly searched: string[]) {
    super(
      [
        'Could not find adb, the tool that talks to your phone.',
        '',
        'Looked in:',
        ...searched.map((path) => `  ${path}`),
        '',
        'Fix it in one of these ways:',
        '  • Point us at it directly:  CLEANYOURPHONE_ADB=/path/to/adb',
        '  • Install Android platform-tools from developer.android.com/studio/releases/platform-tools',
        '  • Or use the desktop app, which brings its own copy and needs no setup.',
      ].join('\n'),
    );
    this.name = 'AdbNotFoundError';
  }
}

export interface LookupContext {
  os: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
  /**
   * Directory holding an adb the application ships itself. The desktop app
   * passes this so an owner never installs anything; the CLI leaves it unset.
   */
  bundledDir?: string | undefined;
}

export function currentContext(): LookupContext {
  return { os: platform(), home: homedir(), env: process.env };
}

/** Candidate adb locations, in the order we trust them. */
export function candidatePaths(context: LookupContext = currentContext()): string[] {
  const { os, home, env, bundledDir } = context;
  const exe = os === 'win32' ? 'adb.exe' : 'adb';
  // Join with the separator of the platform we are describing, not the one this
  // process happens to run on. Identical in production, and it makes the
  // Windows and Linux search paths testable from any machine.
  const join = os === 'win32' ? win32.join : posix.join;
  const candidates: string[] = [];

  // An explicit override always wins, so that a user who knows what they are
  // doing is never second-guessed.
  const fromEnv = env['CLEANYOURPHONE_ADB'];
  if (fromEnv) candidates.push(fromEnv);

  // Then our own copy, so the desktop app needs nothing installed.
  if (bundledDir) candidates.push(join(bundledDir, exe));

  const sdkRoot = env['ANDROID_SDK_ROOT'] ?? env['ANDROID_HOME'];
  if (sdkRoot) candidates.push(join(sdkRoot, 'platform-tools', exe));

  if (os === 'darwin') {
    candidates.push(join(home, 'Library', 'Android', 'sdk', 'platform-tools', exe));
    candidates.push('/opt/homebrew/bin/adb', '/usr/local/bin/adb');
  } else if (os === 'win32') {
    const localAppData = env['LOCALAPPDATA'];
    if (localAppData) candidates.push(join(localAppData, 'Android', 'Sdk', 'platform-tools', exe));
    candidates.push(join(home, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', exe));
  } else {
    candidates.push(join(home, 'Android', 'Sdk', 'platform-tools', exe));
    candidates.push('/usr/bin/adb', '/usr/local/bin/adb');
  }

  return candidates;
}

export function resolveAdbPath(context: LookupContext = currentContext()): string {
  const candidates = candidatePaths(context);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new AdbNotFoundError(candidates);
}
