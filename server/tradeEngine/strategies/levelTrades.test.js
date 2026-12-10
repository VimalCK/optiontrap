import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db.js', () => ({ getUnderlyings: vi.fn() }));
vi.mock('../../levelTrades.js', () => ({ SETTLE_MS: 20_000, levelTradeStates: { stateOf: vi.fn() } }));

const { createLevelTradesStrategy, stateSetups } = await import('./levelTrades.js');

const at = (hhmmss) => new Date(`2026-12-09T${hhmmss}+05:30`);
const SIGNAL = {
  setup: 'LevelBounce', optionType: 'CE', instrumentToken: 11, strike: 25900, time: at('12:15:00').getTime(),
  level: { source: 'OpeningLow', price: 25913 }, reasons: ['Floor at 25913 (opening low)', 'bottom wick 6 pts'],
};
const state = (underlying, signal = SIGNAL) => ({ underlying, time: SIGNAL.time, price: 25921, levels: [], signal, waiting: null });

describe('stateSetups', () => {
  it('turns each signal into a buy of its option, with a reason and a key for the day', () => {
    expect(stateSetups([state('IDX'), state('OTHER', null)])).toEqual([{
      underlying: 'IDX',
      key: '2026-12-09|IDX|LevelBounce|CE|OpeningLow|25913',
      instrumentToken: 11,
      side: 'BUY',
      setup: 'LevelBounce',
      reason: 'Level bounce · buy 25900 CE · Floor at 25913 (opening low) · bottom wick 6 pts',
    }]);
  });
});

describe('createLevelTradesStrategy', () => {
  it('gives every setup the user can place, as plain signals', () => {
    const strategy = createLevelTradesStrategy();
    const setups = stateSetups([state('IDX')]);
    expect(strategy.select(setups, {}, { allows: () => true })).toEqual([
      { instrumentToken: 11, side: 'BUY', reason: setups[0].reason, setup: 'LevelBounce' },
    ]);
    expect(strategy.select(setups, {}, { allows: () => false })).toEqual([]);
  });

  function setup(start = at('12:15:10')) {
    let now = start;
    const db = { getUnderlyings: vi.fn(async () => [
      { name: 'IDX', isIndex: true, alwaysSnapshot: true },
      { name: 'WATCHED', isIndex: true, alwaysSnapshot: false },
      { name: 'STOCK', isIndex: false, alwaysSnapshot: true },
    ]) };
    const states = { stateOf: vi.fn(async (name) => state(name)) };
    const strategy = createLevelTradesStrategy({ db, states, clock: () => now });
    const handlers = [];
    const submit = vi.fn(async () => {});
    const logs = [];
    strategy.start({ market: { every: (ms, fn) => handlers.push({ ms, fn }) }, services: { signals: { submit } }, log: (event, details) => logs.push([event, details]) });
    return { submit, states, logs, interval: handlers[0].ms, check: () => handlers[0].fn(), setNow: (date) => { now = date; } };
  }

  it('checks every 10 seconds and skips the minute it started in, so a restart never trades it again', async () => {
    const run = setup();
    expect(run.interval).toBe(10_000);
    await run.check();
    expect(run.submit).not.toHaveBeenCalled();
  });

  it("reads the always-snapshot indices once a minute has settled, and hands each signal over once a day", async () => {
    const run = setup();
    run.setNow(at('12:16:25'));
    await run.check();
    expect(run.states.stateOf.mock.calls.map(([name]) => name)).toEqual(['IDX']);
    expect(run.submit).toHaveBeenCalledWith('level-trades', [expect.objectContaining({ key: '2026-12-09|IDX|LevelBounce|CE|OpeningLow|25913' })]);

    await run.check();
    run.setNow(at('12:17:25'));
    await run.check();
    expect(run.submit).toHaveBeenCalledTimes(1);

    run.setNow(new Date(at('12:17:25').getTime() + 24 * 3600_000));
    await run.check();
    expect(run.submit).toHaveBeenCalledTimes(2);
  });

  it('logs an index it could not read and goes on with the others', async () => {
    const run = setup();
    run.states.stateOf.mockRejectedValueOnce(new Error('Kite down'));
    run.setNow(at('12:16:25'));
    await run.check();
    expect(run.logs).toEqual([['skipped index', { underlying: 'IDX', reason: 'Kite down' }]]);
    expect(run.submit).not.toHaveBeenCalled();
  });
});
