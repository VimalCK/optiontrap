import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  /** trade date → status already in fno_minute_days, per scrip */
  days: {},
  /** what Kite returns per instrument token and date: candle rows */
  kite: {},
  saved: [],
  options: [],
}));

vi.mock('./db.js', () => ({
  getAlwaysSnapshotSymbols: vi.fn(async () => ['NIFTY']),
  getUnderlying: vi.fn(async () => ({ name: 'NIFTY', instrumentToken: 1 })),
  getFnoMinuteDays: vi.fn(async (scrip) => new Map(Object.entries(state.days[scrip] ?? {}))),
  getFnoMinuteOptions: vi.fn(async () => state.options),
  saveFnoMinuteDay: vi.fn(async (day) => { state.saved.push(day); }),
}));
vi.mock('./kiteCandles.js', () => ({
  HISTORICAL_REQUEST_GAP_MS: 0,
  fetchMinuteCandles: vi.fn(async (_kite, token, date) => state.kite[`${token}|${date}`] ?? []),
}));
vi.mock('./oiHistoryJob.js', () => ({ findWorkingAdminSession: vi.fn() }));

const { createMinuteCandleWork, fnoMinuteCandlesJob, optionsAroundRange, reachesClose, toCandles, tradingDaysBackFrom } = await import('./fnoMinuteCandlesJob.js');
const { getFnoMinuteOptions } = await import('./db.js');
const { fetchMinuteCandles } = await import('./kiteCandles.js');

const KITE = { apiKey: 'key', accessToken: 'token', userId: 'ADMIN' };
const candle = (time, close, oi = 1000) => [time, close, close + 5, close - 5, close, 10, oi];
/** A session's index candles: the open and the last minute (15:29 IST), around `price`. */
const session = (date, price) => [candle(`${date}T09:15:00+0530`, price), candle(`${date}T15:29:00+0530`, price + 10)];
const option = (instrumentToken, expiry, strike, contractType = 'CE') => ({ instrumentToken, contractType, strike, expiry });

beforeEach(() => {
  Object.assign(state, { days: {}, kite: {}, saved: [], options: [] });
  vi.clearAllMocks();
});

describe('tradingDaysBackFrom', () => {
  it('walks back over trading days only, skipping weekends and NSE holidays', () => {
    const days = tradingDaysBackFrom('2026-11-30'); // a Monday
    expect([days.next().value, days.next().value, days.next().value]).toEqual(['2026-11-30', '2026-11-27', '2026-11-26']);
    const overHoliday = tradingDaysBackFrom('2026-11-25'); // 24 Nov 2026 is an NSE holiday (Guru Nanak Jayanti)
    expect([overHoliday.next().value, overHoliday.next().value]).toEqual(['2026-11-25', '2026-11-23']);
  });
});

describe('reachesClose', () => {
  it('holds only when the last candle is the 15:29 one', () => {
    expect(reachesClose(session('2026-12-02', 26_000))).toBe(true);
    expect(reachesClose([candle('2026-12-02T09:15:00+0530', 26_000), candle('2026-12-02T14:02:00+0530', 26_000)])).toBe(false);
    expect(reachesClose([])).toBe(false);
  });
});

describe('optionsAroundRange', () => {
  it("takes the given number of each expiry's own listed strikes beyond the day's low and high", () => {
    // far strikes 500 apart, near ones 100 apart, as BANKNIFTY lists them
    const strikes = [57_000, 57_500, 58_000, 58_100, 58_200, 58_300, 58_400, 58_500, 59_000];
    const options = strikes.map((strike, i) => option(i, '2026-12-29', strike));
    const picked = optionsAroundRange(options, 58_150, 58_320, 1).map((o) => o.strike);
    expect(picked).toEqual([58_000, 58_100, 58_200, 58_300, 58_400, 58_500]);
  });

  it('works per expiry and stops at the ends of the chain', () => {
    const options = [option(1, 'A', 100), option(2, 'A', 110), option(3, 'B', 100), option(4, 'B', 200)];
    expect(optionsAroundRange(options, 50, 105, 5).map((o) => o.instrumentToken)).toEqual([1, 2, 3, 4]);
  });
});

describe('toCandles', () => {
  it("maps Kite's rows to table rows of the contract, with a missing OI as null", () => {
    const [row] = toCandles('NIFTY', option(7, '2026-12-08', 26_000), [['2026-12-02T09:15:00+0530', 100, 105, 95, 102, 650, undefined]]);
    expect(row).toEqual({ instrumentToken: 7, contractType: 'CE', strike: 26_000, expiry: '2026-12-08', scrip: 'NIFTY', time: '2026-12-02T09:15:00+0530', open: 100, high: 105, low: 95, close: 102, volume: 650, oi: null });
  });
});

