/**
 * Every minute in market hours (09:15–15:30 IST, trading days), quotes the nearest-expiry chain around ATM for the
 * always_snapshot underlyings and any symbol opened in the Option Analyzer today, and stores one shared snapshot row for
 * that minute. Each snapshot's `contracts` say what every token is, so an exported snapshot can be analysed on its own.
 *
 * When the last OI_STEP_MINUTES rows lack a symbol (the admin logged in late, or a stock was just opened), it fills
 * just those minutes from Kite's 1-minute candles, once for all users, so the OI chart's arrows and strip work at once.
 * Never the whole morning: they need nothing older.
 */

import { getAlwaysSnapshotSymbols, getOiSnapshotTokensBetween, getTodayOiSnapshotTokens, getUnderlyings, saveOiSnapshot } from './db.js';
import { getOrFetchInstruments } from './instruments.js';
import { isMarketOpen, marketClock, marketDateTime, marketTimeLabel } from '../shared/marketTime.js';
import { findWorkingAdminSession } from './oiHistoryJob.js';
import { fetchQuotes } from './kiteQuotes.js';
import { KiteApiError } from './kiteClient.js';
import { HISTORICAL_REQUEST_GAP_MS, fetchMinuteCandles } from './kiteCandles.js';
import { Exchange, isOptionType } from '../shared/tradeEnums.js';
import { SnapshotContractType } from '../shared/analysisEnums.js';
import { OI_STEP_MINUTES } from '../shared/optionAnalysis/velocityPattern.js';

/** Strikes each side of ATM. The analyzer shows ±15; the extra covers ATM drifting during the day. */
const STRIKES_EACH_SIDE = 20;
export const OI_SNAPSHOT_JOB_ID = 'oi-snapshots';
const MINUTE_MS = 60 * 1000;
/** Several checks a minute, so each minute's snapshot is taken early in it. */
const CHECK_INTERVAL_MS = 10 * 1000;

let adminKite = null; // { date, kite }
let lastMinute = null;
let lastLoggedSymbols = null;
let lastWaitingLogDate = null;

/** Runs its tasks one at a time, in order. */
function createQueue() {
  let tail = Promise.resolve();
  return (/** @type {() => Promise<any>} */ fn) => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };
}
// Quote captures run one at a time so the scheduled run and an on-demand run don't hit Kite's quote rate limit
// together; candle fills likewise for its historical-data limit, apart from the captures so they never delay them.
const enqueue = createQueue();
const enqueueFill = createQueue();
const waitBetweenRequests = () => new Promise((resolve) => { setTimeout(resolve, HISTORICAL_REQUEST_GAP_MS); });

async function getAdminKite(date) {
  if (adminKite?.date === date) return adminKite.kite;
  const kite = await findWorkingAdminSession();
  adminKite = kite ? { date, kite } : null;
  if (!kite && lastWaitingLogDate !== date) {
    console.log('[OI Snapshots] Waiting for an admin Kite login today to take snapshots');
    lastWaitingLogDate = date;
  }
  return kite;
}

/**
 * The options to snapshot for one underlying: its nearest expiry on or after
 * `today`, `each` strikes either side of the strike closest to `spot`. The
 * window shifts rather than shrinks near the edges of the chain.
 */
export function pickChainWindow(options, spot, today, each = STRIKES_EACH_SIDE) {
  const expiry = [...new Set(options.map((o) => o.expiry).filter((e) => e && e.slice(0, 10) >= today))].sort()[0];
  if (!expiry) return [];
  const forExpiry = options.filter((o) => o.expiry === expiry);
  const strikes = [...new Set(forExpiry.map((o) => o.strike))].sort((a, b) => a - b);
  if (strikes.length === 0) return [];

  let atm = Math.floor(strikes.length / 2);
  if (spot > 0) {
    atm = 0;
    strikes.forEach((s, i) => { if (Math.abs(s - spot) < Math.abs(strikes[atm] - spot)) atm = i; });
  }
  const total = each * 2 + 1;
  let start = Math.max(0, atm - each);
  const end = Math.min(strikes.length, start + total);
  start = Math.max(0, end - total);
  const keep = new Set(strikes.slice(start, end));
  return forExpiry.filter((o) => keep.has(o.strike));
}

