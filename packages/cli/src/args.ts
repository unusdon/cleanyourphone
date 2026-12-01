import type { Tier } from '@cleanyourphone/core';

export const USAGE = `Clean Your Phone — remove preinstalled bloatware, ads and tracking, reversibly.

Usage:
  cleanyourphone doctor                 Check the connection and show what was found
  cleanyourphone list [options]         Show what can be removed, and why
  cleanyourphone clean [options]        Remove things. Asks first unless --yes
  cleanyourphone undo [options]         Put back everything from the last run
  cleanyourphone runs                   Show previous runs and restore points

Options:
  --dry-run            Do every check and change nothing
  --yes                Do not ask for confirmation
  --allow <tier>       safe (default), caution, or expert
  --all                Include packages we have no description for
  --run <id>           Target a specific earlier run (undo)
  --serial <serial>    Choose a device when more than one is attached
  --json               Machine-readable output
  --verbose            Log every adb command
  --help               This text

Nothing is removed without a restore point on disk first, and nothing that
could stop the phone working is removed at all.
`;

export interface Args {
  command: string;
  dryRun: boolean;
  yes: boolean;
  allow: Tier;
  all: boolean;
  json: boolean;
  verbose: boolean;
  runId?: string;
  serial?: string;
  help: boolean;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/**
 * Argument parsing, kept free of any I/O so it can be tested directly. An
 * unrecognised option is an error rather than something silently ignored: a
 * typo in `--dry-run` must not result in a real run.
 */
export function parseArgs(argv: string[]): Args {
  const args: Args = {
    command: argv[0] ?? 'help',
    dryRun: false,
    yes: false,
    allow: 'safe',
    all: false,
    json: false,
    verbose: false,
    help: false,
  };

  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    switch (token) {
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--yes':
      case '-y':
        args.yes = true;
        break;
      case '--all':
        args.all = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '--verbose':
        args.verbose = true;
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--allow': {
        const value = argv[index + 1];
        if (value !== 'safe' && value !== 'caution' && value !== 'expert') {
          const got = value === undefined ? 'nothing' : value;
          throw new UsageError(`--allow must be safe, caution or expert (got ${got})`);
        }
        args.allow = value;
        index += 1;
        break;
      }
      case '--run': {
        const value = argv[index + 1];
        if (value === undefined || value.startsWith('-')) {
          throw new UsageError('--run needs a run id');
        }
        args.runId = value;
        index += 1;
        break;
      }
      case '--serial': {
        const value = argv[index + 1];
        if (value === undefined || value.startsWith('-')) {
          throw new UsageError('--serial needs a device serial');
        }
        args.serial = value;
        index += 1;
        break;
      }
      default:
        if (token !== undefined && token.startsWith('-')) {
          throw new UsageError(`Unknown option ${token}`);
        }
    }
  }
  return args;
}
