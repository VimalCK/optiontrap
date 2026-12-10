import { describe, it, expect, vi } from 'vitest';

// Keep the real database, Kite session lookup and instrument list out of the default dependencies.
vi.mock('../../db.js', () => ({
  getLatestOiSnapshotTimestamp: vi.fn(), getTodayOiSnapshots: vi.fn(), getUnderlyings: vi.fn(), getUnderlying: vi.fn(), getOptionPointsSince: vi.fn(),
}));
vi.mock('../../oiHistoryJob.js', () => ({ findWorkingAdminSession: vi.fn() }));
vi.mock('../../instruments.js', () => ({ getOrFetchInstruments: vi.fn() }));

const { createExpiryCallSellStrategy, expiryCallSellStrategy, underlyingSetups } = await import('./expiryCallSell.js');
const { StrategyId } = await import('./index.js');
const { SetupPattern } = await import('../../../shared/analysisEnums.js');
const { defaultAutomationConfig, withStrategyActive } = await import('../../../shared/automation.js');

const EXPIRY_NOON = new Date('2026-11-10T06:30:00Z'); // Tue 12:00 IST, the nearest expiry's day
const NOON = EXPIRY_NOON;
const SPOT_TOKEN = 900;
const STRIKES = Array.from({ length: 21 }, (_, i) => 24000 + (i - 10) * 50);
const option = (strike, type, expiry, i) => ({
  instrumentToken: (expiry === '2026-11-10' ? 1000 : 5000) + i * 2 + (type === 'CE' ? 0 : 1),
  tradingsymbol: `X${expiry}${strike}${type}`, name: 'X', exchange: 'NFO', instrumentType: type, strike, expiry,
});
// The nearest expiry, a later one, and one already past.
const options = ['2026-11-10', '2026-11-17', '2026-11-03'].flatMap((expiry) =>
  STRIKES.flatMap((strike, i) => ['CE', 'PE'].map((type) => option(strike, type, expiry, i))));
const nearest = options.filter((o) => o.expiry === '2026-11-10');
const ceToken = (strike) => nearest.find((o) => o.strike === strike && o.instrumentType === 'CE').instrumentToken;

/** The day's first snapshot (09:20 IST on expiry day): spot 24010, calls cheaper the further above it. */
const FIRST = (() => {
  const prices = { [SPOT_TOKEN]: 24010 };
  for (const o of nearest) prices[o.instrumentToken] = o.instrumentType === 'CE' ? Math.max(1, 120 - (o.strike - 24000) * 0.4) : 50;
  return { timestamp: Date.parse('2026-11-10T03:50:00Z'), timeLabel: '09:20', data: {}, prices };
})();
const snapshots = [FIRST];
const input = { now: NOON, snapshots, instruments: options, underlyings: [{ name: 'X', instrumentToken: SPOT_TOKEN, isIndex: true }] };

describe('underlyingSetups', () => {
  const setups = underlyingSetups({ name: 'X', instrumentToken: SPOT_TOKEN }, options, input);

  it("sells the card's call at the day's first snapshot: the one priced nearest 0.075% of spot", () => {
    // 0.075% of 24010 is 18.0; the 24250 CE is priced 20, the 24300 CE 1.
    expect(setups).toEqual([{
      underlying: 'X',
      instrumentToken: ceToken(24250),
      side: 'SELL',
      setup: SetupPattern.ExpiryCallSell,
      reason: 'Expiry call sell · 24250 CE at ₹20.00 (09:20) · stop ₹50.00 (2.5×), else hold to the close',
    }]);
  });

  it('enters only on the first snapshot, so a later one never trades again', () => {
    const later = { ...FIRST, timestamp: FIRST.timestamp + 600_000, timeLabel: '09:30' };
    expect(underlyingSetups({ name: 'X', instrumentToken: SPOT_TOKEN }, options, { ...input, snapshots: [FIRST, later] })).toEqual([]);
  });

  it('has nothing on a day that is not its expiry day', () => {
    expect(underlyingSetups({ name: 'X', instrumentToken: SPOT_TOKEN }, options, { ...input, now: new Date('2026-11-09T06:30:00Z') })).toEqual([]);
  });

  it("has nothing when the underlying's spot is not in the snapshot, or it has no expiry left", () => {
    expect(underlyingSetups({ name: 'X', instrumentToken: 999 }, options, input)).toEqual([]);
    expect(underlyingSetups({ name: 'X', instrumentToken: SPOT_TOKEN }, options.filter((o) => o.expiry === '2026-11-03'), input)).toEqual([]);
  });
});

