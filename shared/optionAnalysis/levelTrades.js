/**
 * Level trades: the Strategy card's intraday signal, which the Level trades strategy trades from this same code.
 *
 * The index comes to a level the market has already used (yesterday's high, low or close, today's opening range, or a
 * low or high made earlier today), and one of two things happens:
 * - Bounce: it falls into a floor (or rises into a ceiling) after the selling (buying) has dried up in the future:
 *   low volume and no new OI. Two of three turns confirm it: a long wick at the level, the ATM option that gained from
 *   the move losing OI without a new high, the other side's ATM option gaining OI and price. Buy the ATM call at a floor,
 *   the ATM put at a ceiling.
 * - Break: it closes through a level on heavy future volume with rising OI (new positions). Buy the ATM option the way
 *   it broke.
 * Either way the next level must be far enough away for the option to make its move (ROOM_POINTS).
 *
 * Candle and point times are a minute's start in epoch ms. An option point is the minute's last price and OI (an OI
 * snapshot row, which holds the close of the minute before its own).
 */
import { OptionType } from '../tradeEnums.js';
import { LevelSource, SetupPattern, levelSourceLabel } from '../analysisEnums.js';

/** How near the index must come to a level, in points, to be at it. */
export const NEAR_LEVEL_POINTS = 5;
/** How far the index must have come into a level over APPROACH_MINUTES for a bounce. */
const APPROACH_POINTS = 15;
const APPROACH_MINUTES = 15;
/** The future's normal volume: the average minute over this many minutes before the ones compared, at least MIN_NORMAL_MINUTES. */
const VOLUME_WINDOW_MINUTES = 30;
const MIN_NORMAL_MINUTES = 15;
/**
 * Selling (buying) has dried up when these last minutes trade at most DRY_VOLUME_RATIO× normal and add no more OI than
 * FLAT_OI_SHARE of it: on 9 Dec the flat drift into the floor added 0.015%, the selling burst before it 0.1%.
 */
const DRY_MINUTES = 5;
export const DRY_VOLUME_RATIO = 1;
const FLAT_OI_SHARE = 0.0003;
/** A break needs one of its last BREAK_MINUTES at BREAK_VOLUME_RATIO× normal volume or more, with OI added. */
const BREAK_MINUTES = 2;
export const BREAK_VOLUME_RATIO = 3;
/** The next level must be this many points away: an ATM option moves about half a point per index point. */
export const ROOM_POINTS = 30;
/** A wick that rejects a level: at least this many points and twice the candle's body. */
const WICK_POINTS = 3;
const WICK_TO_BODY = 2;
/** The option turns are read over this many minutes. */
const TURN_MINUTES = 3;
/** Today's opening range: the first this many minutes. */
const OPENING_MINUTES = 15;
/**
 * An earlier low (high): the lowest low (highest high) within SWING_MINUTES either side, at least SWING_AGE_MINUTES old,
 * that the index then moved SWING_MOVE_POINTS away from.
 */
const SWING_MINUTES = 10;
const SWING_AGE_MINUTES = 15;
const SWING_MOVE_POINTS = 20;
/** Levels closer than this are one level; the first named keeps it. */
const SAME_LEVEL_POINTS = 2;
/** Bounce confirmations needed of the three. */
const TURNS_NEEDED = 2;

/**
 * @typedef {{ time: number, open: number, high: number, low: number, close: number }} PriceCandle
 * @typedef {{ time: number, volume: number, oi: number }} FutureMinute
 * @typedef {{ time: number, price: number, oi: number }} OptionPoint
 * @typedef {{ high: number, low: number, close: number }} DayLevels
 * @typedef {{ instrumentToken: number, strike: number, points: OptionPoint[] }} AtmOption
 * @typedef {{ index: PriceCandle[], future: FutureMinute[], previousDay: DayLevels | null, ce: AtmOption | null, pe: AtmOption | null }} LevelTradeInput
 *   today's index candles and future minutes up to the last closed minute, oldest first; the ATM options' recent points
 * @typedef {{ source: import('../analysisEnums.js').LevelSourceId, price: number }} Level
 * @typedef {{ setup: import('../analysisEnums.js').SetupPatternId, optionType: import('../tradeEnums.js').OptionTypeId,
 *             instrumentToken: number, strike: number, level: Level, time: number, reasons: string[] }} LevelTradeSignal
 * @typedef {{ underlying: string, time: number | null, price: number | null, levels: Level[], signal: LevelTradeSignal | null,
 *             waiting: string | null }} LevelTradeState
 *   an index's levels and signal at the last closed minute (its start, ms) and its close then, as the server works it out
 *   once a minute (server/levelTrades.js) for the Strategy card and the strategy; `waiting` says why there is nothing yet
 */

