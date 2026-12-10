import { describe, expect, it } from 'vitest';
import { dayLevels, futureFlow, levelTrades } from './levelTrades.js';

const START = Date.parse('2026-12-09T03:45:00Z'); // Wed 09:15 IST
const MINUTE = 60_000;
const candle = (i, open, high, low, close) => ({ time: START + i * MINUTE, open, high, low, close });

/**
 * 40 minutes: an opening range 25,913–25,965, flat at 25,950, then a fall back to the opening low; the last candle
 * touches 25,914 and closes 25,920 with a 6-point bottom wick.
 */
function indexCandles() {
  const list = [candle(0, 25950, 25965, 25913, 25950)];
  for (let i = 1; i < 31; i++) list.push(candle(i, 25950, 25955, 25945, 25950));
  for (let i = 31; i < 39; i++) {
    const from = 25950 - (i - 31) * 4;
    list.push(candle(i, from, from + 1, from - 4, from - 4));
  }
  list.push(candle(39, 25920, 25921, 25914, 25920));
  return list;
}

/** The future: 1,000 a minute, the last five minutes 500, OI flat at 10 lakh. */
function futureMinutes({ last = [], oiAdded = 0 } = {}) {
  const list = Array.from({ length: 40 }, (_, i) => ({ time: START + i * MINUTE, volume: i >= 35 ? 500 : 1000, oi: 1_000_000 }));
  last.forEach((volume, k) => { list[list.length - last.length + k].volume = volume; });
  list[list.length - 1].oi += oiAdded;
  return list;
}

const points = (prices, ois) => prices.map((price, k) => ({ time: START + (36 + k) * MINUTE, price, oi: ois[k] }));

/** ATM 25,900: the call gaining OI and price, the put losing OI below its high. */
function input(overrides = {}) {
  return {
    index: indexCandles(),
    future: futureMinutes(),
    previousDay: { high: 26100, low: 25800, close: 26080 },
    ce: { instrumentToken: 11, strike: 25900, points: points([200, 202, 204, 206], [100, 110, 120, 130]) },
    pe: { instrumentToken: 12, strike: 25900, points: points([180, 182, 181, 179], [500, 490, 480, 470]) },
    ...overrides,
  };
}

describe('dayLevels', () => {
  it("names yesterday's high, low and close, and the opening range once its 15 minutes are done", () => {
    const levels = dayLevels(indexCandles(), { high: 26100, low: 25800, close: 26080 });
    expect(levels).toEqual(expect.arrayContaining([
      { source: 'PreviousHigh', price: 26100 }, { source: 'PreviousLow', price: 25800 }, { source: 'PreviousClose', price: 26080 },
      { source: 'OpeningHigh', price: 25965 }, { source: 'OpeningLow', price: 25913 },
    ]));
    expect(dayLevels(indexCandles().slice(0, 10), null)).toEqual([]);
  });

  it('adds an earlier low the index moved 20 points away from, and keeps one level of two within 2 points', () => {
    const list = indexCandles().slice(0, 20);
    for (let i = 20; i < 50; i++) {
      const low = i === 25 ? 25900 : 25930;
      const high = i > 25 && i < 35 ? 25940 : 25935;
      list.push(candle(i, 25932, high, low, 25932));
    }
    const levels = dayLevels(list, { high: 26100, low: 25901, close: 26080 });
    expect(levels.filter((l) => l.price === 25900 || l.price === 25901)).toEqual([{ source: 'PreviousLow', price: 25901 }]);
    expect(dayLevels(list, null)).toContainEqual({ source: 'EarlierLow', price: 25900 });
  });
});

describe('futureFlow', () => {
  it("compares the last minutes' volume with the 30 before them, and gives the OI they added", () => {
    const flow = futureFlow(futureMinutes({ oiAdded: 2000 }), 5);
    expect(flow).toMatchObject({ volumeRatio: 0.5, oiAdded: 2000, startOi: 1_000_000 });
  });

  it('is null without enough minutes', () => {
    expect(futureFlow(futureMinutes().slice(0, 10), 5)).toBeNull();
  });
});

describe('levelTrades', () => {
  it('buys the ATM call when the index bounces off a floor with the future quiet and two turns or more', () => {
    const { signal } = levelTrades(input());
    expect(signal).toMatchObject({ setup: 'LevelBounce', optionType: 'CE', instrumentToken: 11, strike: 25900, time: START + 39 * MINUTE,
      level: { source: 'OpeningLow', price: 25913 } });
    expect(signal?.reasons).toEqual([
      'Floor at 25913 (opening low)', 'future volume 0.5× normal, OI 0', 'bottom wick 6 pts', 'PE OI falling, no new high',
      'CE OI and price rising', '35 pts to 25955 (earlier high)',
    ]);
  });

  it('takes a tiny future OI change as flat, but not new positions', () => {
    expect(levelTrades(input({ future: futureMinutes({ oiAdded: 200 }) })).signal?.setup).toBe('LevelBounce');
    expect(levelTrades(input({ future: futureMinutes({ oiAdded: 400 }) })).signal).toBeNull();
  });

  it('gives no bounce while the future trades above normal volume', () => {
    expect(levelTrades(input({ future: futureMinutes({ last: [1500, 1500, 1500, 1500, 1500] }) })).signal).toBeNull();
  });

  it('gives no bounce when the next level is nearer than 30 points', () => {
    expect(levelTrades(input({ previousDay: { high: 26100, low: 25800, close: 25935 } })).signal).toBeNull();
  });

  it('needs two of the three turns', () => {
    const index = indexCandles();
    index[39] = candle(39, 25914, 25921, 25914, 25920);
    const flatCall = { instrumentToken: 11, strike: 25900, points: points([200, 200, 199, 198], [100, 100, 100, 100]) };
    expect(levelTrades(input({ index, ce: flatCall })).signal).toBeNull();
    expect(levelTrades(input({ index })).signal?.reasons).not.toContain('bottom wick 6 pts');
  });

  it('buys the ATM put when the index closes through a floor on heavy future volume with new OI', () => {
    const index = indexCandles();
    index[39] = candle(39, 25916, 25917, 25904, 25905);
    const { signal } = levelTrades(input({ index, future: futureMinutes({ last: [1000, 4000], oiAdded: 1000 }) }));
    expect(signal).toMatchObject({ setup: 'LevelBreak', optionType: 'PE', instrumentToken: 12, level: { source: 'OpeningLow', price: 25913 } });
    expect(signal?.reasons).toEqual(['Broke below 25913 (opening low)', 'future volume 4.2× normal, OI +1000', '105 pts to 25800 (yesterday\'s low)']);
  });

  it('gives no break without heavy volume or new OI', () => {
    const index = indexCandles();
    index[39] = candle(39, 25916, 25917, 25904, 25905);
    expect(levelTrades(input({ index, future: futureMinutes({ last: [1000, 2000], oiAdded: 1000 }) })).signal).toBeNull();
    expect(levelTrades(input({ index, future: futureMinutes({ last: [1000, 4000] }) })).signal).toBeNull();
  });

  it('gives nothing without candles', () => {
    expect(levelTrades(input({ index: [] }))).toEqual({ levels: [], signal: null });
  });
});