/** Kite's quote time ('YYYY-MM-DD HH:MM:SS', market time) in epoch ms, or null. */
export function kiteQuoteTimeMs(value) {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value ?? '');
  if (!match) return null;
  const [, date, h, m, s] = match;
  return marketDateTime(date).getTime() + ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000;
}

const floorToMinute = (/** @type {number} */ ms) => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

/**
 * The rows before `nowMs`'s minute that the OI chart may compare with, oldest first. A row holds the OI at its minute's
 * start, which is the close of the minute before, so a row is fillable only when that minute was in the session.
 */
export function recentRowTimes(nowMs, count = OI_STEP_MINUTES) {
  const minute = floorToMinute(nowMs);
  return Array.from({ length: count }, (_, i) => minute - (count - i) * MINUTE_MS)
    .filter((rowTime) => isMarketOpen(new Date(rowTime - MINUTE_MS)));
}

/**
 * Kite candle rows ([time, open, high, low, close, volume, oi]) as snapshot values by row time: a candle's close and
 * OI belong to the row of the minute after it starts.
 * @param {unknown[][]} candles
 * @returns {Map<number, { close: number, oi: number | null }>}
 */
export function candleValuesByRow(candles) {
  const byRow = new Map();
  for (const [time, , , , close, , oi] of candles) {
    const text = String(time);
    const start = kiteQuoteTimeMs(`${text.slice(0, 10)} ${text.slice(11, 19)}`);
    if (start === null) continue;
    byRow.set(start + MINUTE_MS, { close: Number(close), oi: oi == null ? null : Number(oi) });
  }
  return byRow;
}

/** What an option's token is, for the snapshot's `contracts` map. */
const optionContract = (option) => ({
  symbol: option.tradingsymbol,
  underlying: option.name,
  type: option.instrumentType,
  strike: option.strike,
  expiry: option.expiry ? option.expiry.slice(0, 10) : null,
});

/** What an underlying's price token is, for the snapshot's `contracts` map. */
const spotContract = (underlying, symbol) => ({ symbol, underlying, type: SnapshotContractType.SPOT });

function optionsByUnderlying(instruments) {
  const byName = new Map();
  for (const i of instruments) {
    if (i.exchange !== Exchange.NFO || !isOptionType(i.instrumentType)) continue;
    if (!byName.has(i.name)) byName.set(i.name, []);
    byName.get(i.name).push(i);
  }
  return byName;
}

/**
 * Underlyings with options in today's snapshots. A stock opened in the
 * analyzer gets its first snapshot at once, so this is today's watch list;
 * tomorrow has no snapshots yet, so it starts empty again.
 */
async function snapshottedToday(instruments) {
  const tokens = new Set(await getTodayOiSnapshotTokens());
  const names = new Set();
  for (const i of instruments) {
    if (i.exchange === Exchange.NFO && tokens.has(String(i.instrumentToken))) names.add(i.name);
  }
  return names;
}

/**
 * Each symbol's spot price goes in `prices` (and `close`) under its price instrument's token. Options also get their
 * best bid/ask and last trade time, so a stale last price can be told apart.
 */
