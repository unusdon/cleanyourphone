import { describe, expect, it } from 'vitest';
import { jsonLinesSink, Logger, memorySink } from '../src/log/index.ts';

describe('Logger', () => {
  it('writes a record with a timestamp, level, event and message', () => {
    const { sink, records } = memorySink();
    new Logger({ sink }).info('test.event', 'something happened');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ level: 'info', event: 'test.event', message: 'something happened' });
    expect(records[0]?.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('drops records below the configured level', () => {
    const { sink, records } = memorySink();
    const logger = new Logger({ sink, level: 'warn' });
    logger.debug('a', 'no');
    logger.info('b', 'no');
    logger.warn('c', 'yes');
    logger.error('d', 'yes');
    expect(records.map((record) => record.event)).toEqual(['c', 'd']);
  });

  it('keeps values in structured data rather than interpolating them', () => {
    const { sink, records } = memorySink();
    new Logger({ sink }).info('pkg.removed', 'removed a package', { packageId: 'com.example.app' });
    expect(records[0]?.data).toEqual({ packageId: 'com.example.app' });
    expect(records[0]?.message).not.toContain('com.example.app');
  });

  it('omits the data field entirely when there is nothing to say', () => {
    const { sink, records } = memorySink();
    new Logger({ sink }).info('bare', 'no data');
    expect(records[0]).not.toHaveProperty('data');
  });

  it('carries child context onto every record', () => {
    const { sink, records } = memorySink();
    const child = new Logger({ sink }).child({ runId: 'run-1' });
    child.info('one', 'first');
    child.warn('two', 'second', { packageId: 'com.example.app' });
    expect(records[0]?.data).toEqual({ runId: 'run-1' });
    expect(records[1]?.data).toEqual({ runId: 'run-1', packageId: 'com.example.app' });
  });

  it('lets a child add context without disturbing its parent', () => {
    const { sink, records } = memorySink();
    const parent = new Logger({ sink });
    parent.child({ runId: 'run-1' }).info('child', 'from child');
    parent.info('parent', 'from parent');
    expect(records[0]?.data).toEqual({ runId: 'run-1' });
    expect(records[1]).not.toHaveProperty('data');
  });

  it('inherits the level through child loggers', () => {
    const { sink, records } = memorySink();
    new Logger({ sink, level: 'error' }).child({ runId: 'x' }).info('ignored', 'no');
    expect(records).toEqual([]);
  });

  it('discards records silently when no sink is configured', () => {
    expect(() => new Logger().info('nowhere', 'this must not throw')).not.toThrow();
  });

  it('writes one parseable JSON object per line', () => {
    const lines: string[] = [];
    const logger = new Logger({ sink: jsonLinesSink((line) => lines.push(line)) });
    logger.info('one', 'first');
    logger.error('two', 'second', { code: 7 });

    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.endsWith('\n')).toBe(true);
    const parsed = lines.map((line) => JSON.parse(line) as { event: string });
    expect(parsed.map((record) => record.event)).toEqual(['one', 'two']);
  });
});
