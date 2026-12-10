import { describe, expect, it, vi } from 'vitest';

vi.mock('./db.js', () => ({ getUnderlying: vi.fn(), getOptionPointsSince: vi.fn() }));
vi.mock('./instruments.js', () => ({ getOrFetchInstruments: vi.fn() }));
vi.mock('./oiHistoryJob.js', () => ({ findWorkingAdminSession: vi.fn() }));

const { atmOptions, closedCandles, createLevelTradeStates, nearestFuture } = await import('./levelTrades.js');

const KITE = { apiKey: 'k', accessToken: 't' };
const NOW = new Date('2026-12-09T06:46:30Z'); // Wed 12:16:30 IST: 12:15 settled (20 s after its close), 12:16 not
const MINUTE = 60_000;
const at = (hhmm) => Date.parse(`2026-12-09T${hhmm}:00+05:30`);
const kiteRow = (hhmm, close, volume = 100, oi = 1000) => [`2026-12-09T${hhmm}:00+0530`, close, close + 1, close - 1, close, volume, oi];

const INSTRUMENTS = [
  { instrumentToken: 1, name: 'IDX', instrumentType: 'FUT', expiry: '2026-12-29', tradingsymbol: 'IDXFUT' },
  { instrumentToken: 2, name: 'IDX', instrumentType: 'FUT', expiry: '2027-01-26', tradingsymbol: 'IDXFUT2' },
  { instrumentToken: 11, name: 'IDX', instrumentType: 'CE', strike: 25900, expiry: '2026-12-15', tradingsymbol: 'IDX25900CE' },
  { instrumentToken: 12, name: 'IDX', instrumentType: 'PE', strike: 25900, expiry: '2026-12-15', tradingsymbol: 'IDX25900PE' },
  { instrumentToken: 13, name: 'IDX', instrumentType: 'CE', strike: 25950, expiry: '2026-12-15', tradingsymbol: 'IDX25950CE' },
  { instrumentToken: 14, name: 'IDX', instrumentType: 'PE', strike: 25950, expiry: '2026-12-15', tradingsymbol: 'IDX25950PE' },
  { instrumentToken: 21, name: 'IDX', instrumentType: 'CE', strike: 25900, expiry: '2026-12-08', tradingsymbol: 'OLDCE' },
];

describe('closedCandles', () => {
  it('keeps only the minutes that have closed, with times in epoch ms', () => {
    const rows = [kiteRow('12:14', 25920), kiteRow('12:15', 25921), kiteRow('12:16', 25925)];
    expect(closedCandles(rows, at('12:16') + 30_000)).toEqual([
      { time: at('12:14'), open: 25920, high: 25921, low: 25919, close: 25920, volume: 100, oi: 1000 },
      { time: at('12:15'), open: 25921, high: 25922, low: 25920, close: 25921, volume: 100, oi: 1000 },
    ]);
    expect(closedCandles(undefined, at('12:16'))).toEqual([]);
  });
});

describe('atmOptions and nearestFuture', () => {
  it("pick the nearest expiry's strike nearest the price, and the nearest future", () => {
    expect(atmOptions(INSTRUMENTS, 'IDX', '2026-12-09', 25921)).toMatchObject({ strike: 25900, ce: { instrumentToken: 11 }, pe: { instrumentToken: 12 } });
    expect(atmOptions(INSTRUMENTS, 'IDX', '2026-12-09', 25940)).toMatchObject({ strike: 25950 });
    expect(atmOptions(INSTRUMENTS, 'OTHER', '2026-12-09', 25940)).toBeNull();
    expect(nearestFuture(INSTRUMENTS, 'IDX', '2026-12-09')).toMatchObject({ instrumentToken: 1 });
  });
});

describe('createLevelTradeStates', () => {
  function setup({ underlying = { instrumentToken: 99, isIndex: true }, kite = KITE } = {}) {
    const minuteCandles = vi.fn(async (_kite, token) => (token === 99
      ? [kiteRow('12:14', 25920), kiteRow('12:15', 25921), kiteRow('12:16', 25930)]
      : [kiteRow('12:14', 26060, 500, 12_270_000), kiteRow('12:15', 26066, 400, 12_270_100)]));
    const dayCandles = vi.fn(async () => [['2026-12-07', 0, 25921, 25677, 25921], ['2026-12-08', 0, 26142, 25874, 25935]]);
    const db = {
      getUnderlying: vi.fn(async () => underlying),
      getOptionPointsSince: vi.fn(async () => [
        { timestamp: at('12:15'), token: '11', price: 202, oi: 3_850_000 },
        { timestamp: at('12:16'), token: '11', price: 204, oi: 3_870_000 },
        { timestamp: at('12:16'), token: '12', price: 175, oi: 4_670_000 },
      ]),
    };
    let now = NOW;
    const states = createLevelTradeStates({
      findKiteSession: async () => kite, loadInstruments: async () => INSTRUMENTS, db, minuteCandles, dayCandles, clock: () => now,
    });
    return { states, db, minuteCandles, dayCandles, setNow: (date) => { now = date; } };
  }

  it("reads the settled minute: the index, the future and yesterday's levels, with each snapshot point moved to its own minute", async () => {
    const { states, db } = setup();
    const state = await states.stateOf('IDX');
    expect(state).toMatchObject({ underlying: 'IDX', time: at('12:15'), price: 25921, waiting: null, signal: null });
    expect(state.levels).toEqual(expect.arrayContaining([{ source: 'PreviousClose', price: 25935 }, { source: 'PreviousLow', price: 25874 }]));
    expect(db.getOptionPointsSince).toHaveBeenCalledWith(['11', '12'], at('12:00'));
  });

  it('works an underlying out once a minute however many ask, and again in the next minute', async () => {
    const { states, minuteCandles, dayCandles, setNow } = setup();
    await Promise.all([states.stateOf('IDX'), states.stateOf('IDX')]);
    expect(minuteCandles).toHaveBeenCalledTimes(2);
    setNow(new Date(NOW.getTime() + MINUTE));
    await states.stateOf('IDX');
    expect(minuteCandles).toHaveBeenCalledTimes(4);
    expect(dayCandles).toHaveBeenCalledTimes(1);
  });

  it('says why it has nothing to read', async () => {
    expect((await setup({ underlying: { instrumentToken: 5, isIndex: false } }).states.stateOf('STOCK')).waiting).toBe('Level trades run on indices only');
    expect((await setup({ underlying: null }).states.stateOf('NONE')).waiting).toBe('No price row for this underlying');
    expect((await setup({ kite: null }).states.stateOf('IDX')).waiting).toBe('No admin Kite login on the server');
  });

  it('tries again after a failure instead of keeping it for the minute', async () => {
    const { states, minuteCandles } = setup();
    minuteCandles.mockRejectedValueOnce(new Error('Kite down'));
    await expect(states.stateOf('IDX')).rejects.toThrow('Kite down');
    await expect(states.stateOf('IDX')).resolves.toMatchObject({ time: at('12:15') });
  });
});
