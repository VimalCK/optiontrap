import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { marketDayStartMs } from '../shared/marketTime.js';
import { SnapshotContractType } from '../shared/analysisEnums.js';
import { runPlugin } from './pluginHost/runPlugin.fixture.js';

const state = vi.hoisted(() => ({
  saves: [], // saveOiSnapshot arguments, in order (the fake oi_snapshots table)
  candles: {}, // Kite 1-minute candles by token, for the recent-minutes fill
  candleRequests: [], // tokens of the candle requests made
  always: [], // underlyings marked always_snapshot in Settings
  admin: { apiKey: 'key', accessToken: 'token', userId: 'ADMIN' },
}));

vi.mock('./db.js', () => ({
  getAlwaysSnapshotSymbols: async () => [...state.always],
  // Tokens in today's (market-day) snapshots, like the real query.
  getTodayOiSnapshotTokens: async () => [...new Set(state.saves
    .filter((snap) => snap.timestamp >= marketDayStartMs())
    .flatMap((snap) => Object.keys(snap.data)))],
  saveOiSnapshot: async (snapshot) => { state.saves.push(snapshot); },
  // The tokens of each saved row (by minute) from `from` to `to`, like the real query.
  getOiSnapshotTokensBetween: async (from, to) => {
    const byRow = new Map();
    for (const snap of state.saves) {
      const rowTime = Math.floor(snap.timestamp / 60000) * 60000;
      if (rowTime < from || rowTime > to) continue;
      byRow.set(rowTime, new Set([...(byRow.get(rowTime) ?? []), ...Object.keys(snap.data)]));
    }
    return byRow;
  },
  // Each underlying's price row, as in the instruments table.
  getUnderlyings: async () => Object.entries(SPOT_ROWS).map(([name, row]) => ({ name, ...row })),
}));

vi.mock('./oiHistoryJob.js', () => ({
  findWorkingAdminSession: async () => state.admin,
}));

// Five strikes per underlying, CE and PE, one expiry after the test dates.
const UNDERLYINGS = { NIFTY: 24000, BANKNIFTY: 52000, RELIANCE: 1400, HDFCBANK: 1700 };
const SPOT_ROWS = {
  NIFTY: { instrumentToken: 9001, exchange: 'NSE', tradingsymbol: 'NIFTY 50' },
  BANKNIFTY: { instrumentToken: 9002, exchange: 'NSE', tradingsymbol: 'NIFTY BANK' },
  RELIANCE: { instrumentToken: 9003, exchange: 'NSE', tradingsymbol: 'RELIANCE' },
  HDFCBANK: { instrumentToken: 9004, exchange: 'NSE', tradingsymbol: 'HDFCBANK' },
};
const SPOT_KEYS = Object.fromEntries(Object.entries(SPOT_ROWS).map(([name, row]) => [name, `${row.exchange}:${row.tradingsymbol}`]));
const tokenSymbol = new Map();
const INSTRUMENTS = Object.entries(UNDERLYINGS).flatMap(([name, spot], u) => [-2, -1, 0, 1, 2].flatMap((step, s) =>
  ['CE', 'PE'].map((type, t) => {
    const instrumentToken = 1000 * (u + 1) + 10 * s + t;
    tokenSymbol.set(String(instrumentToken), name);
    const strike = spot + step * 100;
    return { exchange: 'NFO', name, instrumentType: type, instrumentToken, tradingsymbol: `${name}${strike}${type}`, strike, expiry: '2026-11-24' };
  })));

vi.mock('./instruments.js', () => ({ getOrFetchInstruments: async () => INSTRUMENTS }));

/** Option tradingsymbols whose order book is empty (no bids or asks), and that never traded. */
const EMPTY_BOOK = new Set();

/** Kite /quote: spot keys get a price; option keys get OI, price, volume, close, best bid/ask and trade time. Kite
 * historical: the token's candles from state.candles starting from `from` up to, but not including, `to`, as Kite does. */