describe('expiryCallSellStrategy', () => {
  const prepared = [
    { underlying: 'X', instrumentToken: 1, side: 'SELL', setup: SetupPattern.ExpiryCallSell, reason: 'X 1' },
    { underlying: 'Y', instrumentToken: 4, side: 'SELL', setup: SetupPattern.ExpiryCallSell, reason: 'Y 4' },
  ];

  it('gives every signal it can place for the user, with just the instrument, side, reason and setup', () => {
    expect(expiryCallSellStrategy.select(prepared, {}, { allows: (s) => s.instrumentToken !== 4 }))
      .toEqual([{ instrumentToken: 1, side: 'SELL', reason: 'X 1', setup: SetupPattern.ExpiryCallSell }]);
  });

  it('prepares the signal for each snapshotted underlying with options', () => {
    const setups = expiryCallSellStrategy.prepare({
      ...input,
      underlyings: [...input.underlyings, { name: 'NO-OPTIONS', instrumentToken: 77, isIndex: false }, { name: 'X2', instrumentToken: null, isIndex: false }],
    });
    expect(setups).toEqual(underlyingSetups({ name: 'X', instrumentToken: SPOT_TOKEN }, nearest, input));
    expect(setups).toHaveLength(1);
  });
});

describe('expiryCallSellStrategy running on the market clock', () => {
  const ADMIN_KITE = { apiKey: 'key', accessToken: 'token' };

  /** A strategy on a fake market clock and signals service, with the latest snapshot time to change. */
  function setup({ kite = ADMIN_KITE } = {}) {
    const state = { latest: 1000 };
    const db = {
      getLatestOiSnapshotTimestamp: vi.fn(async () => state.latest),
      getTodayOiSnapshots: vi.fn(async () => snapshots),
      getUnderlyings: vi.fn(async () => input.underlyings),
    };
    const loadInstruments = vi.fn(async () => options);
    const strategy = createExpiryCallSellStrategy({ db, findKiteSession: async () => kite, loadInstruments, clock: () => NOON });
    const handlers = { open: [], every: [] };
    const submit = vi.fn(async () => {});
    const logs = [];
    strategy.start({
      market: { isOpen: () => true, onOpen: (fn) => handlers.open.push(fn), onClose: () => () => {}, every: (ms, fn) => handlers.every.push({ ms, fn }) },
      services: { signals: { submit } },
      log: (event, details) => logs.push([event, details]),
    });
    return {
      state, submit, logs, loadInstruments,
      open: () => Promise.all(handlers.open.map((fn) => fn())),
      check: () => Promise.all(handlers.every.map(({ fn }) => fn())),
      interval: handlers.every[0].ms,
    };
  }

  it('looks for a new snapshot every 30 seconds', () => {
    expect(setup().interval).toBe(30_000);
  });

  it('marks the latest snapshot seen at the open, so a restart never trades it again', async () => {
    const run = setup();
    await run.open();
    await run.check();
    expect(run.submit).not.toHaveBeenCalled();
  });

  it('works out each new snapshot once and hands it to the signals service, with its id', async () => {
    const run = setup();
    await run.open();
    run.state.latest = 2000;
    await run.check();
    await run.check();
    expect(run.submit).toHaveBeenCalledTimes(1);
    expect(run.submit).toHaveBeenCalledWith(StrategyId.ExpiryCallSell, expiryCallSellStrategy.prepare(input));
    expect(run.loadInstruments).toHaveBeenCalledWith('key', 'token');
  });

  it('does nothing before the first snapshot of the day', async () => {
    const run = setup();
    run.state.latest = null;
    await run.open();
    await run.check();
    expect(run.submit).not.toHaveBeenCalled();
  });

  it('skips a new snapshot, logging why, when no admin is logged in to Kite for the instrument list', async () => {
    const run = setup({ kite: null });
    await run.open();
    run.state.latest = 2000;
    await run.check();
    expect(run.submit).not.toHaveBeenCalled();
    expect(run.logs).toEqual([['skipped snapshot', { reason: 'no admin Kite login for the instrument list' }]]);
  });
});

describe('expiryCallSellStrategy defaults', () => {
  it('has no settings of its own, so the strategy can be switched on straight away', () => {
    const config = defaultAutomationConfig([expiryCallSellStrategy]);
    expect(config.strategies[expiryCallSellStrategy.id].params).toEqual({});
    expect(withStrategyActive(config, expiryCallSellStrategy, true).config?.strategies[expiryCallSellStrategy.id].active).toBe(true);
  });
});
