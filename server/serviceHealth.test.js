import { describe, it, expect } from 'vitest';
import { countLabel, healthTime, jobRunCheck, scheduledJobsHealth, tradeEngineHealth, unreadableHealth } from './serviceHealth.js';

const NOON = new Date('2026-11-05T06:30:00Z'); // Thu 12:00 IST
const NOON_ISO = NOON.toISOString();

describe('tradeEngineHealth', () => {
  const pass = (output, time = null) => ({ status: 'Pass', output, time });
  const plugin = (id, health = null, changes = {}) => ({ id, kind: 'Service', state: 'Running', error: null, health, ...changes });
  const engine = (...plugins) => ({ running: true, plugins });

  it("passes when every plug-in passes, joining their own outputs in order, timed at the first that has a time", () => {
    expect(tradeEngineHealth(engine(plugin('orders'), plugin('a', pass('Last run · 2 users', NOON_ISO)), plugin('b', pass('Market closed')))))
      .toEqual({ status: 'Pass', output: 'Last run · 2 users · Market closed', time: NOON_ISO });
  });

  it('passes with a plain output when no plug-in reports its own health', () => {
    expect(tradeEngineHealth(engine(plugin('orders')))).toEqual({ status: 'Pass', output: 'All plug-ins running', time: null });
  });

  it('warns while standing by for the engine lock', () => {
    expect(tradeEngineHealth({ running: false, plugins: [] })).toEqual({ status: 'Warn', output: 'Standing by · not holding the engine lock', time: null });
  });

  it('fails when a plug-in could not start', () => {
    const failedStart = plugin('option-analyzer-setups', null, { kind: 'Strategy', state: 'Failed', error: 'boom' });
    expect(tradeEngineHealth(engine(plugin('a', pass('ok')), failedStart))).toEqual({ status: 'Fail', output: 'option-analyzer-setups could not start · boom', time: null });
  });

  it("reports a plug-in's own failing check as the engine's, before a handler error", () => {
    const failing = { status: 'Fail', output: 'Trade monitor · Loading positions failed · db down', time: null };
    const erred = plugin('setups', null, { error: 'timeout' });
    expect(tradeEngineHealth(engine(erred, plugin('monitor', failing)))).toEqual(failing);
  });

  it("warns for a handler that failed, before a plug-in's own warning", () => {
    const warning = { status: 'Warn', output: 'Last run · 2 users · 3 signals · 1 failed', time: NOON_ISO };
    expect(tradeEngineHealth(engine(plugin('signals', warning), plugin('setups', null, { error: 'db down' }))))
      .toEqual({ status: 'Warn', output: 'setups failed · db down', time: null });
    expect(tradeEngineHealth(engine(plugin('signals', warning)))).toEqual(warning);
  });
});

describe('check helpers', () => {
  it('count with a singular or plural noun, and time a check in ISO', () => {
    expect(countLabel(1, 'user')).toBe('1 user');
    expect(countLabel(2, 'user')).toBe('2 users');
    expect(healthTime(NOON.getTime())).toBe(NOON_ISO);
    expect(healthTime(null)).toBeNull();
  });
});

describe('jobRunCheck', () => {
  it('passes a done or running run, and fails a failed one with its error', () => {
    expect(jobRunCheck('OI history', { date: '2026-12-02', status: 'Done' })).toEqual({ name: 'OI history', status: 'Pass', output: 'Done for 02 Dec', time: null });
    expect(jobRunCheck('OI history', { date: '2026-12-02', status: 'Running' }).output).toBe('Running for 02 Dec');
    expect(jobRunCheck('OI history', { date: '2026-12-02', status: 'Failed', error: 'Kite refused' }))
      .toEqual({ name: 'OI history', status: 'Fail', output: 'Failed for 02 Dec · Kite refused', time: null });
    expect(jobRunCheck('OI history', { date: '2026-12-02', status: 'Failed' }).output).toBe('Failed for 02 Dec · no error saved');
  });

  it("warns when the job hasn't run for its date, or ever", () => {
    expect(jobRunCheck('Purge settled orders', { date: '2026-12-03', status: null })).toEqual({ name: 'Purge settled orders', status: 'Warn', output: 'Not run for 03 Dec', time: null });
    expect(jobRunCheck('1-minute snapshots', { date: null, status: null }).output).toBe('Not run yet');
  });
});

describe('scheduledJobsHealth', () => {
  const check = (name, status) => ({ name, status, output: status, time: null });

  it('passes when every job passes, and lists each job as a child', () => {
    const checks = [check('OI history', 'Pass'), check('Stock scan', 'Pass')];
    expect(scheduledJobsHealth({ running: true, checks })).toEqual({ status: 'Pass', output: 'All 2 jobs OK', time: null, children: checks });
  });

  it('fails when any job fails, before warnings', () => {
    const checks = [check('OI history', 'Fail'), check('Stock scan', 'Warn'), check('OI snapshots', 'Pass')];
    expect(scheduledJobsHealth({ running: true, checks })).toMatchObject({ status: 'Fail', output: '1 of 3 failing', children: checks });
  });

  it('warns when a job warns, or while another server holds the jobs', () => {
    expect(scheduledJobsHealth({ running: true, checks: [check('a', 'Warn'), check('b', 'Pass')] })).toMatchObject({ status: 'Warn', output: '1 of 2 need a look' });
    expect(scheduledJobsHealth({ running: false, checks: [check('a', 'Pass')] })).toMatchObject({ status: 'Warn', output: 'Standing by · not holding the jobs lock' });
  });
});

describe('unreadableHealth', () => {
  it('fails with why the status could not be read', () => {
    expect(unreadableHealth('job runs', new Error('db down'))).toEqual({ status: 'Fail', output: "Couldn't read the job runs · db down", time: null });
  });
});
