/**
 * The Strategy card's signal, which the trade engine's Option Analyzer setups strategy trades: on an underlying's
 * expiry day, sell the expiring call whose price at the day's first OI snapshot is nearest TARGET_PREMIUM_OF_SPOT of
 * the spot, exit if its price reaches STOP_MULTIPLE times the entry, else hold it to the close.
 * Backtested on NSE bhavcopies (1,061 index expiries 2019–2026, sold at the open): 78% of trades in profit after
 * charges.
 */
import { marketDate } from '../marketTime.js';

/** The premium sold, as a share of spot: about ₹20 with NIFTY at 26,000. */
export const TARGET_PREMIUM_OF_SPOT = 0.00075;

/** The stop: the call's price reaching this multiple of the entry (₹20 → ₹50). */
export const STOP_MULTIPLE = 2.5;

/**
 * @typedef {object} ExpiryCallSell
 * @property {number} strike
 * @property {number} instrumentToken  the call's
 * @property {number} entry  the call's price at the day's first snapshot
 * @property {number} stop  the price that ends the trade with a loss
 * @property {string} entryTimeLabel  the first snapshot's time (IST)
 */

/**
 * @param {string} expiry
 * @param {Date} now
 */
export const isExpiryDay = (expiry, now) => expiry.slice(0, 10) === marketDate(now);

/**
 * Today's signal for one expiry's chain, or null: not its expiry day, no snapshot from today yet, or no call above
 * spot priced in it.
 * @param {import('./chain.js').ChainRow[]} chain  the expiry's whole chain, so the pick doesn't move with the window
 * @param {import('./velocityPattern.js').OiSnapshot[]} snapshots  today's, oldest first, with `spot` set (withSpot)
 * @param {{ now: Date, expiry: string }} timing
 * @returns {ExpiryCallSell | null}
 */
export function expiryCallSell(chain, snapshots, { now, expiry }) {
  if (!isExpiryDay(expiry, now)) return null;
  const first = snapshots[0];
  if (!first?.spot || !first.prices || marketDate(new Date(first.timestamp)) !== marketDate(now)) return null;
  const spot = first.spot;
  const target = spot * TARGET_PREMIUM_OF_SPOT;

  /** @type {ExpiryCallSell | null} */
  let best = null;
  for (const row of chain) {
    if (row.strike <= spot || !row.ce) continue;
    const price = first.prices[String(row.ce.instrumentToken)];
    if (!price || price <= 0) continue;
    if (best && Math.abs(price - target) >= Math.abs(best.entry - target)) continue;
    best = { strike: row.strike, instrumentToken: row.ce.instrumentToken, entry: price, stop: price * STOP_MULTIPLE, entryTimeLabel: first.timeLabel };
  }
  return best;
}
