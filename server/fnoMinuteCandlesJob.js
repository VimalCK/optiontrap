/**
 * Every day from 17:00 IST, saves the day's 1-minute candles of every always-snapshot underlying (the index, and its
 * options with OI) into fno_minute_candles, for backtests only: no screen or other job reads it, and it changes nothing
 * else. The table is never purged. Kite keeps a contract's history only until it expires, so a day
 * missed (server down, no admin login) is fetched on a later run while its contracts are still listed: each run walks
 * back from today over the trading days not yet handled, and stops at the first one Kite no longer has, since older days
 * are gone too. Runs once per IST date; it checks every few minutes from 17:00, so a server started later in the evening
 * still runs it.
 *
 * Off in production by default (SAVE_FNO_MINUTE_CANDLES, serverConfig.js): the table outgrows its disk.
 *
 * Kite can answer today with no candles for a while after the close, while it processes the day. So today is saved only
 * once its closing minute is in, and is never judged a holiday or gone: until then the run saves the older days and
 * ends as failed, so the next check tries today again.
 */
import { getAlwaysSnapshotSymbols, getFnoMinuteDays, getFnoMinuteOptions, getUnderlying, saveFnoMinuteDay } from './db.js';
import { MARKET_CLOSE_MINUTES, addDays, isTradingDay, marketClock } from '../shared/marketTime.js';
import { FnoMinuteDayStatus, HealthStatus } from '../shared/appEnums.js';
import { SnapshotContractType } from '../shared/analysisEnums.js';
import { createDailyKiteJob, latestRunReport } from './dailyKiteJob.js';
import { findWorkingAdminSession } from './oiHistoryJob.js';
import { fetchMinuteCandles } from './kiteCandles.js';
import { SAVE_FNO_MINUTE_CANDLES } from './serverConfig.js';

const FNO_MINUTE_CANDLES_JOB = 'fno-minute-candles';
const FNO_MINUTE_CANDLES_LABEL = '1-minute snapshots';
/** 17:00 IST, in minutes after midnight: well after Kite has the day's candles. */
const RUN_FROM_MINUTES = 17 * 60;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
/** The nearest expiry and the next, so an expiry day also has the options the market rolls into. */
const EXPIRIES_PER_DAY = 2;
/** Listed strikes saved below the day's low and above its high. */
const STRIKES_BEYOND_RANGE = 20;
/** Kite allows 3 historical-data requests a second. */
const REQUEST_GAP_MS = 350;
/** The session's last 1-minute candle starts a minute before the close (15:29 IST). */
const LAST_CANDLE_MINUTES = MARKET_CLOSE_MINUTES - 1;

/**
 * @typedef {import('./db/fnoMinuteCandles.js').FnoMinuteContract} FnoMinuteContract
 * @typedef {import('./db/fnoMinuteCandles.js').FnoMinuteCandle} FnoMinuteCandle
 * @typedef {import('./dailyKiteJob.js').AdminKite} AdminKite
 * @typedef {{ status: string, contracts: number, candles: number } | { notReady: true }} DayOutcome
 */

/**
 * Trading days from `today` back, newest first, without end; the caller stops. A holiday the calendar misses is
 * recorded as NoSession when Kite has no candle for it.
 * @param {string} today  YYYY-MM-DD
 */
export function* tradingDaysBackFrom(today) {
  for (let date = today; ; date = addDays(date, -1)) {
    if (isTradingDay(date)) yield date;
  }
}

/** Minutes after midnight of a Kite candle time ('YYYY-MM-DDTHH:MM:SS+0530', market time). */
const candleMinutes = (/** @type {unknown} */ time) => {
  const text = String(time);
  return Number(text.slice(11, 13)) * 60 + Number(text.slice(14, 16));
};

/**
 * Whether a day's index candles run to the session's last minute.
 * @param {unknown[][]} candles
 */
export const reachesClose = (candles) => candles.length > 0 && candleMinutes(candles[candles.length - 1][0]) >= LAST_CANDLE_MINUTES;

/**
 * Per expiry, the options from `each` listed strikes below the day's low to `each` above its high (counted along that
 * expiry's own strikes, which are not evenly spaced far from the money).
 * @param {FnoMinuteContract[]} options
 * @param {number} low
 * @param {number} high
 * @param {number} each
 */
export function optionsAroundRange(options, low, high, each) {
  /** @type {Map<string, FnoMinuteContract[]>} */
  const byExpiry = new Map();
  for (const option of options) {
    const expiryOptions = byExpiry.get(option.expiry) ?? [];
    expiryOptions.push(option);
    byExpiry.set(option.expiry, expiryOptions);
  }
  return [...byExpiry.values()].flatMap((expiryOptions) => {
    const strikes = [...new Set(expiryOptions.map((o) => Number(o.strike)))].sort((a, b) => a - b);
    const lowIndex = Math.max(0, strikes.findLastIndex((strike) => strike <= low));
    const highAt = strikes.findIndex((strike) => strike >= high);
    const highIndex = highAt === -1 ? strikes.length - 1 : highAt;
    const from = strikes[Math.max(0, lowIndex - each)], to = strikes[Math.min(strikes.length - 1, highIndex + each)];
    return expiryOptions.filter((o) => Number(o.strike) >= from && Number(o.strike) <= to);
  });
}

/**
 * Kite's candle rows ([time, open, high, low, close, volume, oi]) as table rows of a contract.
 * @param {string} scrip
 * @param {FnoMinuteContract} contract
 * @param {unknown[][]} kiteRows
 * @returns {FnoMinuteCandle[]}
 */