const round1 = (/** @type {number} */ value) => Math.round(value * 10) / 10;
const levelText = (/** @type {Level} */ level) => `${round1(level.price)} (${levelSourceLabel(level.source).toLowerCase()})`;

/**
 * The levels the market has used in these candles: yesterday's high, low and close, today's opening high and low (once
 * the opening minutes are done), and earlier lows and highs.
 * @param {PriceCandle[]} index
 * @param {DayLevels | null} previousDay
 * @returns {Level[]}
 */
export function dayLevels(index, previousDay) {
  /** @type {Level[]} */
  const found = [];
  if (previousDay) {
    found.push({ source: LevelSource.PreviousHigh, price: previousDay.high }, { source: LevelSource.PreviousLow, price: previousDay.low },
      { source: LevelSource.PreviousClose, price: previousDay.close });
  }
  if (index.length > OPENING_MINUTES) {
    const opening = index.slice(0, OPENING_MINUTES);
    found.push({ source: LevelSource.OpeningHigh, price: Math.max(...opening.map((c) => c.high)) },
      { source: LevelSource.OpeningLow, price: Math.min(...opening.map((c) => c.low)) });
  }
  found.push(...swingLevels(index));
  return found.filter((level, i) => !found.slice(0, i).some((earlier) => Math.abs(earlier.price - level.price) < SAME_LEVEL_POINTS));
}

/** @param {PriceCandle[]} index @returns {Level[]} */
function swingLevels(index) {
  /** @type {Level[]} */
  const swings = [];
  const lastSwing = index.length - 1 - SWING_AGE_MINUTES;
  for (let i = OPENING_MINUTES; i <= lastSwing; i++) {
    const around = index.slice(Math.max(0, i - SWING_MINUTES), i + SWING_MINUTES + 1);
    const after = index.slice(i + 1, i + 1 + SWING_AGE_MINUTES);
    const { low, high } = index[i];
    if (low === Math.min(...around.map((c) => c.low)) && Math.max(...after.map((c) => c.high)) - low >= SWING_MOVE_POINTS) {
      swings.push({ source: LevelSource.EarlierLow, price: low });
    }
    if (high === Math.max(...around.map((c) => c.high)) && high - Math.min(...after.map((c) => c.low)) >= SWING_MOVE_POINTS) {
      swings.push({ source: LevelSource.EarlierHigh, price: high });
    }
  }
  return swings;
}

/**
 * The future's last `minutes`: their volume against the average minute of the VOLUME_WINDOW_MINUTES before them, and
 * the OI they added; null without enough minutes.
 * @param {FutureMinute[]} future
 * @param {number} minutes
 * @returns {{ volumeRatio: number, peakRatio: number, oiAdded: number, startOi: number } | null}
 */
export function futureFlow(future, minutes) {
  const recent = future.slice(-minutes);
  const before = future.slice(-(minutes + VOLUME_WINDOW_MINUTES), -minutes);
  if (recent.length < minutes || before.length < MIN_NORMAL_MINUTES) return null;
  const normal = before.reduce((sum, m) => sum + m.volume, 0) / before.length;
  if (!(normal > 0)) return null;
  const average = recent.reduce((sum, m) => sum + m.volume, 0) / recent.length;
  const startOi = future[future.length - minutes - 1].oi;
  return { volumeRatio: average / normal, peakRatio: Math.max(...recent.map((m) => m.volume)) / normal, oiAdded: recent[recent.length - 1].oi - startOi, startOi };
}

