import { describe, it, expect } from 'vitest';
import { daySpread, sessionWindow } from './sessionWindow.js';

describe('sessionWindow', () => {
  it('counts the minutes left today and the trading days to expiry, today as a share', () => {
    // Thu 19 Nov 12:30 IST: 180 of 375 minutes left; Fri 20 and Mon 23 (expiry) are trading days.
    const window = sessionWindow(new Date('2026-11-19T07:00:00Z'), '2026-11-23');
    expect(window.minutesLeft).toBe(180);
    expect(window.tradingDaysToExpiry).toBeCloseTo(180 / 375 + 2, 6);
  });

  it('is the whole next session once today has closed', () => {
    // Thu 19 Nov 16:00 IST: the next session is Fri 20 from its open.
    const window = sessionWindow(new Date('2026-11-19T10:30:00Z'), '2026-11-23');
    expect(window.minutesLeft).toBe(375);
    expect(window.tradingDaysToExpiry).toBeCloseTo(2, 6);
  });

  it('starts at the open before it', () => {
    // Thu 19 Nov 08:30 IST.
    expect(sessionWindow(new Date('2026-11-19T03:00:00Z'), '2026-11-23').minutesLeft).toBe(375);
  });

  it('has no days to expiry once the expiry has passed', () => {
    expect(sessionWindow(new Date('2026-11-19T07:00:00Z'), '2026-11-18').tradingDaysToExpiry).toBe(0);
  });
});

describe('daySpread', () => {
  it('splits the straddle\'s spread to expiry over the trading days left', () => {
    // Straddle 200 → spread to expiry 250, over 4 days → 125 a day.
    expect(daySpread(200, { minutesLeft: 375, tradingDaysToExpiry: 4 })).toBeCloseTo(125, 6);
    expect(daySpread(0, { minutesLeft: 375, tradingDaysToExpiry: 4 })).toBe(0);
  });
});