async function fakeKiteFetch(url) {
  const historical = /\/instruments\/historical\/(\d+)\/minute/.exec(url);
  if (historical) {
    state.candleRequests.push(Number(historical[1]));
    const params = new URL(url).searchParams;
    const [from, to] = ['from', 'to'].map((name) => params.get(name).slice(11));
    const candles = (state.candles[historical[1]] ?? []).filter(([time]) => time.slice(11, 19) >= from && time.slice(11, 19) < to);
    return { ok: true, status: 200, json: async () => ({ data: { candles } }) };
  }
  const keys = new URL(url).searchParams.getAll('i');
  const data = {};
  for (const key of keys) {
    const spotOf = Object.keys(SPOT_KEYS).find((name) => SPOT_KEYS[name] === key);
    data[key] = spotOf
      ? { last_price: UNDERLYINGS[spotOf] }
      : EMPTY_BOOK.has(key)
        ? { oi: 5000, last_price: 100, volume: 0, ohlc: { close: 90 }, depth: { buy: [{ price: 0, quantity: 0 }], sell: [{ price: 0, quantity: 0 }] } }
        : { oi: 5000, last_price: 100, volume: 200, ohlc: { close: 90 }, last_trade_time: '2026-11-03 10:01:30',
            depth: { buy: [{ price: 99.5, quantity: 75 }], sell: [{ price: 100.5, quantity: 150 }] } };
  }
  return { ok: true, status: 200, json: async () => ({ data }) };
}

const symbolsIn = (snapshot) => [...new Set(Object.keys(snapshot.data).map((t) => tokenSymbol.get(t)))].sort();

// IST is UTC+05:30. Tue 3 Nov 2026 is a trading day.
const ist = (hhmm, date = '2026-11-03') => new Date(`${date}T${hhmm}:00+05:30`);

let scheduler;
let stop;

beforeEach(async () => {
  state.saves.length = 0;
  state.candles = {};
  state.candleRequests.length = 0;
  EMPTY_BOOK.clear();
  state.always = ['NIFTY', 'BANKNIFTY'];
  state.admin = { apiKey: 'key', accessToken: 'token', userId: 'ADMIN' };
  vi.useFakeTimers({ now: ist('10:02') });
  vi.stubGlobal('fetch', vi.fn(fakeKiteFetch));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.resetModules(); // fresh scheduler state (cached session, last slot) per test
  scheduler = await import('./oiSnapshotJob.js');
});