/**
 * How an option turned over its last TURN_MINUTES: OI change, price change, and whether the price is below its high of
 * the minutes before; null without enough points.
 * @param {AtmOption | null} option
 */
function optionTurn(option) {
  const points = option?.points ?? [];
  if (points.length < TURN_MINUTES + 1) return null;
  const last = points[points.length - 1];
  const start = points[points.length - 1 - TURN_MINUTES];
  const earlierHigh = Math.max(...points.slice(-(TURN_MINUTES + 1), -1).map((p) => p.price));
  return { oiChange: last.oi - start.oi, priceChange: last.price - start.price, belowHigh: last.price < earlierHigh };
}

/**
 * A move's direction, as data, so one path reads both: up (a bounce off a floor, a break above a level) buys the call,
 * down the put. `sign` is +1 up, −1 down; `edge` is the candle side that tests a floor (or ceiling); `wick` the wick
 * that rejects it; `farthest` how far the index stood on the other side of the level before.
 * @typedef {{ sign: number, buys: 'ce' | 'pe', against: 'ce' | 'pe', optionType: import('../tradeEnums.js').OptionTypeId,
 *             otherType: import('../tradeEnums.js').OptionTypeId, levelName: string, wickName: string, breakName: string,
 *             edge: (c: PriceCandle) => number, wick: (c: PriceCandle) => number, farthest: (candles: PriceCandle[]) => number }} Direction
 */

/** @type {Direction} */
const UP = {
  sign: 1, buys: 'ce', against: 'pe', optionType: OptionType.CE, otherType: OptionType.PE, levelName: 'Floor', wickName: 'bottom', breakName: 'above',
  edge: (c) => c.low,
  wick: (c) => Math.min(c.open, c.close) - c.low,
  farthest: (candles) => Math.max(...candles.map((c) => c.high)),
};

/** @type {Direction} */
const DOWN = {
  sign: -1, buys: 'pe', against: 'ce', optionType: OptionType.PE, otherType: OptionType.CE, levelName: 'Ceiling', wickName: 'top', breakName: 'below',
  edge: (c) => c.high,
  wick: (c) => c.high - Math.max(c.open, c.close),
  farthest: (candles) => Math.min(...candles.map((c) => c.low)),
};

/**
 * Room to the next level the way the move goes, as text for the reasons, or null when it is nearer than ROOM_POINTS.
 * A level within NEAR_LEVEL_POINTS of the price is the one it is at, not the next.
 * @param {Level[]} levels
 * @param {number} price
 * @param {Direction} direction
 */
function roomText(levels, price, direction) {
  const ahead = levels.filter((l) => (l.price - price) * direction.sign > NEAR_LEVEL_POINTS);
  if (ahead.length === 0) return `no level ${direction.breakName}`;
  const next = ahead.reduce((best, l) => (Math.abs(l.price - price) < Math.abs(best.price - price) ? l : best));
  const room = Math.abs(next.price - price);
  return room >= ROOM_POINTS ? `${round1(room)} pts to ${levelText(next)}` : null;
}

/**
 * The turns that confirm a bounce: a wick rejecting the level, the option that gained from the move into it losing OI
 * without a new high, the option the bounce buys gaining OI and price.
 * @param {LevelTradeInput} input
 * @param {Direction} direction
 * @returns {string[]}
 */
function bounceTurns(input, direction) {
  const last = input.index[input.index.length - 1];
  const wick = direction.wick(last);
  const fading = optionTurn(input[direction.against]);
  const rising = optionTurn(input[direction.buys]);
  return [
    wick >= WICK_POINTS && wick >= WICK_TO_BODY * Math.abs(last.close - last.open) ? `${direction.wickName} wick ${round1(wick)} pts` : null,
    fading && fading.oiChange < 0 && fading.belowHigh ? `${direction.otherType} OI falling, no new high` : null,
    rising && rising.oiChange > 0 && rising.priceChange > 0 ? `${direction.optionType} OI and price rising` : null,
  ].filter((turn) => turn !== null);
}

