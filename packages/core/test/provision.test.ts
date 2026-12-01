import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existingAdb,
  PLATFORM_TOOLS,
  PLATFORM_TOOLS_VERSION,
  ProvisionError,
  provisionAdb,
} from '../src/adb/provision.ts';
import { memorySink, Logger } from '../src/log/index.ts';

let dir: string;
const original = { ...PLATFORM_TOOLS };

/** Builds a stand-in archive and points the manifest at it. */
function pinArchive(
  platform: 'linux' | 'win32',
  contents: Record<string, string>,
): Uint8Array {
  const zip = zipSync(
    Object.fromEntries(
      Object.entries(contents).map(([name, body]) => [name, new TextEncoder().encode(body)]),
    ),
  );
  const entry = platform === 'win32' ? 'platform-tools/adb.exe' : 'platform-tools/adb';
  PLATFORM_TOOLS[platform] = {
    url: 'https://example.test/platform-tools.zip',
    size: zip.byteLength,
    sha1: createHash('sha1').update(zip).digest('hex'),
    sha256: createHash('sha256').update(zip).digest('hex'),
    entry,
    alsoExtract:
      platform === 'win32'
        ? ['platform-tools/AdbWinApi.dll', 'platform-tools/AdbWinUsbApi.dll']
        : [],
  };
  return zip;
}

function respondWith(body: Uint8Array, ok = true, status = 200): typeof fetch {
  return (async () =>
    ({
      ok,
      status,
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    }) as unknown as Response) as unknown as typeof fetch;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cyp-provision-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const key of Object.keys(PLATFORM_TOOLS)) delete PLATFORM_TOOLS[key];
  Object.assign(PLATFORM_TOOLS, original);
});

describe('the pinned manifest', () => {
  it('covers the three desktop platforms', () => {
    expect(Object.keys(PLATFORM_TOOLS).sort()).toEqual(['darwin', 'linux', 'win32']);
  });

  it('pins a version, a size and two independent checksums for each', () => {
    for (const [platform, archive] of Object.entries(PLATFORM_TOOLS)) {
      expect(archive.url, platform).toContain(PLATFORM_TOOLS_VERSION);
      expect(archive.url, platform).toMatch(/^https:\/\/dl\.google\.com\//);
      expect(archive.size, platform).toBeGreaterThan(1_000_000);
      expect(archive.sha1, platform).toMatch(/^[0-9a-f]{40}$/);
      expect(archive.sha256, platform).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('downloads over https from Google and nowhere else', () => {
    for (const archive of Object.values(PLATFORM_TOOLS)) {
      expect(new URL(archive.url).hostname).toBe('dl.google.com');
      expect(new URL(archive.url).protocol).toBe('https:');
    }
  });

  it('brings the Windows helper libraries that adb cannot start without', () => {
    expect(PLATFORM_TOOLS['win32']?.alsoExtract).toEqual([
      'platform-tools/AdbWinApi.dll',
      'platform-tools/AdbWinUsbApi.dll',
    ]);
  });
});

describe('first run', () => {
  it('downloads, verifies and installs adb', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary', 'platform-tools/NOTICE.txt': 'x' });
    const path = await provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) });

    expect(path).toBe(join(dir, 'platform-tools/adb'));
    expect(readFileSync(path, 'utf8')).toBe('binary');
  });

  // chmod is a no-op on Windows, where executability comes from the file
  // extension rather than a mode bit.
  it.skipIf(process.platform === 'win32')('makes adb executable', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    const path = await provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) });
    expect(statSync(path).mode & 0o111).toBeGreaterThan(0);
  });

  it('extracts only what it needs, not the whole archive', async () => {
    const zip = pinArchive('linux', {
      'platform-tools/adb': 'binary',
      'platform-tools/NOTICE.txt': 'a very large notice',
      'platform-tools/systrace/x.py': 'unrelated',
    });
    await provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) });
    expect(existsSync(join(dir, 'platform-tools/NOTICE.txt'))).toBe(false);
    expect(existsSync(join(dir, 'platform-tools/systrace/x.py'))).toBe(false);
  });

  it('brings the helper libraries along on Windows', async () => {
    const zip = pinArchive('win32', {
      'platform-tools/adb.exe': 'binary',
      'platform-tools/AdbWinApi.dll': 'dll1',
      'platform-tools/AdbWinUsbApi.dll': 'dll2',
    });
    await provisionAdb({ dir, platform: 'win32', fetchImpl: respondWith(zip) });
    expect(existsSync(join(dir, 'platform-tools/AdbWinApi.dll'))).toBe(true);
    expect(existsSync(join(dir, 'platform-tools/AdbWinUsbApi.dll'))).toBe(true);
  });

  it('reports each phase so the window can say what is happening', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    const phases: string[] = [];
    await provisionAdb({
      dir,
      platform: 'linux',
      fetchImpl: respondWith(zip),
      onProgress: (progress) => void phases.push(progress.phase),
    });
    expect(phases).toEqual(['checking', 'downloading', 'verifying', 'extracting', 'ready']);
  });
});