afterEach(() => {
  stop?.();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function startScheduler() {
  stop = await runPlugin(scheduler.oiSnapshotJob);
  await vi.advanceTimersByTimeAsync(0);
}

describe('picking a symbol in the Option Analyzer', () => {
  it('watches RELIANCE then HDFCBANK picked straight after, each with an immediate first snapshot', async () => {
    expect(await scheduler.watchOiSnapshotSymbol('RELIANCE')).toEqual({ captured: 10 });
    expect(await scheduler.watchOiSnapshotSymbol('HDFCBANK')).toEqual({ captured: 10 });

    expect(state.saves.map(symbolsIn)).toEqual([['RELIANCE'], ['HDFCBANK']]);
  });

  it('does not take an extra snapshot for NIFTY, BANKNIFTY or an already-watched stock', async () => {
    expect(await scheduler.watchOiSnapshotSymbol('NIFTY')).toEqual({ captured: 0 });
    expect(await scheduler.watchOiSnapshotSymbol('BANKNIFTY')).toEqual({ captured: 0 });
    await scheduler.watchOiSnapshotSymbol('RELIANCE');
    expect(await scheduler.watchOiSnapshotSymbol('RELIANCE')).toEqual({ captured: 0 });

    expect(state.saves.map(symbolsIn)).toEqual([['RELIANCE']]);
  });

  it('takes no snapshot while the market is closed, so the stock is not watched', async () => {
    vi.setSystemTime(ist('09:00')); // pre-open
    expect(await scheduler.watchOiSnapshotSymbol('RELIANCE')).toEqual({ captured: 0 });

    vi.setSystemTime(ist('09:14'));
    await startScheduler();
    await vi.advanceTimersByTimeAsync(60 * 1000); // 09:15 round
    expect(state.saves.map(symbolsIn)).toEqual([['BANKNIFTY', 'NIFTY']]);
  });
});

describe('the minute rounds', () => {
  it('always snapshots NIFTY and BANKNIFTY, with no symbol picked', async () => {
    await startScheduler();

    expect(state.saves.map(symbolsIn)).toEqual([['BANKNIFTY', 'NIFTY']]);
    expect(state.saves[0].timeLabel).toBe('10:02');
  });

  it("stores each symbol's own spot price under its price instrument's token", async () => {
    await startScheduler();
    await scheduler.watchOiSnapshotSymbol('RELIANCE');

    const [round, reliance] = state.saves;
    expect(round.prices).toMatchObject({ 9001: 24000, 9002: 52000 });
    expect(reliance.prices).toMatchObject({ 9003: 1400 });
    expect(reliance.prices).not.toHaveProperty('9001');
    expect(reliance).not.toHaveProperty('spot');
  });

  it("stores each option's best bid, best ask and last trade time, and none for an empty order book", async () => {
    EMPTY_BOOK.add('NFO:NIFTY24000CE');
    await startScheduler();

    const [round] = state.saves;
    const traded = String(INSTRUMENTS.find((i) => i.tradingsymbol === 'NIFTY24100CE').instrumentToken);
    const empty = String(INSTRUMENTS.find((i) => i.tradingsymbol === 'NIFTY24000CE').instrumentToken);
    expect(round.bids[traded]).toBe(99.5);
    expect(round.asks[traded]).toBe(100.5);
    expect(round.tradeTimes[traded]).toBe(Date.parse('2026-11-03T04:31:30Z')); // 10:01:30 IST
    expect(round.bids).not.toHaveProperty(empty);
    expect(round.asks).not.toHaveProperty(empty);
    expect(round.tradeTimes).not.toHaveProperty(empty);
    expect(round.data).toHaveProperty(empty); // its OI is still stored
    expect(round.bids).not.toHaveProperty('9001'); // spot rows: last price only
  });

  it('says what every token is, for every underlying captured: options and spot rows', async () => {
    await startScheduler();
    await scheduler.watchOiSnapshotSymbol('RELIANCE');

    const [round, reliance] = state.saves;
    const option = INSTRUMENTS.find((i) => i.tradingsymbol === 'BANKNIFTY52100PE');
    expect(round.contracts[option.instrumentToken]).toEqual({ symbol: 'BANKNIFTY52100PE', underlying: 'BANKNIFTY', type: 'PE', strike: 52100, expiry: '2026-11-24' });
    expect(round.contracts[9001]).toEqual({ symbol: 'NIFTY 50', underlying: 'NIFTY', type: SnapshotContractType.SPOT });
    expect(Object.keys(round.contracts).sort()).toEqual([...Object.keys(round.prices)].sort()); // every token saved is described
    expect(reliance.contracts[9003]).toEqual({ symbol: 'RELIANCE', underlying: 'RELIANCE', type: SnapshotContractType.SPOT });
    expect(Object.values(reliance.contracts).filter((c) => c.type !== SnapshotContractType.SPOT)).toHaveLength(10);
    expect(Object.values(reliance.contracts).every((c) => c.underlying === 'RELIANCE')).toBe(true);
  });

  it('snapshots a symbol ticked in Settings from the next round', async () => {
    await startScheduler(); // 10:02 round
    state.always = ['NIFTY', 'BANKNIFTY', 'RELIANCE'];

    await vi.advanceTimersByTimeAsync(60 * 1000); // 10:03, the next round
    expect(symbolsIn(state.saves.at(-1))).toEqual(['BANKNIFTY', 'NIFTY', 'RELIANCE']);
  });

  it('keeps a symbol unticked in Settings for the rest of the day, then stops it the next day', async () => {
    await startScheduler(); // 10:02 round
    state.always = ['NIFTY'];

    await vi.advanceTimersByTimeAsync(8 * 60 * 1000); // 10:10: already snapshotted today
    expect(symbolsIn(state.saves.at(-1))).toEqual(['BANKNIFTY', 'NIFTY']);

    vi.setSystemTime(ist('10:00', '2026-11-04')); // next trading day
    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect(symbolsIn(state.saves.at(-1))).toEqual(['NIFTY']);
  });

  it('keeps snapshotting a symbol after the user switches away from it', async () => {
    await startScheduler(); // 10:02 round: NIFTY, BANKNIFTY
    vi.setSystemTime(ist('10:05'));
    await scheduler.watchOiSnapshotSymbol('RELIANCE');
    await scheduler.watchOiSnapshotSymbol('HDFCBANK'); // switched straight away

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000); // to 10:10:01, the next round's first check

    const round = state.saves.at(-1);
    expect(round.timeLabel).toBe('10:10');
    expect(symbolsIn(round)).toEqual(['BANKNIFTY', 'HDFCBANK', 'NIFTY', 'RELIANCE']);
  });

  it('saves once a minute although it checks several times a minute', async () => {
    await startScheduler();                           // 10:02
    await vi.advanceTimersByTimeAsync(50 * 1000);     // 10:02:50, same minute
    expect(state.saves.map((snap) => snap.timeLabel)).toEqual(['10:02']);

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000); // to 10:05:50
    expect(state.saves.map((snap) => snap.timeLabel)).toEqual(['10:02', '10:03', '10:04', '10:05']);
  });

  it('watches picked stocks only for that day; the next day is NIFTY and BANKNIFTY again', async () => {
    await scheduler.watchOiSnapshotSymbol('HDFCBANK');
    await scheduler.watchOiSnapshotSymbol('RELIANCE');

    vi.setSystemTime(ist('10:00', '2026-11-04')); // next trading day
    await startScheduler();

    expect(symbolsIn(state.saves.at(-1))).toEqual(['BANKNIFTY', 'NIFTY']);
  });

  it('takes no snapshots outside market hours', async () => {
    vi.setSystemTime(ist('09:00'));
    await startScheduler();
    await vi.advanceTimersByTimeAsync(14 * 60 * 1000); // to 09:14
    expect(state.saves).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(60 * 1000);      // 09:15, market opens
    expect(state.saves).toHaveLength(1);
  });

  it('takes no snapshots on an exchange holiday', async () => {
    vi.setSystemTime(ist('11:00', '2026-11-10'));
    await startScheduler();
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(state.saves).toHaveLength(0);
  });

  it('waits without an admin Kite session, then starts once one exists', async () => {
    state.admin = null;
    await startScheduler();
    await vi.advanceTimersByTimeAsync(3 * 60 * 1000); // 10:05
    expect(state.saves).toHaveLength(0);

    state.admin = { apiKey: 'key', accessToken: 'token', userId: 'ADMIN' };
    await vi.advanceTimersByTimeAsync(10 * 1000);     // the next check, once admin has logged in
    expect(state.saves.map(symbolsIn)).toEqual([['BANKNIFTY', 'NIFTY']]);
  });
});

