import { kiteClient } from './kiteClient.js';

/** Kite allows 3 historical-data requests a second. */
export const HISTORICAL_REQUEST_GAP_MS = 350;
const SESSION_FROM = '09:15:00';
const SESSION_TO = '15:30:00';

/**
 * Kite's daily candles for an instrument from `from` to `to` ('YYYY-MM-DD', inclusive), with its OI when `oi`.
 * @param {{ apiKey: string, accessToken: string }} kite
 * @param {number} instrumentToken
 * @param {string} from
 * @param {string} to
 * @param {{ oi?: boolean, signal?: AbortSignal }} [options]
 * @returns {Promise<unknown[][] | undefined>} Kite's candle rows: [time, open, high, low, close, volume, oi?]
 */
export async function fetchDayCandles(kite, instrumentToken, from, to, { oi = false, signal } = {}) {
  const data = await kiteClient(kite).get(`/instruments/historical/${instrumentToken}/day?from=${from}&to=${to}${oi ? '&oi=1' : ''}`, { signal });
  return data?.candles;
}

/**
 * Kite's 1-minute candles for an instrument on one day ('YYYY-MM-DD'), through the session or from `from` to `to`
 * ('HH:MM:SS' market time), with its OI when `oi`. Kite leaves out the candle starting at `to`: 12:49 to 12:50 gives
 * only the 12:49 candle, and 12:49 to 12:49 gives none.
 * @param {{ apiKey: string, accessToken: string }} kite
 * @param {number} instrumentToken
 * @param {string} date
 * @param {{ oi?: boolean, from?: string, to?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<unknown[][] | undefined>} Kite's candle rows: [time, open, high, low, close, volume, oi?]
 */
export async function fetchMinuteCandles(kite, instrumentToken, date, { oi = false, from = SESSION_FROM, to = SESSION_TO, signal } = {}) {
  const data = await kiteClient(kite).get(`/instruments/historical/${instrumentToken}/minute?from=${date}+${from}&to=${date}+${to}${oi ? '&oi=1' : ''}`, { signal });
  return data?.candles;
}
