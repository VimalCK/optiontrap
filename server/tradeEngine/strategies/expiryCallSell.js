/**
 * Expiry call sell: a trade engine strategy that trades the Option Analyzer's Strategy card expiry signal, from the
 * same code (shared/optionAnalysis/expiryCallSell.js): on an underlying's expiry day, sell the call the card names.
 *
 * It runs itself on the market clock: every SNAPSHOT_CHECK_MS in market hours it looks for an OI snapshot newer than
 * the last one it acted on (it reads the 10-minute series; the job also saves one every minute in between). At the
 * open, and when the server starts mid-session, it marks the latest one as seen, so a restart never trades the same
 * snapshot twice. The signal is priced at the day's first snapshot, so only that snapshot enters a trade; it is
 * worked out once for all users (prepare) and handed to the signals service, which places it for each user with their
 * settings (select). The stop and the exit at the close are the user's exit rules and the session square-off.
 */
import { buildOptionChain, upcomingExpiries } from '../../../shared/optionAnalysis/chain.js';
import { withSpot } from '../../../shared/optionAnalysis/velocityPattern.js';
import { STOP_MULTIPLE, expiryCallSell } from '../../../shared/optionAnalysis/expiryCallSell.js';
import { marketDate } from '../../../shared/marketTime.js';
import { getLatestOiSnapshotTimestamp, getTodayOiSnapshots, getUnderlyings } from '../../db.js';
import { findWorkingAdminSession } from '../../oiHistoryJob.js';
import { getOrFetchInstruments } from '../../instruments.js';
import { Exchange, Side, isOptionType } from '../../../shared/tradeEnums.js';
import { SetupPattern } from '../../../shared/analysisEnums.js';

/** How often, in market hours, it looks for a new OI snapshot. */
const SNAPSHOT_CHECK_MS = 30 * 1000;

/**
 * @typedef {import('./index.js').StrategyInput} StrategyInput
 * @typedef {import('./index.js').Signal} Signal
 * @typedef {import('./index.js').StrategyInstrument} StrategyInstrument
 * @typedef {Signal & { underlying: string }} Setup
 */

/**
 * One underlying's signal from the card's code, while the snapshots hold only the day's first one; else none.
 * @param {{ name: string, instrumentToken: number }} underlying
 * @param {StrategyInstrument[]} options  the underlying's options
 * @param {StrategyInput} input
 * @returns {Setup[]}
 */
export function underlyingSetups(underlying, options, { now, snapshots }) {
  if (snapshots.length !== 1) return [];
  const [expiry] = upcomingExpiries(options, marketDate(now));
  if (!expiry) return [];
  const signal = expiryCallSell(buildOptionChain(options, expiry), withSpot(snapshots, underlying.instrumentToken), { now, expiry });
  if (!signal) return [];
  return [{
    underlying: underlying.name,
    instrumentToken: signal.instrumentToken,
    side: Side.SELL,
    setup: SetupPattern.ExpiryCallSell,
    reason: `Expiry call sell · ${signal.strike} CE at ₹${signal.entry.toFixed(2)} (${signal.entryTimeLabel}) · stop ₹${signal.stop.toFixed(2)} (${STOP_MULTIPLE}×), else hold to the close`,
  }];
}

/**
 * The strategy. Its data sources are injectable, for tests.
 * @param {{
 *   db?: { getLatestOiSnapshotTimestamp: typeof getLatestOiSnapshotTimestamp, getTodayOiSnapshots: typeof getTodayOiSnapshots,
 *          getUnderlyings: typeof getUnderlyings },
 *   findKiteSession?: typeof findWorkingAdminSession,
 *   loadInstruments?: typeof getOrFetchInstruments,
 *   clock?: () => Date,
 * }} [deps]
 * @returns {import('./index.js').Strategy<Setup[], StrategyInput>}
 */
export const createExpiryCallSellStrategy = ({
  db = { getLatestOiSnapshotTimestamp, getTodayOiSnapshots, getUnderlyings },
  findKiteSession = findWorkingAdminSession,
  loadInstruments = getOrFetchInstruments,
  clock = () => new Date(),
} = {}) => ({
  // Stored in users' settings and trade records: changing it takes a migration (008 renamed option-analyzer-setups to it).
  // Code elsewhere names it StrategyId.ExpiryCallSell.
  id: 'expiry-call-sell',
  label: 'Expiry call sell',
  description: 'On an underlying\'s expiry day, at the day\'s first OI snapshot, sells the call the Strategy card names: the one priced nearest 0.075% of spot (about ₹20 with spot at 26,000). Set a Stop-loss exit rule for its stop (1.5× the premium, ₹30 on ₹20); the session square-off closes it at the end of the day.',
  params: [],

  /** Every snapshotted underlying's signal, worked out once per run for all users. */
  prepare(input) {
    /** @type {Map<string, StrategyInstrument[]>} */
    const optionsByName = new Map();
    for (const instrument of input.instruments) {
      if (instrument.exchange !== Exchange.NFO || !isOptionType(instrument.instrumentType)) continue;
      const options = optionsByName.get(instrument.name);
      if (options) options.push(instrument);
      else optionsByName.set(instrument.name, [instrument]);
    }
    return input.underlyings.flatMap((underlying) => {
      const options = optionsByName.get(underlying.name);
      if (underlying.instrumentToken === null || !options) return [];
      return underlyingSetups({ name: underlying.name, instrumentToken: underlying.instrumentToken }, options, input);
    });
  },

  /** The signals this user can place. */
  select(setups, _params, { allows }) {
    return setups.filter(allows).map(({ instrumentToken, side, reason, setup }) => ({ instrumentToken, side, reason, setup }));
  },

  /** Run on the market clock: work out each new snapshot and hand it to the signals service. */
  start(ctx) {
    /** The newest snapshot acted on (or marked seen), as its timestamp in ms. @type {number | null} */
    let seen = null;
    ctx.market.onOpen(async () => { seen = await db.getLatestOiSnapshotTimestamp(); });
    ctx.market.every(SNAPSHOT_CHECK_MS, async () => {
      const latest = await db.getLatestOiSnapshotTimestamp();
      if (latest === null || latest === seen) return;
      seen = latest;
      const kite = await findKiteSession();
      if (!kite) {
        ctx.log('skipped snapshot', { reason: 'no admin Kite login for the instrument list' });
        return;
      }
      const [snapshots, underlyings, instruments] = await Promise.all([
        db.getTodayOiSnapshots(), db.getUnderlyings(), loadInstruments(kite.apiKey, kite.accessToken),
      ]);
      await ctx.services.signals.submit(this.id, this.prepare({ now: clock(), snapshots, instruments, underlyings }));
    });
  },
});

/** The strategy the engine runs. */
export const expiryCallSellStrategy = createExpiryCallSellStrategy();
