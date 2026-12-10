/**
 * Level trades: a trade engine strategy that trades the Strategy card's level trade signal, from the same result
 * (server/levelTrades.js over shared/optionAnalysis/levelTrades.js): buy the ATM call or put when an index bounces off
 * a level or breaks through one.
 *
 * Once a minute in market hours, after the minute's data is in, it reads the state of every index the snapshots always
 * take, and hands each new signal to the signals service, once per index, setup, side and level a day. It marks the
 * minute it starts in as seen, so a restart doesn't trade that minute again. The exits are the user's exit rules for
 * this strategy and the session square-off.
 */
import { Side } from '../../../shared/tradeEnums.js';
import { setupPatternLabel } from '../../../shared/analysisEnums.js';
import { marketDate } from '../../../shared/marketTime.js';
import { getUnderlyings } from '../../db.js';
import { SETTLE_MS, levelTradeStates } from '../../levelTrades.js';

/** How often, in market hours, it looks for a newly closed minute. */
const CHECK_MS = 10 * 1000;
const MINUTE_MS = 60 * 1000;

/**
 * @typedef {import('./index.js').Signal} Signal
 * @typedef {import('../../../shared/optionAnalysis/levelTrades.js').LevelTradeState} LevelTradeState
 * @typedef {Signal & { underlying: string, key: string }} Setup  `key` names the signal for the once-a-day check
 */

/**
 * The signals in these states, as setups.
 * @param {LevelTradeState[]} states
 * @returns {Setup[]}
 */
export function stateSetups(states) {
  return states.flatMap(({ underlying, signal }) => {
    if (!signal) return [];
    const { setup, optionType, level, strike, instrumentToken, time, reasons } = signal;
    return [{
      underlying,
      key: `${marketDate(new Date(time))}|${underlying}|${setup}|${optionType}|${level.source}|${level.price}`,
      instrumentToken,
      side: Side.BUY,
      setup,
      reason: `${setupPatternLabel(setup)} · buy ${strike} ${optionType} · ${reasons.join(' · ')}`,
    }];
  });
}

/** The minute whose state is read now: the last one closed SETTLE_MS ago. */
const settledMinute = (/** @type {Date} */ now) => Math.floor((now.getTime() - SETTLE_MS) / MINUTE_MS) * MINUTE_MS;

/**
 * The strategy. Its data sources are injectable, for tests.
 * @param {{
 *   db?: { getUnderlyings: typeof getUnderlyings },
 *   states?: { stateOf: (name: string) => Promise<LevelTradeState> },
 *   clock?: () => Date,
 * }} [deps]
 * @returns {import('./index.js').Strategy<Setup[], LevelTradeState[]>}
 */
export const createLevelTradesStrategy = ({ db = { getUnderlyings }, states = levelTradeStates, clock = () => new Date() } = {}) => ({
  // Stored in users' settings and trade records, so it never changes. Code elsewhere names it StrategyId.LevelTrades.
  id: 'level-trades',
  label: 'Level trades',
  description: 'Buys the ATM call or put the Strategy card names when an index bounces off a level it has used before (yesterday\'s high, low or close, the opening range, an earlier low or high) after the future\'s selling or buying has dried up, or breaks through one on heavy future volume with new OI. Runs on the indices the OI snapshots always take. Set Stop-loss and Target exit rules for its exits; the session square-off closes it at the end of the day.',
  params: [],

  /** The signals in the indices' states, worked out once a minute for all users. */
  prepare: stateSetups,

  /** The signals this user can place. */
  select(setups, _params, { allows }) {
    return setups.filter(allows).map(({ instrumentToken, side, reason, setup }) => ({ instrumentToken, side, reason, setup }));
  },

  /** Run on the market clock: read each newly closed minute and hand its new signals to the signals service. */
  start(ctx) {
    let seenMinute = settledMinute(clock());
    /** Signals already handed over today, by key, and that day. @type {Set<string>} */
    const handed = new Set();
    let handedDay = marketDate(clock());
    ctx.market.every(CHECK_MS, async () => {
      const minute = settledMinute(clock());
      if (minute === seenMinute) return;
      seenMinute = minute;
      if (marketDate(clock()) !== handedDay) {
        handed.clear();
        handedDay = marketDate(clock());
      }
      const names = (await db.getUnderlyings()).filter((u) => u.isIndex && u.alwaysSnapshot).map((u) => u.name);
      const results = await Promise.allSettled(names.map((name) => states.stateOf(name)));
      /** @type {LevelTradeState[]} */
      const read = [];
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') read.push(result.value);
        else ctx.log('skipped index', { underlying: names[i], reason: String(result.reason?.message ?? result.reason) });
      });
      const fresh = stateSetups(read).filter((s) => !handed.has(s.key));
      if (fresh.length === 0) return;
      fresh.forEach((s) => handed.add(s.key));
      await ctx.services.signals.submit(this.id, fresh);
    });
  },
});

export const levelTradesStrategy = createLevelTradesStrategy();
