import { describe, it, expect } from 'vitest';
import { STOP_MULTIPLE, expiryCallSell, isExpiryDay } from './expiryCallSell.js';

const EXPIRY = '2026-12-08';
const EXPIRY_NOON = new Date('2026-12-08T06:30:00Z'); // Tue 12:00 IST
const DAY_BEFORE = new Date('2026-12-07T06:30:00Z'); // Mon 12:00 IST
const FIRST_AT = Date.parse('2026-12-08T03:50:00Z'); // Tue 09:20 IST

const row = (strike) => ({ strike, ce: { instrumentToken: strike, strike, expiry: EXPIRY, instrumentType: 'CE' }, pe: null });
const chain = [25900, 26000, 26100, 26200, 26300, 26400].map(row);

/** A snapshot with spot 26,010 and the calls' prices by strike. */
const snapshot = (prices, { timestamp = FIRST_AT, spot = 26010 } = {}) => ({
  timestamp, timeLabel: '09:20', data: {}, spot,
  prices: Object.fromEntries(Object.entries(prices).map(([strike, price]) => [strike, price])),
});
const PRICES = { 25900: 160, 26000: 90, 26100: 45, 26200: 22, 26300: 9, 26400: 3 };

describe('isExpiryDay', () => {
  it('compares the IST market date, whatever the expiry string carries after it', () => {
    expect(isExpiryDay(EXPIRY, EXPIRY_NOON)).toBe(true);
    expect(isExpiryDay(`${EXPIRY}T00:00:00.000Z`, EXPIRY_NOON)).toBe(true);
    expect(isExpiryDay(EXPIRY, DAY_BEFORE)).toBe(false);
    expect(isExpiryDay(EXPIRY, new Date('2026-12-07T19:00:00Z'))).toBe(true); // Tue 00:30 IST, still Mon in Ireland
  });
});

describe('expiryCallSell', () => {
  it("picks the call above spot priced nearest 0.075% of spot at the day's first snapshot, with its stop", () => {
    // 0.075% of 26,010 is 19.5: the 26200 CE at ₹22 beats the 26300 CE at ₹9.
    expect(expiryCallSell(chain, [snapshot(PRICES)], { now: EXPIRY_NOON, expiry: EXPIRY })).toEqual({
      strike: 26200, instrumentToken: 26200, entry: 22, stop: 22 * STOP_MULTIPLE, entryTimeLabel: '09:20',
    });
  });

  it('keeps the first snapshot\'s pick all day, whatever later snapshots show', () => {
    const later = snapshot({ ...PRICES, 26200: 60, 26300: 20 }, { timestamp: FIRST_AT + 3_600_000, spot: 26150 });
    expect(expiryCallSell(chain, [snapshot(PRICES), later], { now: EXPIRY_NOON, expiry: EXPIRY })?.strike).toBe(26200);
  });

  it('never picks a call at or below spot, even when its price is nearer the target', () => {
    // The 26000 CE (₹20) sits below spot 26,010; of the calls above it, the 26300 CE at ₹9 is nearest 19.5.
    const prices = { ...PRICES, 26000: 20, 26200: 40 };
    expect(expiryCallSell(chain, [snapshot(prices)], { now: EXPIRY_NOON, expiry: EXPIRY })?.strike).toBe(26300);
  });

  it('has no signal on any day but the expiry day', () => {
    expect(expiryCallSell(chain, [snapshot(PRICES)], { now: DAY_BEFORE, expiry: EXPIRY })).toBeNull();
  });

  it("has no signal before today's first snapshot, or when the newest snapshots are from an earlier day", () => {
    expect(expiryCallSell(chain, [], { now: EXPIRY_NOON, expiry: EXPIRY })).toBeNull();
    const yesterday = snapshot(PRICES, { timestamp: FIRST_AT - 86_400_000 });
    expect(expiryCallSell(chain, [yesterday], { now: EXPIRY_NOON, expiry: EXPIRY })).toBeNull();
  });

  it('has no signal without the spot or any call priced in the first snapshot', () => {
    expect(expiryCallSell(chain, [snapshot(PRICES, { spot: 0 })], { now: EXPIRY_NOON, expiry: EXPIRY })).toBeNull();
    expect(expiryCallSell(chain, [snapshot({})], { now: EXPIRY_NOON, expiry: EXPIRY })).toBeNull();
  });
});