async function captureSymbols(symbols, kite, instruments, now = new Date()) {
  const { date } = marketClock(now);
  const options = optionsByUnderlying(instruments);
  const spotRows = new Map((await getUnderlyings())
    .filter((u) => symbols.includes(u.name) && u.instrumentToken !== null)
    .map((u) => [u.name, { token: String(u.instrumentToken), key: `${u.exchange}:${u.tradingsymbol}`, symbol: u.tradingsymbol }]));

  const spotQuotes = await fetchQuotes(kite, [...spotRows.values()].map((row) => row.key));
  const spotOf = (symbol) => spotQuotes[spotRows.get(symbol)?.key]?.last_price || 0;
  const chain = symbols.flatMap((s) => pickChainWindow(options.get(s) || [], spotOf(s), date));
  if (chain.length === 0) return { count: 0, chain, spotRows };

  const quotes = await fetchQuotes(kite, chain.map((o) => `NFO:${o.tradingsymbol}`));
  const data = {};
  const prices = {};
  const close = {};
  const volumes = {};
  const bids = {};
  const asks = {};
  const tradeTimes = {};
  const contracts = {};
  for (const [underlying, { token, key, symbol }] of spotRows) {
    const q = spotQuotes[key];
    if (!q) continue;
    contracts[token] = spotContract(underlying, symbol);
    if (q.last_price > 0) prices[token] = q.last_price;
    if (q.ohlc?.close > 0) close[token] = q.ohlc.close;
  }
  for (const o of chain) {
    const q = quotes[`NFO:${o.tradingsymbol}`];
    if (!q) continue;
    const token = String(o.instrumentToken);
    contracts[token] = optionContract(o);
    if (q.oi > 0) data[token] = q.oi;
    if (q.last_price > 0) prices[token] = q.last_price;
    if (q.ohlc?.close > 0) close[token] = q.ohlc.close;
    if (q.volume > 0) volumes[token] = q.volume;
    const bid = q.depth?.buy?.[0]?.price;
    const ask = q.depth?.sell?.[0]?.price;
    if (bid > 0) bids[token] = bid;
    if (ask > 0) asks[token] = ask;
    const tradeTime = kiteQuoteTimeMs(q.last_trade_time);
    if (tradeTime !== null) tradeTimes[token] = tradeTime;
  }
  if (Object.keys(data).length === 0) return { count: 0, chain, spotRows };

  await saveOiSnapshot({ timestamp: now.getTime(), timeLabel: marketTimeLabel(now), data, prices, close, volumes, bids, asks, tradeTimes, contracts });
  return { count: Object.keys(data).length, chain, spotRows };
}

/**
 * Fills one symbol's missing recent rows from Kite's 1-minute candles: its options' OI and prices, and its spot price.
 * Volumes, bids and asks stay out; a candle has no day total or order book. A row's values come from the candle starting
 * a minute before it, so the candles asked for run from a minute before the first row up to (Kite leaving it out) the
 * last row's own minute.
 * @returns {Promise<number>} how many rows it saved
 */
async function fillSymbol(kite, date, symbol, rowTimes, options, spotRow) {
  const from = marketTimeLabel(new Date(rowTimes[0] - MINUTE_MS));
  const to = marketTimeLabel(new Date(rowTimes[rowTimes.length - 1]));
  const instruments = [
    ...options.map((o) => ({ token: String(o.instrumentToken), contract: optionContract(o) })),
    ...(spotRow ? [{ token: spotRow.token, contract: spotContract(symbol, spotRow.symbol) }] : []),
  ];
  const rows = new Map(rowTimes.map((rowTime) => [rowTime, { data: {}, prices: {}, contracts: {} }]));
  for (const { token, contract } of instruments) {
    const candles = (await fetchMinuteCandles(kite, Number(token), date, { oi: true, from: `${from}:00`, to: `${to}:00` })) ?? [];
    await waitBetweenRequests();
    for (const [rowTime, { close, oi }] of candleValuesByRow(candles)) {
      const row = rows.get(rowTime);
      if (!row) continue;
      row.contracts[token] = contract;
      if (close > 0) row.prices[token] = close;
      if (oi !== null && oi > 0) row.data[token] = oi;
    }
  }
  let saved = 0;
  for (const [rowTime, row] of rows) {
    if (Object.keys(row.data).length === 0) continue;
    await saveOiSnapshot({ timestamp: rowTime, timeLabel: marketTimeLabel(new Date(rowTime)), ...row });
    saved++;
  }
  return saved;
}