describe('it only does this once', () => {
  it('returns the installed path without touching the network', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    await provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) });

    const exploding = (async () => {
      throw new Error('the network must not be used again');
    }) as unknown as typeof fetch;

    const path = await provisionAdb({ dir, platform: 'linux', fetchImpl: exploding });
    expect(path).toBe(join(dir, 'platform-tools/adb'));
  });

  it('reports an existing installation', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    expect(existingAdb(dir, 'linux')).toBeUndefined();
    await provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) });
    expect(existingAdb(dir, 'linux')).toBe(join(dir, 'platform-tools/adb'));
  });

  it('re-provisions when the pinned version has moved on', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    await provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) });

    writeFileSync(join(dir, '.provisioned'), '1.0.0-ancient\n');
    expect(existingAdb(dir, 'linux')).toBeUndefined();
  });

  it('does not trust a directory with adb but no marker', async () => {
    mkdirSync(join(dir, 'platform-tools'), { recursive: true });
    writeFileSync(join(dir, 'platform-tools', 'adb'), 'who put this here');
    expect(existingAdb(dir, 'linux')).toBeUndefined();
  });
});

describe('it refuses anything it cannot verify', () => {
  it('rejects a tampered archive and installs nothing', async () => {
    pinArchive('linux', { 'platform-tools/adb': 'binary' });
    const evil = zipSync({ 'platform-tools/adb': new TextEncoder().encode('malware') });
    // Make the length match, so only the checksum can catch it.
    PLATFORM_TOOLS['linux'] = { ...PLATFORM_TOOLS['linux']!, size: evil.byteLength };

    await expect(
      provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(evil) }),
    ).rejects.toThrow(/did not match what we expected/);

    expect(existsSync(join(dir, 'platform-tools/adb'))).toBe(false);
    expect(existsSync(join(dir, '.provisioned'))).toBe(false);
  });

  it('says plainly when a download was cut short', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    const truncated = zip.slice(0, zip.byteLength - 10);
    await expect(
      provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(truncated) }),
    ).rejects.toThrow(/interrupted/);
  });

  it('reports an http failure in words the owner can act on', async () => {
    pinArchive('linux', { 'platform-tools/adb': 'binary' });
    await expect(
      provisionAdb({
        dir,
        platform: 'linux',
        fetchImpl: respondWith(new Uint8Array(), false, 503),
      }),
    ).rejects.toThrow(/internet connection/);
  });

  it('reports a network failure without leaking a stack trace into the message', async () => {
    pinArchive('linux', { 'platform-tools/adb': 'binary' });
    const failing = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    await expect(
      provisionAdb({ dir, platform: 'linux', fetchImpl: failing }),
    ).rejects.toThrow(/Could not download the Android tools/);
  });

  it('refuses a platform we have no tools for, and says what to do instead', async () => {
    await expect(
      provisionAdb({ dir, platform: 'aix', fetchImpl: respondWith(new Uint8Array()) }),
    ).rejects.toThrow(/CLEANYOURPHONE_ADB/);
  });

  it('fails if the verified archive somehow lacks adb', async () => {
    const zip = zipSync({ 'platform-tools/README': new TextEncoder().encode('no adb here') });
    PLATFORM_TOOLS['linux'] = {
      url: 'https://example.test/x.zip',
      size: zip.byteLength,
      sha1: createHash('sha1').update(zip).digest('hex'),
      sha256: createHash('sha256').update(zip).digest('hex'),
      entry: 'platform-tools/adb',
      alsoExtract: [],
    };
    await expect(
      provisionAdb({ dir, platform: 'linux', fetchImpl: respondWith(zip) }),
    ).rejects.toBeInstanceOf(ProvisionError);
  });
});

describe('logging', () => {
  it('records the download and the verification', async () => {
    const zip = pinArchive('linux', { 'platform-tools/adb': 'binary' });
    const { sink, records } = memorySink();
    await provisionAdb({
      dir,
      platform: 'linux',
      fetchImpl: respondWith(zip),
      logger: new Logger({ sink, level: 'debug' }),
    });
    const events = records.map((record) => record.event);
    expect(events).toContain('provision.start');
    expect(events).toContain('provision.verified');
    expect(events).toContain('provision.ready');
  });
});
