import { describe, it, expect, vi } from 'vitest';

vi.mock('./db.js', () => ({}));
vi.mock('./instruments.js', () => ({}));
vi.mock('./oiHistoryJob.js', () => ({}));

const { candleValuesByRow, kiteQuoteTimeMs, pickChainWindow, recentRowTimes } = await import('./oiSnapshotJob.js');

// IST is UTC+05:30. Tue 3 Nov 2026 is a trading day.
const ist = (hhmm) => new Date(`2026-11-03T${hhmm}:00+05:30`).getTime();

/** CE+PE at strikes 100..(100 + 10*(n-1)) for each expiry. */
function chain(expiries, n = 11) {
  return expiries.flatMap((expiry) => Array.from({ length: n }, (_, i) => 100 + i * 10)
    .flatMap((strike) => ['CE', 'PE'].map((t) => ({ expiry, strike, instrumentType: t }))));
}
const strikesOf = (opts) => [...new Set(opts.map((o) => o.strike))];

describe('pickChainWindow', () => {
  it('takes the nearest unexpired expiry, centred on ATM', () => {
    const picked = pickChainWindow(chain(['2026-11-10', '2026-11-03', '2026-10-27']), 151, '2026-11-03', 2);
    expect(new Set(picked.map((o) => o.expiry))).toEqual(new Set(['2026-11-03']));
    expect(strikesOf(picked)).toEqual([130, 140, 150, 160, 170]);
    expect(picked).toHaveLength(10);
  });

  it('shifts the window instead of shrinking it at the chain edge', () => {
    expect(strikesOf(pickChainWindow(chain(['2026-11-10']), 95, '2026-11-03', 2))).toEqual([100, 110, 120, 130, 140]);
    expect(strikesOf(pickChainWindow(chain(['2026-11-10']), 999, '2026-11-03', 2))).toEqual([160, 170, 180, 190, 200]);
  });

  it('uses the middle of the chain without a spot price, and nothing once all expiries passed', () => {
    expect(strikesOf(pickChainWindow(chain(['2026-11-10']), 0, '2026-11-03', 1))).toEqual([140, 150, 160]);
    expect(pickChainWindow(chain(['2026-10-27']), 150, '2026-11-03')).toEqual([]);
  });
});

describe('kiteQuoteTimeMs', () => {
  it("reads Kite's quote time as market (IST) time", () => {
    expect(kiteQuoteTimeMs('2026-11-05 12:07:58')).toBe(Date.parse('2026-11-05T06:37:58Z')); // 12:07:58 IST
  });

  it('gives null for a missing or malformed time', () => {
    expect(kiteQuoteTimeMs(undefined)).toBeNull();
    expect(kiteQuoteTimeMs('')).toBeNull();
    expect(kiteQuoteTimeMs('2026-11-05T12:07:58')).toBeNull();
  });
});

describe('recentRowTimes', () => {
  it('gives the 5 minutes before the current one, oldest first', () => {
    expect(recentRowTimes(ist('12:15') + 40_000)).toEqual(['12:10', '12:11', '12:12', '12:13', '12:14'].map(ist));
  });

  it('leaves out rows whose minute before was outside the session', () => {
    expect(recentRowTimes(ist('09:18'))).toEqual(['09:16', '09:17'].map(ist)); // 09:15's row would need 09:14
    expect(recentRowTimes(ist('09:15'))).toEqual([]);
  });
});

describe('candleValuesByRow', () => {
  it("puts each candle's close and OI in the row of the minute after it starts", () => {
    const byRow = candleValuesByRow([['2026-11-03T12:09:00+0530', 100, 102, 99, 101.5, 40, 7000], ['2026-11-03T12:10:00+0530', 101, 103, 100, 102, 30, null]]);
    expect(byRow.get(ist('12:10'))).toEqual({ close: 101.5, oi: 7000 });
    expect(byRow.get(ist('12:11'))).toEqual({ close: 102, oi: null }); // the index: no OI
  });
});
