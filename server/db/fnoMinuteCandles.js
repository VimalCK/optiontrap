import { Exchange, OptionType } from '../../shared/tradeEnums.js';
import { sqlEnum, sqlEnumList } from '../sql.js';
import { insertInBatches, pool, rows } from './pool.js';

/**
 * @typedef {{ instrumentToken: number, contractType: string, strike: number | null, expiry: string | null }} FnoMinuteContract
 * @typedef {FnoMinuteContract & { scrip: string, time: string, open: number, high: number, low: number, close: number,
 *            volume: number, oi: number | null }} FnoMinuteCandle
 */

/** @param {any} row @returns {FnoMinuteContract} */
const toContract = (row) => ({
  instrumentToken: Number(row.instrument_token), contractType: row.instrument_type, strike: row.strike, expiry: row.expiry,
});

/**
 * The days already handled for an underlying, by date.
 * @param {string} scrip
 * @returns {Promise<Map<string, string>>} trade date → FnoMinuteDayStatus
 */
export async function getFnoMinuteDays(scrip) {
  const result = await rows('SELECT trade_date, status FROM fno_minute_days WHERE scrip = $1', [scrip]);
  return new Map(result.map((row) => [row.trade_date, row.status]));
}

/**
 * An underlying's listed options of its `expiries` nearest expiries on or after `date` (read only).
 * @param {string} scrip
 * @param {string} date  YYYY-MM-DD
 * @param {number} expiries
 * @returns {Promise<FnoMinuteContract[]>}
 */
export async function getFnoMinuteOptions(scrip, date, expiries) {
  const optionsOf = `name = $1 AND exchange = ${sqlEnum(Exchange.NFO)} AND instrument_type IN (${sqlEnumList(OptionType.CE, OptionType.PE)})`;
  const options = await rows(
    `SELECT instrument_token, instrument_type, strike, expiry FROM instruments
     WHERE ${optionsOf}
       AND expiry IN (SELECT DISTINCT expiry FROM instruments WHERE ${optionsOf} AND expiry >= $2 ORDER BY expiry LIMIT $3)
     ORDER BY expiry, strike, instrument_type`,
    [scrip, date, expiries],
  );
  return options.map(toContract);
}

/**
 * Saves an underlying's day: its candles (replacing any saved before for the same contract and minute) and what was
 * found, together.
 * @param {{ scrip: string, tradeDate: string, status: string, contracts: number, candles: FnoMinuteCandle[] }} day
 */
export async function saveFnoMinuteDay({ scrip, tradeDate, status, contracts, candles }) {
  if (!pool) throw new Error('Database not initialised');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await insertInBatches(
      client,
      `INSERT INTO fno_minute_candles
        (instrument_token, candle_time, scrip, contract_type, strike, expiry, open, high, low, close, volume, oi)`,
      `ON CONFLICT (instrument_token, candle_time) DO UPDATE SET
        open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close,
        volume = EXCLUDED.volume, oi = EXCLUDED.oi`,
      candles.map((c) => [c.instrumentToken, c.time, c.scrip, c.contractType, c.strike, c.expiry, c.open, c.high, c.low, c.close, c.volume, c.oi]),
    );
    await client.query(
      `INSERT INTO fno_minute_days (scrip, trade_date, status, contracts, candles)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (scrip, trade_date) DO UPDATE SET
         status = EXCLUDED.status, contracts = EXCLUDED.contracts, candles = EXCLUDED.candles, fetched_at = now()`,
      [scrip, tradeDate, status, contracts, candles.length],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
