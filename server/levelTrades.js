/**
 * The level trades' data and signal for an underlying, worked out once a minute and shared by the Strategy card
 * (GET /api/level-trades) and the Level trades strategy, so both read the same result from the same code
 * (shared/optionAnalysis/levelTrades.js).
 *
 * The index's and its nearest future's 1-minute candles and the index's previous day come from Kite (the admin login);
 * the ATM options' prices and OI come from the minute OI snapshots.
 */
import { addDays, marketDate } from '../shared/marketTime.js';
import { InstrumentType, OptionType } from '../shared/tradeEnums.js';
import { levelTrades } from '../shared/optionAnalysis/levelTrades.js';
import { buildOptionChain, upcomingExpiries } from '../shared/optionAnalysis/chain.js';
import { getOptionPointsSince, getUnderlying } from './db.js';
import { fetchDayCandles, fetchMinuteCandles } from './kiteCandles.js';
import { findWorkingAdminSession } from './oiHistoryJob.js';
import { getOrFetchInstruments } from './instruments.js';
import { kiteQuoteTimeMs } from './oiSnapshotJob.js';

const MINUTE_MS = 60 * 1000;
/** Kite's 1-minute candle and the minute's OI snapshot row are ready this long after the minute closes. */
export const SETTLE_MS = 20 * 1000;
/** How far back the ATM options' points are read: enough for the option turns. */
const OPTION_POINTS_MINUTES = 15;
/** Calendar days searched back for the previous trading day's candle (covers long holidays). */
const PREVIOUS_DAY_SEARCH_DAYS = 10;

/**
 * @typedef {import('../shared/optionAnalysis/levelTrades.js').Level} Level
 * @typedef {import('../shared/optionAnalysis/levelTrades.js').LevelTradeSignal} LevelTradeSignal
 * @typedef {import('../shared/optionAnalysis/levelTrades.js').LevelTradeInput} LevelTradeInput
 * @typedef {import('../shared/optionAnalysis/levelTrades.js').LevelTradeState} LevelTradeState
 */

/** A Kite candle's time ('2026-12-09T12:13:00+0530') as epoch ms. */
const candleTime = (/** @type {unknown} */ time) => {
  const text = String(time);
  return kiteQuoteTimeMs(`${text.slice(0, 10)} ${text.slice(11, 19)}`);
};

/**
 * Kite candle rows whose minute has closed by `nowMs`, as { time, open, high, low, close, volume, oi }.
 * @param {unknown[][] | undefined} candles
 * @param {number} nowMs
 */
export function closedCandles(candles, nowMs) {
  return (candles ?? []).flatMap(([time, open, high, low, close, volume, oi]) => {
    const start = candleTime(time);
    if (start === null || start + MINUTE_MS > nowMs) return [];
    return [{ time: start, open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: Number(volume), oi: Number(oi ?? 0) }];
  });
}

/**
 * The ATM call and put of the nearest expiry at `price`, from the instrument list.
 * @param {any[]} instruments
 * @param {string} name
 * @param {string} today
 * @param {number} price
 */
export function atmOptions(instruments, name, today, price) {
  const options = instruments.filter((i) => i.name === name && (i.instrumentType === OptionType.CE || i.instrumentType === OptionType.PE));
  const [expiry] = upcomingExpiries(options, today);
  if (!expiry) return null;
  const rows = buildOptionChain(options, expiry);
  if (rows.length === 0) return null;
  const row = rows.reduce((best, r) => (Math.abs(r.strike - price) < Math.abs(best.strike - price) ? r : best));
  return row.ce && row.pe ? { strike: row.strike, ce: row.ce, pe: row.pe } : null;
}

/** The nearest future of an underlying, from the instrument list, or null. */
export function nearestFuture(/** @type {any[]} */ instruments, /** @type {string} */ name, /** @type {string} */ today) {
  const futures = instruments.filter((i) => i.name === name && i.instrumentType === InstrumentType.FUT && i.expiry && i.expiry.slice(0, 10) >= today);
  return futures.sort((a, b) => a.expiry.localeCompare(b.expiry))[0] ?? null;
}

/**
 * Level trade states, one per underlying and minute. Everything it reads is injectable, for tests.
 * @param {{
 *   findKiteSession?: typeof findWorkingAdminSession,
 *   loadInstruments?: typeof getOrFetchInstruments,
 *   db?: { getUnderlying: typeof getUnderlying, getOptionPointsSince: typeof getOptionPointsSince },
 *   minuteCandles?: typeof fetchMinuteCandles,
 *   dayCandles?: typeof fetchDayCandles,
 *   clock?: () => Date,
 * }} [deps]
 */
