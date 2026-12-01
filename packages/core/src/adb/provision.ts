/**
 * Getting adb onto the owner's computer without them doing anything.
 *
 * We do not ship Google's prebuilt platform-tools inside our installer.
 * `adb`'s source is Apache-2.0, but the prebuilt bundle Google distributes
 * carries the Android SDK License Agreement, whose plain text forbids
 * redistribution; the open-source-components carve-out makes that ambiguous
 * rather than clearly permitted. Downloading it from Google, on the owner's own
 * machine, at first run, avoids the question entirely — and the owner still
 * installs nothing by hand.
 *
 * The archive is pinned by version, size and checksum. The SHA-1 is the value
 * Google publishes in its own repository manifest; the SHA-256 was computed
 * from the bytes that manifest describes. Both must match before a single file
 * is written.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';
import type { Logger } from '../log/index.ts';

/** Platform-tools release this build is pinned to. */
export const PLATFORM_TOOLS_VERSION = '37.0.3';

export interface PlatformToolsArchive {
  url: string;
  /** Exact byte length, checked before hashing so a truncated download fails fast. */
  size: number;
  /** Published by Google in repository2-3.xml. */
  sha1: string;
  /** Computed by us from the bytes Google's manifest describes. */
  sha256: string;
  /** Path to adb inside the archive. */
  entry: string;
  /** Files that must accompany adb for it to run. */
  alsoExtract: string[];
}

export const PLATFORM_TOOLS: Record<string, PlatformToolsArchive> = {
  darwin: {
    url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-darwin.zip',
    size: 16_597_626,
    sha1: 'd48920e2650321710b4d15d3acd9e277d59cd55b',
    sha256: 'df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6',
    entry: 'platform-tools/adb',
    alsoExtract: [],
  },
  linux: {
    url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-linux.zip',
    size: 9_571_024,
    sha1: 'e1579b288a7ae4e9bc28dedec6a154d78b3c04ed',
    sha256: '214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1',
    entry: 'platform-tools/adb',
    alsoExtract: [],
  },
  win32: {
    url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-win.zip',
    size: 8_188_601,
    sha1: '7fea85bc18d0480bc81d3603952d666f49496e5a',
    sha256: '89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d',
    entry: 'platform-tools/adb.exe',
    // On Windows adb will not start without these two beside it.
    alsoExtract: ['platform-tools/AdbWinApi.dll', 'platform-tools/AdbWinUsbApi.dll'],
  },
};

export class ProvisionError extends Error {
  constructor(message: string, cause?: unknown) {
    // `cause` is a standard Error property, so it goes through the options
    // argument rather than being shadowed by a parameter property.
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ProvisionError';
  }
}

export interface ProvisionProgress {
  phase: 'checking' | 'downloading' | 'verifying' | 'extracting' | 'ready';
  /** 0 to 1 while downloading, where the total length is known. */
  fraction?: number;
  message: string;
}

export interface ProvisionOptions {
  /** Directory we own and may write into. */
  dir: string;
  platform?: NodeJS.Platform;
  logger?: Logger | undefined;
  onProgress?: ((progress: ProvisionProgress) => void) | undefined;
  /** Injected in tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch | undefined;
}

function markerPath(dir: string): string {
  return join(dir, '.provisioned');
}

/** The adb we previously installed, if it is still there and still the pinned version. */
export function existingAdb(dir: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const archive = PLATFORM_TOOLS[platform];
  if (!archive) return undefined;

  const adbPath = join(dir, archive.entry);
  if (!existsSync(adbPath)) return undefined;

  try {
    if (readFileSync(markerPath(dir), 'utf8').trim() !== PLATFORM_TOOLS_VERSION) return undefined;
  } catch {
    return undefined;
  }
  return adbPath;
}

/**
 * Ensures adb is present, downloading it from Google if it is not. Returns the
 * path to the binary. Safe to call on every launch: once provisioned it does no
 * work and touches the network not at all.
 */
export async function provisionAdb(options: ProvisionOptions): Promise<string> {
  const { dir, logger, onProgress } = options;
  const platform = options.platform ?? process.platform;
  const doFetch = options.fetchImpl ?? globalThis.fetch;

  const archive = PLATFORM_TOOLS[platform];
  if (!archive) {
    throw new ProvisionError(
      `We have no Android tools for this kind of computer (${platform}). Install Android platform-tools yourself and set CLEANYOURPHONE_ADB to the adb inside it.`,
    );
  }

  onProgress?.({ phase: 'checking', message: 'Checking for the Android tools…' });
  const already = existingAdb(dir, platform);
  if (already) {
    logger?.debug('provision.cached', 'adb already provisioned', { path: already });
    onProgress?.({ phase: 'ready', message: 'Android tools are ready.' });
    return already;
  }

  logger?.info('provision.start', 'downloading android platform-tools from google', {
    url: archive.url,
    version: PLATFORM_TOOLS_VERSION,
  });
  onProgress?.({
    phase: 'downloading',
    fraction: 0,
    message: 'Getting the Android tools from Google. This happens once.',
  });

  let bytes: Uint8Array;
  try {
    const response = await doFetch(archive.url);
    if (!response.ok) {
      throw new ProvisionError(
        `Google returned ${response.status} for the Android tools. Check your internet connection and try again.`,
      );
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof ProvisionError) throw error;
    throw new ProvisionError(
      'Could not download the Android tools. Check your internet connection and try again.',
      error,
    );
  }

  onProgress?.({ phase: 'verifying', message: 'Checking the download is genuine…' });

  // Length first: a truncated download is the common case and this says so
  // precisely instead of reporting a checksum mismatch.
  if (bytes.byteLength !== archive.size) {
    throw new ProvisionError(
      `The download was ${bytes.byteLength} bytes but should have been ${archive.size}. It was interrupted — please try again.`,
    );
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const sha1 = createHash('sha1').update(bytes).digest('hex');
  if (sha256 !== archive.sha256 || sha1 !== archive.sha1) {
    throw new ProvisionError(
      'The Android tools we downloaded did not match what we expected, so we have not used them. This can mean the download was tampered with. Nothing was installed.',
    );
  }

  logger?.info('provision.verified', 'archive matched both pinned checksums', {
    size: bytes.byteLength,
  });
  onProgress?.({ phase: 'extracting', message: 'Setting up the Android tools…' });

  let files: Record<string, Uint8Array>;
  try {
    const wanted = new Set([archive.entry, ...archive.alsoExtract]);
    files = unzipSync(bytes, { filter: (file) => wanted.has(file.name) });
  } catch (error) {
    throw new ProvisionError('Could not unpack the Android tools.', error);
  }

  const adbBytes = files[archive.entry];
  if (!adbBytes) {
    throw new ProvisionError('The Android tools download did not contain adb.');
  }

  // Write into a clean directory, so a half-finished previous attempt cannot
  // leave a mixture of versions behind.
  rmSync(dir, { recursive: true, force: true });
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flush: true });
  }

  const adbPath = join(dir, archive.entry);
  if (platform !== 'win32') chmodSync(adbPath, 0o755);

  // The marker goes last: if anything above failed, the next launch sees an
  // unprovisioned directory and starts again rather than trusting a partial one.
  writeFileSync(markerPath(dir), `${PLATFORM_TOOLS_VERSION}\n`, { flush: true });

  logger?.info('provision.ready', 'adb provisioned', { path: adbPath });
  onProgress?.({ phase: 'ready', message: 'Android tools are ready.' });
  return adbPath;
}
