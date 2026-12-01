/**
 * Structured logging. Every record is a single JSON line so a user can send us
 * a log file and we can read it mechanically. No `console.log` anywhere in a
 * production path — the sink is injectable precisely so tests and the GUI can
 * capture records instead of printing them.
 */

export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface LogRecord {
  time: string;
  level: Level;
  /** Dotted subsystem name, e.g. 'adb.exec' or 'guard.protected'. */
  event: string;
  message: string;
  /** Structured detail. Never interpolate values into `message` instead. */
  data?: Record<string, unknown>;
}

export type Sink = (record: LogRecord) => void;

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerOptions {
  level?: Level;
  sink?: Sink;
  /** Merged into every record's `data`, for run ids and device serials. */
  context?: Record<string, unknown>;
}

export class Logger {
  readonly #level: Level;
  readonly #sink: Sink;
  readonly #context: Record<string, unknown>;

  constructor(options: LoggerOptions = {}) {
    this.#level = options.level ?? 'info';
    this.#sink = options.sink ?? (() => {});
    this.#context = options.context ?? {};
  }

  /** A logger that carries extra context on every record it writes. */
  child(context: Record<string, unknown>): Logger {
    return new Logger({
      level: this.#level,
      sink: this.#sink,
      context: { ...this.#context, ...context },
    });
  }

  #write(level: Level, event: string, message: string, data?: Record<string, unknown>): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.#level]) return;
    const merged = { ...this.#context, ...data };
    const record: LogRecord = {
      time: new Date().toISOString(),
      level,
      event,
      message,
      ...(Object.keys(merged).length > 0 ? { data: merged } : {}),
    };
    this.#sink(record);
  }

  debug(event: string, message: string, data?: Record<string, unknown>): void {
    this.#write('debug', event, message, data);
  }

  info(event: string, message: string, data?: Record<string, unknown>): void {
    this.#write('info', event, message, data);
  }

  warn(event: string, message: string, data?: Record<string, unknown>): void {
    this.#write('warn', event, message, data);
  }

  error(event: string, message: string, data?: Record<string, unknown>): void {
    this.#write('error', event, message, data);
  }
}

/** Writes one JSON object per line to the given stream. */
export function jsonLinesSink(write: (line: string) => void): Sink {
  return (record) => write(`${JSON.stringify(record)}\n`);
}

/** Collects records in memory. Used by tests and by the GUI's log pane. */
export function memorySink(): { sink: Sink; records: LogRecord[] } {
  const records: LogRecord[] = [];
  return { sink: (record) => void records.push(record), records };
}
