import { posix, win32 } from 'node:path';
import { currentContext, type LookupContext } from '@cleanyourphone/core';

/**
 * Where journals and restore points live.
 *
 * Deliberately outside the repository and outside any temporary directory: a
 * restore point that a reboot deletes is worse than useless, because the owner
 * believes they have one.
 */
export function defaultStateDir(context: LookupContext = currentContext()): string {
  const { os, home, env } = context;
  // Same reasoning as adb location: describe the target platform's paths, not
  // the host's, so every branch is testable from any machine.
  const join = os === 'win32' ? win32.join : posix.join;

  const override = env['CLEANYOURPHONE_STATE_DIR'];
  if (override) return override;

  if (os === 'win32') {
    const appData = env['APPDATA'];
    if (appData) return join(appData, 'CleanYourPhone');
    return join(home, 'AppData', 'Roaming', 'CleanYourPhone');
  }
  if (os === 'darwin') {
    return join(home, 'Library', 'Application Support', 'CleanYourPhone');
  }
  const xdg = env['XDG_STATE_HOME'];
  return xdg ? join(xdg, 'cleanyourphone') : join(home, '.local', 'state', 'cleanyourphone');
}