export function toCandles(scrip, contract, kiteRows) {
  return kiteRows.map(([time, open, high, low, close, volume, oi]) => ({
    ...contract,
    scrip,
    time: String(time),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
    oi: oi == null ? null : Number(oi),
  }));
}

/**
 * The job's work, with its pause between Kite requests injectable for tests.
 * @param {{ wait?: () => Promise<void> }} [deps]
 */
export function createMinuteCandleWork({ wait = () => new Promise((resolve) => { setTimeout(resolve, REQUEST_GAP_MS); }) } = {}) {
  /**
   * Fetches and saves one underlying's day.
   * @param {AdminKite} kite
   * @param {{ scrip: string, underlyingToken: number, date: string, isToday: boolean }} day
   * @returns {Promise<DayOutcome>}
   */
  async function saveDay(kite, { scrip, underlyingToken, date, isToday }) {
    const spot = (await fetchMinuteCandles(kite, underlyingToken, date)) ?? [];
    await wait();
    if (isToday && !reachesClose(spot)) return { notReady: true };
    if (spot.length === 0) {
      await saveFnoMinuteDay({ scrip, tradeDate: date, status: FnoMinuteDayStatus.NoSession, contracts: 0, candles: [] });
      return { status: FnoMinuteDayStatus.NoSession, contracts: 0, candles: 0 };
    }
    /** @type {FnoMinuteContract} */
    const index = { instrumentToken: underlyingToken, contractType: SnapshotContractType.SPOT, strike: null, expiry: null };
    const low = Math.min(...spot.map((c) => Number(c[3])));
    const high = Math.max(...spot.map((c) => Number(c[2])));
    const contracts = optionsAroundRange(await getFnoMinuteOptions(scrip, date, EXPIRIES_PER_DAY), low, high, STRIKES_BEYOND_RANGE);

    /** @type {FnoMinuteCandle[]} */
    const candles = [];
    for (const contract of contracts) {
      candles.push(...toCandles(scrip, contract, (await fetchMinuteCandles(kite, contract.instrumentToken, date, { oi: true })) ?? []));
      await wait();
    }
    if (candles.length === 0 && isToday) return { notReady: true };
    if (candles.length === 0) {
      await saveFnoMinuteDay({ scrip, tradeDate: date, status: FnoMinuteDayStatus.Expired, contracts: contracts.length, candles: [] });
      return { status: FnoMinuteDayStatus.Expired, contracts: contracts.length, candles: 0 };
    }
    const dayCandles = [...toCandles(scrip, index, spot), ...candles];
    await saveFnoMinuteDay({ scrip, tradeDate: date, status: FnoMinuteDayStatus.Fetched, contracts: contracts.length + 1, candles: dayCandles });
    return { status: FnoMinuteDayStatus.Fetched, contracts: contracts.length + 1, candles: dayCandles.length };
  }

  /**
   * Every missing day of every always-snapshot underlying, newest first, down to the first one Kite no longer has.
   * @param {{ kite: AdminKite, date: string, results: import('./dailyKiteJob.js').JobResult[] }} run
   */
  return async function saveMissingDays({ kite, date, results }) {
    let saved = 0;
    let todayNotReady = false;
    for (const scrip of await getAlwaysSnapshotSymbols()) {
      const underlying = await getUnderlying(scrip);
      if (!underlying?.instrumentToken) {
        results.push({ scrip, error: 'no index row in the instruments table' });
        continue;
      }
      const handled = await getFnoMinuteDays(scrip);
      for (const day of tradingDaysBackFrom(date)) {
        const known = handled.get(day);
        if (known === FnoMinuteDayStatus.Expired) break;
        if (known) continue;
        const outcome = await saveDay(kite, { scrip, underlyingToken: underlying.instrumentToken, date: day, isToday: day === date });
        if ('notReady' in outcome) {
          todayNotReady = true;
          results.push({ scrip, date: day, notReady: true });
          continue;
        }
        results.push({ scrip, date: day, ...outcome });
        saved += outcome.candles;
        if (outcome.status === FnoMinuteDayStatus.Expired) break;
      }
    }
    if (todayNotReady) throw new Error(`Kite has no complete candles for ${date} yet; older days saved: ${saved} candles`);
    return { loginRefused: false, summary: `${saved} candles` };
  };
}

const runForToday = createDailyKiteJob({
  job: FNO_MINUTE_CANDLES_JOB,
  findSession: findWorkingAdminSession,
  work: createMinuteCandleWork(),
});

export const fnoMinuteCandlesJob = {
  id: FNO_MINUTE_CANDLES_JOB,
  label: FNO_MINUTE_CANDLES_LABEL,
  /** This job's latest run, or that it is off here, for Admin Services. */
  report: () => (SAVE_FNO_MINUTE_CANDLES
    ? latestRunReport(FNO_MINUTE_CANDLES_JOB, FNO_MINUTE_CANDLES_LABEL)
    : Promise.resolve([{ name: FNO_MINUTE_CANDLES_LABEL, status: HealthStatus.Pass, output: 'Off on this server', time: null }])),
  /** @param {import('./pluginHost/host.js').PluginContext} ctx */
  start(ctx) {
    if (!SAVE_FNO_MINUTE_CANDLES) return;
    ctx.market.daily(RUN_FROM_MINUTES, CHECK_INTERVAL_MS, () => runForToday(marketClock().date));
  },
};
