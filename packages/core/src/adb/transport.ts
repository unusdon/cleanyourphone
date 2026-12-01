/**
 * The only place in the codebase that talks to a child process.
 *
 * Everything above this boundary is pure logic against the `Transport`
 * interface, which is what lets the whole engine be tested without a phone and
 * why every parser in `client.ts` can be exercised against captured real
 * device output.
 */
import { execFile } from 'node:child_process';
import type { Logger } from '../log/index.ts';

export interface ExecResult {
  /** Process exit code. `null` when the process was killed by a signal. */
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface Transport {
  /** Runs the adb binary with the given arguments. Never throws for a non-zero exit. */
  exec(args: string[], options?: { timeoutMs?: number }): Promise<ExecResult>;
}

export class AdbTimeoutError extends Error {
  constructor(
    readonly args: string[],
    readonly timeoutMs: number,
  ) {
    super(`adb ${args.join(' ')} did not finish within ${timeoutMs}ms`);
    this.name = 'AdbTimeoutError';
  }
}

export class AdbMissingError extends Error {
  constructor(readonly path: string) {
    super(`The adb binary was not found at ${path}`);
    this.name = 'AdbMissingError';
  }
}

/** Default per-command ceiling. A device that has stopped answering must not hang the app. */
export const DEFAULT_TIMEOUT_MS = 30_000;

export interface ProcessTransportOptions {
  /** Path to the adb binary. We ship our own, so this is normally a bundled path. */
  adbPath: string;
  /** Serial to target, for the case where more than one device is attached. */
  serial?: string;
  logger?: Logger;
  defaultTimeoutMs?: number;
}

/** Talks to a real device through a real adb binary. */
export class ProcessTransport implements Transport {
  readonly #adbPath: string;
  readonly #serial: string | undefined;
  readonly #logger: Logger | undefined;
  readonly #defaultTimeoutMs: number;

  constructor(options: ProcessTransportOptions) {
    this.#adbPath = options.adbPath;
    this.#serial = options.serial;
    this.#logger = options.logger;
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async exec(args: string[], options: { timeoutMs?: number } = {}): Promise<ExecResult> {
    const timeoutMs = options.timeoutMs ?? this.#defaultTimeoutMs;
    const full = this.#serial ? ['-s', this.#serial, ...args] : args;

    this.#logger?.debug('adb.exec', 'running adb command', { args: full, timeoutMs });

    return new Promise<ExecResult>((resolve, reject) => {
      execFile(
        this.#adbPath,
        full,
        { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
        (error, stdout, stderr) => {
          if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(new AdbMissingError(this.#adbPath));
            return;
          }
          // execFile reports a timeout kill via `killed`, with no usable code.
          if (error && (error as NodeJS.ErrnoException & { killed?: boolean }).killed) {
            reject(new AdbTimeoutError(full, timeoutMs));
            return;
          }
          const code =
            error && typeof (error as NodeJS.ErrnoException & { code?: number }).code === 'number'
              ? ((error as NodeJS.ErrnoException & { code: number }).code satisfies number)
              : error
                ? 1
                : 0;
          resolve({ code, stdout, stderr });
        },
      );
    });
  }
}

export interface MockResponse {
  code?: number;
  stdout?: string;
  stderr?: string;
  /** Throw instead of resolving, to exercise timeout and missing-binary paths. */
  throws?: Error;
}

/**
 * Scripted transport for tests. Matching is on the joined argument string, so a
 * test registers the exact command it expects the engine to issue — which means
 * a change in the commands we send to a real phone breaks a test rather than a
 * user's device.
 */
export class MockTransport implements Transport {
  readonly calls: string[][] = [];
  readonly #responses = new Map<string, MockResponse>();
  readonly #matchers: { test: (joined: string) => boolean; response: MockResponse }[] = [];
  #fallback: MockResponse = { code: 0, stdout: '', stderr: '' };

  /** Registers a response for an exact argument list. */
  on(args: string[], response: MockResponse): this {
    this.#responses.set(args.join(' '), response);
    return this;
  }

  /**
   * Registers a response for any command whose joined args match a predicate.
   * The most recently registered matcher wins, so a test can override a shared
   * base transport without rebuilding it.
   */
  onMatch(test: (joined: string) => boolean, response: MockResponse): this {
    this.#matchers.unshift({ test, response });
    return this;
  }

  /** Response for anything not otherwise registered. */
  fallback(response: MockResponse): this {
    this.#fallback = response;
    return this;
  }

  /** Every command the engine issued, in order. */
  issued(): string[] {
    return this.calls.map((call) => call.join(' '));
  }

  async exec(args: string[]): Promise<ExecResult> {
    this.calls.push(args);
    const joined = args.join(' ');
    const response =
      this.#responses.get(joined) ??
      this.#matchers.find((matcher) => matcher.test(joined))?.response ??
      this.#fallback;

    if (response.throws) throw response.throws;
    return {
      code: response.code ?? 0,
      stdout: response.stdout ?? '',
      stderr: response.stderr ?? '',
    };
  }
}