describe('filling the last 5 minutes from Kite candles', () => {
  /** Kite 1-minute candles starting at each IST time, with an OI of `oi`. */
  const candlesAt = (times, oi) => times.map((hhmm) => [`2026-11-03T${hhmm}:00+0530`, 100, 101, 99, 100.5, 10, oi]);
  const optionTokens = (name) => INSTRUMENTS.filter((i) => i.name === name).map((i) => String(i.instrumentToken));
  const giveCandles = (names, times, oi) => {
    for (const token of names.flatMap(optionTokens)) state.candles[token] = candlesAt(times, oi);
  };
  /** Time for every candle request of a fill, at Kite's 3 a second. */
  const FILL_MS = 30 * 1000;
  const filledLabels = (name) => state.saves.filter((snap) => !snap.volumes && symbolsIn(snap).includes(name)).map((snap) => snap.timeLabel);

  it('fills the 5 minutes before a late first snapshot, for every symbol, with OI from the candle before each row', async () => {
    vi.setSystemTime(ist('12:15'));
    giveCandles(['NIFTY', 'BANKNIFTY'], ['12:09', '12:10', '12:11', '12:12', '12:13', '12:14'], 7000);
    await startScheduler();
    await vi.advanceTimersByTimeAsync(FILL_MS);

    expect(filledLabels('NIFTY')).toEqual(['12:10', '12:11', '12:12', '12:13', '12:14']);
    expect(filledLabels('BANKNIFTY')).toEqual(['12:10', '12:11', '12:12', '12:13', '12:14']);
    const first = state.saves.find((snap) => !snap.volumes);
    expect(first.timestamp).toBe(ist('12:10').getTime());
    expect(Object.values(first.data).every((oi) => oi === 7000)).toBe(true);
    expect(first.prices[optionTokens('NIFTY')[0]]).toBe(100.5);
  });

  it('fills a single missing minute (Kite leaves out the candle at the end time asked for)', async () => {
    await startScheduler(); // 10:02
    await vi.advanceTimersByTimeAsync(FILL_MS);
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000); // live rows to 10:06
    const gap = state.saves.findIndex((snap) => snap.timeLabel === '10:05');
    state.saves.splice(gap, 1); // 10:05's row lost (a restart)
    giveCandles(['NIFTY', 'BANKNIFTY'], ['10:04'], 8000);

    await vi.advanceTimersByTimeAsync(60 * 1000 + FILL_MS); // 10:07: 10:02–10:06 are recent

    expect(filledLabels('NIFTY')).toEqual(['10:05']);
  });

  it('asks again at the next capture for a minute Kite had nothing for, while it is still recent', async () => {
    vi.setSystemTime(ist('12:15'));
    await startScheduler(); // no candles yet: nothing filled
    await vi.advanceTimersByTimeAsync(FILL_MS);
    expect(filledLabels('NIFTY')).toEqual([]);

    giveCandles(['NIFTY'], ['12:10', '12:11', '12:12', '12:13', '12:14'], 7000);
    await vi.advanceTimersByTimeAsync(60 * 1000); // 12:16: 12:11–12:15 recent; 12:15 is a live row

    expect(filledLabels('NIFTY')).toEqual(['12:11', '12:12', '12:13', '12:14']);
  });

  it('fills the minutes recent when the fill runs, not when it was queued behind another', async () => {
    vi.setSystemTime(new Date(ist('12:15').getTime() + 55 * 1000)); // 12:15:55, a late first snapshot
    giveCandles(['NIFTY', 'BANKNIFTY', 'RELIANCE'], ['12:09', '12:10', '12:11', '12:12', '12:13', '12:14', '12:15'], 7000);
    await startScheduler(); // its fill runs into 12:16
    await scheduler.watchOiSnapshotSymbol('RELIANCE'); // opened at once: its fill waits behind, and starts after 12:16

    await vi.advanceTimersByTimeAsync(2 * FILL_MS);

    // 12:11–12:15 were recent once it ran (not 12:10–12:14 when queued); 12:15 already holds its live first snapshot.
    expect(filledLabels('RELIANCE')).toEqual(['12:11', '12:12', '12:13', '12:14']);
  });

  it('asks Kite for nothing once the recent minutes are saved', async () => {
    await startScheduler(); // 10:02: 09:57–10:01 are missing, so it keeps asking while they are recent
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000); // to 10:07: 10:02–10:06 are all live rows
    state.candleRequests.length = 0;

    await vi.advanceTimersByTimeAsync(60 * 1000); // 10:08
    expect(state.candleRequests).toHaveLength(0);
  });

  it("fills a stock opened in the analyzer: its last minutes, and no other symbol's", async () => {
    await startScheduler(); // 10:02
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000); // to 10:08, a live row each minute
    state.candleRequests.length = 0;
    giveCandles(['RELIANCE'], ['10:02', '10:03', '10:04', '10:05', '10:06', '10:07'], 900);

    await scheduler.watchOiSnapshotSymbol('RELIANCE');
    await vi.advanceTimersByTimeAsync(FILL_MS);

    const relianceTokens = new Set([...optionTokens('RELIANCE'), '9003'].map(Number));
    expect(state.candleRequests.every((token) => relianceTokens.has(token))).toBe(true);
    expect(filledLabels('RELIANCE')).toEqual(['10:03', '10:04', '10:05', '10:06', '10:07']);
  });

  it('fills nothing from before the open', async () => {
    vi.setSystemTime(ist('09:14'));
    await startScheduler();
    await vi.advanceTimersByTimeAsync(60 * 1000 + FILL_MS); // 09:15: the first snapshot of the day
    expect(state.candleRequests).toHaveLength(0);
  });
});