/**
 * Fills, for each captured symbol, the recent rows that lack all its options. "Recent" is read when the fill runs, not
 * when it was queued, since it may wait behind another fill. A row Kite gave nothing for stays missing, so the next
 * capture asks for it again while it is still recent.
 */
function fillRecentRows(kite, date, chain, spotRows) {
  return enqueueFill(async () => {
    const rowTimes = recentRowTimes(Date.now());
    if (rowTimes.length === 0) return;
    const saved = await getOiSnapshotTokensBetween(rowTimes[0], rowTimes[rowTimes.length - 1]);
    for (const [symbol, options] of Map.groupBy(chain, (o) => o.name)) {
      const missing = rowTimes.filter((rowTime) => !options.some((o) => saved.get(rowTime)?.has(String(o.instrumentToken))));
      if (missing.length === 0) continue;
      const filled = await fillSymbol(kite, date, symbol, missing, options, spotRows.get(symbol));
      console.log(`[OI Snapshots] Filled ${filled} of ${missing.length} missing recent minutes of ${symbol} from Kite candles`);
    }
  });
}

/** Drops the cached session if Kite rejects it. */
function capture(date, pickSymbols) {
  return enqueue(async () => {
    const kite = await getAdminKite(date);
    if (!kite) return { symbols: [], count: 0 };
    try {
      const instruments = await getOrFetchInstruments(kite.apiKey, kite.accessToken);
      const symbols = await pickSymbols(instruments);
      if (symbols.length === 0) return { symbols, count: 0 };
      const now = new Date();
      const { count, chain, spotRows } = await captureSymbols(symbols, kite, instruments, now);
      if (count > 0) {
        fillRecentRows(kite, date, chain, spotRows)
          .catch((err) => console.error('[OI Snapshots] Could not fill recent minutes from candles:', err.message));
      }
      return { symbols, count };
    } catch (err) {
      if (err instanceof KiteApiError && err.authFailure) adminKite = null;
      throw err;
    }
  });
}

/**
 * Snapshot `symbol` for the rest of today. If it isn't already in today's
 * snapshots and the market is open, take its first snapshot now: the
 * analyzer gets data at once, and later rounds see it and keep capturing it.
 */
export async function watchOiSnapshotSymbol(symbol) {
  if (!isMarketOpen() || (await getAlwaysSnapshotSymbols()).includes(symbol)) return { captured: 0 };
  const { date } = marketClock();
  const { count } = await capture(date, async (instruments) => (
    (await snapshottedToday(instruments)).has(symbol) ? [] : [symbol]
  ));
  if (count > 0) console.log(`[OI Snapshots] Now snapshotting ${symbol} for today (${count} options)`);
  return { captured: count };
}

async function captureMinute() {
  const minute = floorToMinute(Date.now());
  if (minute === lastMinute) return;

  const { date } = marketClock();
  const { symbols, count } = await capture(date, async (list) => (
    [...new Set([...(await getAlwaysSnapshotSymbols()), ...(await snapshottedToday(list))])]
  ));
  if (count === 0) return;
  lastMinute = minute;
  const symbolList = symbols.join(', ');
  if (symbolList === lastLoggedSymbols) return;
  lastLoggedSymbols = symbolList;
  console.log(`[OI Snapshots] Saving ${count} options every minute for ${symbolList}`);
}

export const oiSnapshotJob = {
  id: OI_SNAPSHOT_JOB_ID,
  label: 'OI snapshots',
  /** @param {import('./pluginHost/host.js').PluginContext} ctx */
  start(ctx) {
    ctx.market.every(CHECK_INTERVAL_MS, captureMinute);
  },
};
