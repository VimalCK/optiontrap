/**
 * The session a trade entered now is held in and spot's spread over one trading day, for the day's lean (dayBias.js).
 * Spot is modelled as normally distributed (Bachelier) with its spread taken from the ATM straddle.
 */
import { MARKET_CLOSE_MINUTES, MARKET_OPEN_MINUTES, addDays, isTradingDay, marketClock } from '../marketTime.js';
import { STRADDLE_TO_SD } from './setupScoring.js';

export const SESSION_MINUTES = MARKET_CLOSE_MINUTES - MARKET_OPEN_MINUTES;

/**
 * The session a trade entered now is held in: minutes left until the close,
 * and trading days from now to expiry (today's part as a share of the
 * session). Outside the session it is the next session, from its open.
 * @typedef {{ minutesLeft: number, tradingDaysToExpiry: number }} SessionWindow
 * @param {Date} now
 * @param {string} expiry 'YYYY-MM-DD'
 * @returns {SessionWindow}
 */
export function sessionWindow(now, expiry) {
  const clock = marketClock(now);
  const today = isTradingDay(clock.date) && clock.minutes < MARKET_CLOSE_MINUTES;
  let entryDate = clock.date;
  if (!today) {
    do entryDate = addDays(entryDate, 1); while (!isTradingDay(entryDate));
  }
  const entryMinutes = today ? Math.max(clock.minutes, MARKET_OPEN_MINUTES) : MARKET_OPEN_MINUTES;
  const minutesLeft = MARKET_CLOSE_MINUTES - entryMinutes;
  const expiryDate = expiry.slice(0, 10);
  if (expiryDate < entryDate) return { minutesLeft, tradingDaysToExpiry: 0 };
  let days = minutesLeft / SESSION_MINUTES;
  for (let date = addDays(entryDate, 1); date <= expiryDate; date = addDays(date, 1)) {
    if (isTradingDay(date)) days += 1;
  }
  return { minutesLeft, tradingDaysToExpiry: days };
}

/**
 * Spot's spread (one standard deviation, in points) over one trading day; 0
 * without an expected move or days to expiry.
 * @param {number} expectedMove ATM straddle premium
 * @param {SessionWindow} window
 */
export function daySpread(expectedMove, window) {
  if (expectedMove <= 0 || window.tradingDaysToExpiry <= 0) return 0;
  return expectedMove / STRADDLE_TO_SD / Math.sqrt(window.tradingDaysToExpiry);
}
