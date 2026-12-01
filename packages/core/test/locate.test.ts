import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AdbNotFoundError,
  candidatePaths,
  currentContext,
  resolveAdbPath,
} from '../src/adb/locate.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cyp-locate-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const ctx = (os: NodeJS.Platform, env: Record<string, string | undefined> = {}, bundledDir?: string) => ({
  os,
  home: os === 'win32' ? 'C:\\Users\\sam' : '/home/sam',
  env,
  bundledDir,
});

describe('finding adb', () => {
  const ctx = (os: NodeJS.Platform, env: Record<string, string | undefined> = {}) => ({
    os,
    home: os === 'win32' ? 'C:\\Users\\sam' : '/home/sam',
    env,
  });

  it('prefers an explicit override above everything else', () => {
    const paths = candidatePaths(ctx('darwin', { CLEANYOURPHONE_ADB: '/custom/adb' }));
    expect(paths[0]).toBe('/custom/adb');
  });

  it('consults the Android SDK environment variables', () => {
    expect(candidatePaths(ctx('linux', { ANDROID_SDK_ROOT: '/sdk' }))).toContain(
      '/sdk/platform-tools/adb',
    );
    expect(candidatePaths(ctx('linux', { ANDROID_HOME: '/sdk2' }))).toContain(
      '/sdk2/platform-tools/adb',
    );
  });

  it('looks where Android Studio puts it on macOS', () => {
    expect(candidatePaths(ctx('darwin'))).toContain(
      '/home/sam/Library/Android/sdk/platform-tools/adb',
    );
  });

  it('looks for adb.exe on Windows, including the local app data path', () => {
    const paths = candidatePaths(ctx('win32', { LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' }));
    expect(paths.some((path) => path.endsWith('adb.exe'))).toBe(true);
    expect(paths.every((path) => !path.endsWith('/adb'))).toBe(true);
  });

  it('still has somewhere to look on Windows with no environment set', () => {
    expect(candidatePaths(ctx('win32')).length).toBeGreaterThan(0);
  });

  it('looks in the usual places on Linux', () => {
    const paths = candidatePaths(ctx('linux'));
    expect(paths).toContain('/usr/bin/adb');
    expect(paths).toContain('/home/sam/Android/Sdk/platform-tools/adb');
  });

  it('throws a fixable error when nothing is found', () => {
    expect(() => resolveAdbPath(ctx('linux', { CLEANYOURPHONE_ADB: '/definitely/not/here' }))).toThrow(
      AdbNotFoundError,
    );
  });

  it('tells the owner how to fix it rather than printing a stack trace', () => {
    const error = new AdbNotFoundError(['/nowhere/adb']);
    expect(error.message).toContain('Could not find adb');
    expect(error.message).toContain('CLEANYOURPHONE_ADB');
    expect(error.message).toContain('desktop app');
  });
});


describe('the copy we ship ourselves', () => {
  it('is preferred over anything already on the machine', () => {
    const paths = candidatePaths(ctx('darwin', {}, '/app/vendor/platform-tools'));
    expect(paths[0]).toBe('/app/vendor/platform-tools/adb');
  });

  it('still yields to an explicit override', () => {
    const paths = candidatePaths(
      ctx('darwin', { CLEANYOURPHONE_ADB: '/custom/adb' }, '/app/vendor/platform-tools'),
    );
    expect(paths[0]).toBe('/custom/adb');
    expect(paths[1]).toBe('/app/vendor/platform-tools/adb');
  });

  it('looks for adb.exe when we ship a Windows build', () => {
    expect(candidatePaths(ctx('win32', {}, 'C:\\app\\vendor'))[0]).toBe('C:\\app\\vendor\\adb.exe');
  });

  it('resolves to a binary that is actually there', () => {
    // This one touches the filesystem, so it has to describe the host's own
    // platform: joining a Windows temp path with POSIX rules would build a
    // path that is correct in form and points nowhere.
    const host = process.platform;
    const name = host === 'win32' ? 'adb.exe' : 'adb';
    const adb = join(dir, name);
    writeFileSync(adb, '#!/bin/sh\nexit 0\n');
    if (host !== 'win32') chmodSync(adb, 0o755);
    expect(resolveAdbPath({ ...ctx(host, {}, dir), os: host })).toBe(adb);
  });

  it('does not offer our own copy when it is not there', () => {
    // Deliberately not asserting that resolution throws: the search also looks
    // in standard system locations, and whether a CI runner happens to have an
    // adb installed is not something this test should depend on.
    // The context describes Linux, so the expectation has to be built with
    // POSIX rules too: using the host's join on a Windows runner compares a
    // backslash path against the forward-slash one the code correctly built.
    const missing = join(dir, 'missing');
    const paths = candidatePaths(ctx('linux', {}, missing));
    expect(paths[0]).toBe(posix.join(missing, 'adb'));
    expect(existsSync(paths[0] as string)).toBe(false);
  });
});

describe('currentContext', () => {
  it('reports this machine', () => {
    const context = currentContext();
    expect(typeof context.os).toBe('string');
    expect(context.home.length).toBeGreaterThan(0);
    expect(context.env).toBeDefined();
  });
});
