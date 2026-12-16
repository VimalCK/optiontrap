import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startMarketRefresh } from './marketRefresh';

const EVERY_MS = 5000;

describe('startMarketRefresh', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('loads again and again in market hours, with nothing else prompting it, until stopped', async () => {
    vi.setSystemTime(new Date('2026-12-15T07:05:00Z')); // Tue 12:35 IST
    const load = vi.fn(async () => {});
    const stop = startMarketRefresh(load, EVERY_MS);
    await vi.advanceTimersByTimeAsync(3 * EVERY_MS);
    expect(load).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(3 * EVERY_MS);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('waits while the market is closed and starts once it opens', async () => {
    vi.setSystemTime(new Date('2026-12-15T03:44:52Z')); // Tue 09:14:52 IST
    const load = vi.fn(async () => {});
    const stop = startMarketRefresh(load, EVERY_MS);
    await vi.advanceTimersByTimeAsync(EVERY_MS); // 09:14:57
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(EVERY_MS); // 09:15:02
    expect(load).toHaveBeenCalledTimes(1);
    stop();
  });

  it('skips a turn while the last load is still running', async () => {
    vi.setSystemTime(new Date('2026-12-15T07:05:00Z')); // Tue 12:35 IST
    let finish = () => {};
    const load = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const stop = startMarketRefresh(load, EVERY_MS);
    await vi.advanceTimersByTimeAsync(3 * EVERY_MS);
    expect(load).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect(load).toHaveBeenCalledTimes(2);
    stop();
  });
});