/**
 * A bounce off `level` at the last candle, the move going `direction` (up off a floor, down off a ceiling), or null.
 * @param {LevelTradeInput} input
 * @param {Level[]} levels
 * @param {Level} level
 * @param {Direction} direction
 * @returns {LevelTradeSignal | null}
 */
function bounce(input, levels, level, direction) {
  const { index, future } = input;
  const last = index[index.length - 1];
  const atLevel = Math.abs(direction.edge(last) - level.price) <= NEAR_LEVEL_POINTS && (last.close - level.price) * direction.sign >= -NEAR_LEVEL_POINTS;
  if (!atLevel || Math.abs(direction.farthest(index.slice(-APPROACH_MINUTES)) - level.price) < APPROACH_POINTS) return null;
  const flow = futureFlow(future, DRY_MINUTES);
  if (!flow || flow.volumeRatio > DRY_VOLUME_RATIO || flow.oiAdded > FLAT_OI_SHARE * flow.startOi) return null;
  const buy = input[direction.buys];
  const room = roomText(levels, last.close, direction);
  const turns = bounceTurns(input, direction);
  if (!buy || !room || turns.length < TURNS_NEEDED) return null;
  return {
    setup: SetupPattern.LevelBounce,
    optionType: direction.optionType,
    instrumentToken: buy.instrumentToken,
    strike: buy.strike,
    level,
    time: last.time,
    reasons: [`${direction.levelName} at ${levelText(level)}`, `future volume ${round1(flow.volumeRatio)}× normal, OI ${flow.oiAdded}`, ...turns, room],
  };
}

/**
 * A close through `level` at the last candle, going `direction`, on heavy future volume with new OI, or null.
 * @param {LevelTradeInput} input
 * @param {Level[]} levels
 * @param {Level} level
 * @param {Direction} direction
 * @returns {LevelTradeSignal | null}
 */
function breakThrough(input, levels, level, direction) {
  const { index, future } = input;
  if (index.length < 2) return null;
  const last = index[index.length - 1];
  const previous = index[index.length - 2];
  const crossed = (previous.close - level.price) * direction.sign <= 0 && (last.close - level.price) * direction.sign > 0;
  if (!crossed) return null;
  const flow = futureFlow(future, BREAK_MINUTES);
  if (!flow || flow.peakRatio < BREAK_VOLUME_RATIO || flow.oiAdded <= FLAT_OI_SHARE * flow.startOi) return null;
  const buy = input[direction.buys];
  const room = roomText(levels, last.close, direction);
  if (!buy || !room) return null;
  return {
    setup: SetupPattern.LevelBreak,
    optionType: direction.optionType,
    instrumentToken: buy.instrumentToken,
    strike: buy.strike,
    level,
    time: last.time,
    reasons: [`Broke ${direction.breakName} ${levelText(level)}`, `future volume ${round1(flow.peakRatio)}× normal, OI +${flow.oiAdded}`, room],
  };
}

/** The checks in order: a break first (it acts on the move under way), then a bounce. */
const CHECKS = [
  { find: breakThrough, direction: DOWN }, { find: breakThrough, direction: UP },
  { find: bounce, direction: UP }, { find: bounce, direction: DOWN },
];

/**
 * The levels in play and the signal at the last closed candle, if any: the first check that gives one, at the nearest
 * level that does.
 * @param {LevelTradeInput} input
 * @returns {{ levels: Level[], signal: LevelTradeSignal | null }}
 */
export function levelTrades(input) {
  const { index } = input;
  if (index.length === 0) return { levels: [], signal: null };
  const levels = dayLevels(index.slice(0, -1), input.previousDay);
  const last = index[index.length - 1];
  const byDistance = [...levels].sort((a, b) => Math.abs(a.price - last.close) - Math.abs(b.price - last.close));
  for (const { find, direction } of CHECKS) {
    for (const level of byDistance) {
      const signal = find(input, levels, level, direction);
      if (signal) return { levels, signal };
    }
  }
  return { levels, signal: null };
}
