/**
 * Chain measures that the day's lean (dayBias.js) and the trap analyzer read.
 */

/**
 * @typedef {import('./chain.js').ChainRow} ChainRow
 * @typedef {import('./velocityPattern.js').OiSnapshot} OiSnapshot
 */

/**
 * The gap between neighbouring strikes in the chain: 50 for NIFTY, 100 for
 * BANKNIFTY, 20 for a ₹1,400 stock. "Near" in the checks below means within
 * one gap, so they read every symbol the same way. 0 with fewer than two strikes.
 * @param {ChainRow[]} chain
 * @returns {number}
 */
export function strikeGap(chain) {
  const strikes = [...new Set(chain.map((r) => r.strike))].sort((a, b) => a - b);
  let gap = 0;
  for (let i = 1; i < strikes.length; i++) {
    const d = strikes[i] - strikes[i - 1];
    if (gap === 0 || d < gap) gap = d;
  }
  return gap;
}

/** The ATM straddle is worth about 0.8 standard deviations of the move to expiry (√(2/π)). */
export const STRADDLE_TO_SD = 0.8;
/** How far back "recent" spot moves look: 3 snapshots, 30 minutes. */
const RECENT_SNAPSHOTS = 3;
/**
 * The expected move to expiry: the ATM straddle's premium. 0 without one.
 * @param {ChainRow[]} chain
 * @param {number | undefined} atmStrike
 * @param {Map<number, number>} livePrices
 * @returns {number}
 */
export function atmStraddle(chain, atmStrike, livePrices) {
  const atmRow = atmStrike ? chain.find((r) => r.strike === atmStrike) : undefined;
  if (!atmRow) return 0;
  const cePrice = atmRow.ce ? livePrices.get(atmRow.ce.instrumentToken) || 0 : 0;
  const pePrice = atmRow.pe ? livePrices.get(atmRow.pe.instrumentToken) || 0 : 0;
  return cePrice + pePrice;
}

/**
 * How far spot moved over the last 30 minutes of snapshots, up to now; 0
 * without an earlier spot. Snapshots are oldest first.
 * @param {OiSnapshot[]} snapshots
 * @param {number} spotPrice
 * @returns {number}
 */
export function recentSpotMove(snapshots, spotPrice) {
  const spots = [...snapshots.map((snap) => snap.spot ?? 0).filter((spot) => spot > 0), spotPrice];
  if (spots.length < 2) return 0;
  return spotPrice - spots[Math.max(0, spots.length - 1 - RECENT_SNAPSHOTS)];
}