export function createLevelTradeStates({
  findKiteSession = findWorkingAdminSession,
  loadInstruments = getOrFetchInstruments,
  db = { getUnderlying, getOptionPointsSince },
  minuteCandles = fetchMinuteCandles,
  dayCandles = fetchDayCandles,
  clock = () => new Date(),
} = {}) {
  /** The state being worked out or worked out for each underlying, with the minute it is for. @type {Map<string, { minute: number, state: Promise<LevelTradeState> }>} */
  const cache = new Map();
  /** The previous day's candle per underlying and date. @type {Map<string, Promise<import('../shared/optionAnalysis/levelTrades.js').DayLevels | null>>} */
  const previousDays = new Map();

  /** @param {{ apiKey: string, accessToken: string }} kite @param {number} token @param {string} today */
  function previousDay(kite, token, today) {
    const key = `${token}|${today}`;
    if (!previousDays.has(key)) {
      const loaded = dayCandles(kite, token, addDays(today, -PREVIOUS_DAY_SEARCH_DAYS), addDays(today, -1)).then((candles) => {
        const last = candles?.at(-1);
        return last ? { high: Number(last[2]), low: Number(last[3]), close: Number(last[4]) } : null;
      });
      loaded.catch(() => previousDays.delete(key));
      previousDays.set(key, loaded);
    }
    return /** @type {Promise<import('../shared/optionAnalysis/levelTrades.js').DayLevels | null>} */ (previousDays.get(key));
  }

  /**
   * @param {string} name
   * @param {Date} now
   * @returns {Promise<LevelTradeState>}
   */
  async function work(name, now) {
    /** @param {string} waiting @returns {LevelTradeState} */
    const nothing = (waiting) => ({ underlying: name, time: null, price: null, levels: [], signal: null, waiting });
    const underlying = await db.getUnderlying(name);
    if (!underlying?.instrumentToken) return nothing('No price row for this underlying');
    if (!underlying.isIndex) return nothing('Level trades run on indices only');
    const kite = await findKiteSession();
    if (!kite) return nothing('No admin Kite login on the server');
    const today = marketDate(now);
    const instruments = await loadInstruments(kite.apiKey, kite.accessToken);
    const future = nearestFuture(instruments, name, today);
    if (!future) return nothing('No future for this underlying');
    const [indexRows, futureRows, prevDay] = await Promise.all([
      minuteCandles(kite, underlying.instrumentToken, today),
      minuteCandles(kite, future.instrumentToken, today, { oi: true }),
      previousDay(kite, underlying.instrumentToken, today),
    ]);
    const index = closedCandles(indexRows, now.getTime());
    if (index.length === 0) return nothing('Waiting for the first minute');
    const last = index[index.length - 1];
    const atm = atmOptions(instruments, name, today, last.close);
    if (!atm) return nothing('No options for this underlying');
    const points = await db.getOptionPointsSince([String(atm.ce.instrumentToken), String(atm.pe.instrumentToken)],
      last.time - OPTION_POINTS_MINUTES * MINUTE_MS);
    // A snapshot row holds the close of the minute before it, so its point belongs to that minute.
    const pointsOf = (/** @type {number} */ token) => points.filter((p) => p.token === String(token))
      .map((p) => ({ time: p.timestamp - MINUTE_MS, price: p.price, oi: p.oi })).filter((p) => p.time <= last.time);
    /** @type {LevelTradeInput} */
    const input = {
      index,
      future: closedCandles(futureRows, now.getTime()).map(({ time, volume, oi }) => ({ time, volume, oi })),
      previousDay: prevDay,
      ce: { instrumentToken: atm.ce.instrumentToken, strike: atm.strike, points: pointsOf(atm.ce.instrumentToken) },
      pe: { instrumentToken: atm.pe.instrumentToken, strike: atm.strike, points: pointsOf(atm.pe.instrumentToken) },
    };
    const { levels, signal } = levelTrades(input);
    return { underlying: name, time: last.time, price: last.close, levels, signal, waiting: null };
  }

  return {
    /**
     * The underlying's state at the last minute closed SETTLE_MS ago: worked out once a minute however many ask.
     * @param {string} name
     * @returns {Promise<LevelTradeState>}
     */
    stateOf(name) {
      const now = new Date(clock().getTime() - SETTLE_MS);
      const minute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
      const cached = cache.get(name);
      if (cached && cached.minute === minute) return cached.state;
      const state = work(name, now);
      state.catch(() => { if (cache.get(name)?.state === state) cache.delete(name); });
      cache.set(name, { minute, state });
      return state;
    },
  };
}

export const levelTradeStates = createLevelTradeStates();
