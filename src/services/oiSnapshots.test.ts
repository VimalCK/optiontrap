import { describe, it, expect, vi, afterEach } from 'vitest';
import { analyzeVelocityPattern, calculateVelocity, getSnapshotAt, getTodayOiSeries, seriesSnapshots, withSpot, type OiSnapshot } from './oiSnapshots';

// One row holding two symbols: index price token 1 (24000) and stock price token 2 (1400).
const snap = (prices: Record<string, number>): OiSnapshot => ({ timestamp: 0, timeLabel: '10:00', data: { 100: 5000 }, prices });

describe('withSpot', () => {
  it("takes the analysed symbol's spot from prices, by its price token", () => {
    const rows = [snap({ 1: 24000, 2: 1400, 100: 90 })];
    expect(withSpot(rows, 1)[0].spot).toBe(24000);
    expect(withSpot(rows, 2)[0].spot).toBe(1400);
  });

  it('leaves spot unset when the symbol has no price in a row, or no price token', () => {
    const rows = [{ ...snap({ 1: 24000 }), spot: 24000 }]; // an older row with the single stored spot
    expect(withSpot(rows, 2)[0].spot).toBeUndefined();
    expect(withSpot(rows, null)[0].spot).toBeUndefined();
  });
});

describe('calculateVelocity', () => {
  const baseline: OiSnapshot = { timestamp: Date.parse('2026-12-03T07:12:00Z'), timeLabel: '12:42', data: { 1: 50_00_000, 2: 40_00_000 } }; // 12:42 IST
  const now = Date.parse('2026-12-03T07:17:00Z'); // 12:47 IST

  it("compares each option's live OI with the snapshot 5 minutes back, and flags a 5%+ move", () => {
    const velocity = calculateVelocity(new Map([[1, 53_00_000], [2, 41_00_000]]), baseline, now);
    expect(velocity.get(1)).toMatchObject({ prevOi: 50_00_000, currentOi: 53_00_000, changePct: 6, intervalMinutes: 5, isHigh: true });
    expect(velocity.get(2)).toMatchObject({ changePct: 2.5, isHigh: false });
  });

  it('gives nothing without a snapshot, and skips an option the snapshot lacks', () => {
    expect(calculateVelocity(new Map([[1, 53_00_000]]), null, now).size).toBe(0);
    expect(calculateVelocity(new Map([[3, 1000]]), baseline, now).has(3)).toBe(false);
  });
});

describe('getSnapshotAt', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const serverReplies = (status: number, body: unknown) => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('asks for the minute by its start time and returns its snapshot', async () => {
    const snapshot = { timestamp: 1_764_745_920_000, timeLabel: '12:42', data: { 1: 5000 } };
    const fetchMock = serverReplies(200, { status: 'ok', data: snapshot });
    expect(await getSnapshotAt(1_764_745_920_000)).toEqual(snapshot);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/oi-snapshots/1764745920000');
  });

  it('gives null when the server has no snapshot for that minute, and throws on other failures', async () => {
    serverReplies(404, { status: 'error', message: 'No OI snapshot for that minute' });
    expect(await getSnapshotAt(1)).toBeNull();
    serverReplies(500, { status: 'error', message: 'Failed to load the OI snapshot' });
    await expect(getSnapshotAt(1)).rejects.toThrow('Failed to load the OI snapshot');
  });
});

describe('the OI pattern line', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("loads one option's OI through today and reads its pattern from it, with the live OI last", async () => {
    // 09:20, 09:25 and 09:30 IST: OI building each 5 minutes.
    const points = [{ timestamp: 1, timeLabel: '09:20', oi: 1000 }, { timestamp: 2, timeLabel: '09:25', oi: 1100 }, { timestamp: 3, timeLabel: '09:30', oi: 1200 }];
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ status: 'ok', data: points }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const series = await getTodayOiSeries(7);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/oi-series/7');
    const pattern = analyzeVelocityPattern(7, 1300, seriesSnapshots(7, series));
    expect(pattern?.rawSeries).toEqual([1000, 1100, 1200, 1300]);
  });
});