describe('the minute-candle work', () => {
  const run = (date) => createMinuteCandleWork({ wait: async () => {} })({ kite: KITE, date, results: [] });

  it("saves a day: the index and the options around the day's range", async () => {
    state.kite['1|2026-12-02'] = session('2026-12-02', 26_000); // range 25,995 – 26,015; the 20 strikes each side cover the whole chain
    state.options = [25_900, 25_950, 26_000, 26_050, 26_100].map((strike, i) => option(10 + i, '2026-12-08', strike));
    for (const token of [10, 11, 12, 13, 14]) state.kite[`${token}|2026-12-02`] = [candle('2026-12-02T09:15:00+0530', 100)];
    state.days.NIFTY = { '2026-12-01': 'Expired' };

    const outcome = await run('2026-12-02');

    expect(getFnoMinuteOptions).toHaveBeenCalledWith('NIFTY', '2026-12-02', 2);
    expect(state.saved).toHaveLength(1);
    expect(state.saved[0]).toMatchObject({ scrip: 'NIFTY', tradeDate: '2026-12-02', status: 'Fetched', contracts: 6 });
    expect(state.saved[0].candles.map((c) => c.instrumentToken)).toEqual([1, 1, 10, 11, 12, 13, 14]);
    expect(state.saved[0].candles[0]).toMatchObject({ contractType: 'SPOT', strike: null, expiry: null, close: 26_000 });
    expect(outcome.summary).toBe('7 candles');
  });

  it('skips days already handled and fills the gap between them', async () => {
    state.days.NIFTY = { '2026-12-02': 'Fetched', '2026-11-30': 'Fetched', '2026-11-27': 'Expired' };
    state.kite['1|2026-12-01'] = session('2026-12-01', 26_000);
    state.options = [option(11, '2026-12-08', 26_000)];
    state.kite['11|2026-12-01'] = [candle('2026-12-01T09:15:00+0530', 100)];

    await run('2026-12-02');

    expect(state.saved.map((d) => [d.tradeDate, d.status])).toEqual([['2026-12-01', 'Fetched']]);
  });

  it('records a past day without index candles as no session and goes on to older days', async () => {
    state.days.NIFTY = { '2026-12-02': 'Fetched', '2026-11-30': 'Expired' };

    await run('2026-12-02');

    expect(state.saved.map((d) => [d.tradeDate, d.status])).toEqual([['2026-12-01', 'NoSession']]);
  });

  it('stops walking back at the first past day whose contracts Kite no longer has, and records it', async () => {
    for (const date of ['2026-12-02', '2026-12-01', '2026-11-30']) state.kite[`1|${date}`] = session(date, 26_000);
    state.options = [option(11, '2026-12-08', 26_000)];
    state.kite['11|2026-12-02'] = [candle('2026-12-02T09:15:00+0530', 100)];

    await run('2026-12-02');

    expect(state.saved.map((d) => [d.tradeDate, d.status])).toEqual([['2026-12-02', 'Fetched'], ['2026-12-01', 'Expired']]);
  });

  it('never records today from an incomplete reply: saves the older days, then fails so the next check retries today', async () => {
    state.kite['1|2026-12-02'] = []; // Kite processing the day
    state.kite['1|2026-12-01'] = session('2026-12-01', 26_000);
    state.options = [option(11, '2026-12-08', 26_000)];
    state.kite['11|2026-12-01'] = [candle('2026-12-01T09:15:00+0530', 100)];
    state.days.NIFTY = { '2026-11-30': 'Expired' };

    await expect(run('2026-12-02')).rejects.toThrow('no complete candles for 2026-12-02');
    expect(state.saved.map((d) => [d.tradeDate, d.status])).toEqual([['2026-12-01', 'Fetched']]);
  });

  it("treats today's index without option candles as not ready, not as gone", async () => {
    state.kite['1|2026-12-02'] = session('2026-12-02', 26_000);
    state.options = [option(11, '2026-12-08', 26_000)];
    state.days.NIFTY = { '2026-12-01': 'Expired' };

    await expect(run('2026-12-02')).rejects.toThrow('no complete candles');
    expect(state.saved).toEqual([]);
  });

  it('saves nothing for a day when Kite fails part-way, so a later run fetches it again', async () => {
    state.options = [option(11, '2026-12-08', 26_000), option(12, '2026-12-08', 26_000, 'PE')];
    vi.mocked(fetchMinuteCandles)
      .mockResolvedValueOnce(session('2026-12-02', 26_000))
      .mockResolvedValueOnce([candle('2026-12-02T09:15:00+0530', 100)])
      .mockRejectedValueOnce(new Error('fetch failed'));

    await expect(run('2026-12-02')).rejects.toThrow('fetch failed');
    expect(state.saved).toEqual([]);
  });
});

describe('the schedule', () => {
  it('checks every 5 minutes from 17:00 IST, every day', () => {
    const daily = vi.fn();
    fnoMinuteCandlesJob.start(/** @type {any} */ ({ market: { daily } }));
    expect(daily).toHaveBeenCalledWith(17 * 60, 5 * 60 * 1000, expect.any(Function));
  });

  it('never runs where SAVE_FNO_MINUTE_CANDLES is off (production by default), and says so on Diagnostics', async () => {
    vi.resetModules();
    vi.doMock('./serverConfig.js', () => ({ SAVE_FNO_MINUTE_CANDLES: false }));
    const { fnoMinuteCandlesJob: offJob } = await import('./fnoMinuteCandlesJob.js');
    const daily = vi.fn();

    offJob.start(/** @type {any} */ ({ market: { daily } }));

    expect(daily).not.toHaveBeenCalled();
    expect(await offJob.report()).toEqual([{ name: '1-minute snapshots', status: 'Pass', output: 'Off on this server', time: null }]);
    vi.doUnmock('./serverConfig.js');
  });
});
