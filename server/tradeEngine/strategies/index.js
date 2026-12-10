/**
 * Trade engine strategies: the plug-in list that decides what to trade.
 *
 * Each strategy is one file here: what it is (shown on the Automation page through GET /api/strategies) and how it
 * runs. When it has something new it calls ctx.services.signals.submit(id, prepared), and the signals service does the
 * rest for each user with the strategy on.
 *
 * A strategy has:
 *   start(ctx), stop?()     its own schedule and data
 *   prepare(input)          the market work, once for all users
 *                           (e.g. scoring every chain); must not depend on
 *                           any user's settings
 *   select(prepared, params, { allows })
 *                           one user's signals, with their settings:
 *                           { instrumentToken, side, reason, setup? }. `allows` says
 *                           whether the trade can be placed for them (a
 *                           tradeable instrument, a horizon they trade), so a
 *                           strategy can pick its best placeable trade.
 * The instrument's details (symbol, type, expiry, lot size, index or stock)
 * come from the instrument list, never from the strategy.
 *
 * To add a strategy, add its file here and put it in STRATEGIES; the engine,
 * the settings page and the stored config pick it up from this list.
 */
import { levelTradesStrategy } from './levelTrades.js';
import { expiryCallSellStrategy } from './expiryCallSell.js';

/**
 * A signal: what to trade and why. `setup` names the pattern it traded (e.g.
 * "Bull put"), so Win/Loss Patterns can group results by it.
 * @typedef {{ instrumentToken: number, side: import('../../../shared/tradeEnums.js').SideId, reason: string, setup?: string }} Signal
 * @typedef {{ instrumentToken: number, tradingsymbol: string, name: string, exchange: string, instrumentType: string,
 *             strike: number, expiry: string | null, lotSize?: number | null }} StrategyInstrument
 * @typedef {{ name: string, instrumentToken: number | null, isIndex: boolean }} StrategyUnderlying
 * @typedef {import('../../../shared/rules/ruleSettings.js').RuleInfo} StrategyInfo  what the Automation page shows of a strategy
 */

/**
 * What a strategy's market work gets.
 * @typedef {object} StrategyInput
 * @property {Date} now
 * @property {import('../../../shared/optionAnalysis/velocityPattern.js').OiSnapshot[]} snapshots  today's OI snapshots, oldest first
 * @property {StrategyInstrument[]} instruments  today's instrument list
 * @property {StrategyUnderlying[]} underlyings  from the instruments table
 */

/**
 * @template [P=any]  what prepare hands to select
 * @template [I=any]  what prepare works from: StrategyInput, or what the strategy loads itself
 * @typedef {StrategyInfo & {
 *   start: (ctx: import('../../pluginHost/host.js').PluginContext) => unknown,
 *   stop?: () => unknown,
 *   prepare: (input: I) => P,
 *   select: (prepared: P, params: Record<string, any>, user: { allows: (signal: Signal) => boolean }) => Signal[],
 * }} Strategy
 */

/** Every strategy, in the order they start. @type {Strategy[]} */
export const STRATEGIES = [expiryCallSellStrategy, levelTradesStrategy];

/** A strategy id's member name: 'expiry-call-sell' → 'ExpiryCallSell'. */
export const strategyMemberName = (/** @type {string} */ id) =>
  id.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('');

/**
 * Every strategy's id by member name, like an enum (`StrategyId.ExpiryCallSell`), so code names a strategy
 * instead of typing its id. Built from the list: a strategy added there is a member here.
 * @param {Strategy[]} strategies
 * @returns {Readonly<Record<string, string>>}
 */
export function strategyIds(strategies) {
  /** @type {Record<string, string>} */
  const ids = {};
  for (const { id } of strategies) {
    const member = strategyMemberName(id);
    if (ids[member]) throw new Error(`strategies ${ids[member]} and ${id} share the member name ${member}`);
    ids[member] = id;
  }
  return Object.freeze(ids);
}

export const StrategyId = strategyIds(STRATEGIES);

/** What the Automation page and the stored config need of each strategy: id, label, description, params. */
export const strategyInfos = (/** @type {Strategy[]} */ strategies = STRATEGIES) =>
  strategies.map(({ id, label, description, params }) => ({ id, label, description, params }));
